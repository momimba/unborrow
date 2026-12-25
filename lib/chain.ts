import {
  Account, Address, Contract, Keypair, Operation, rpc, scValToNative, Transaction,
  TransactionBuilder, xdr,
} from "@stellar/stellar-sdk";
import { addr, assembleClose, checkCloseTx, closeArgs, checkCancellation, expectedTree, insertDealer, validateAuth, verifyDraft, verifySigned } from "./auth.ts";
import { ensureBlendEmissionFootprint } from "./blend-footprint.ts";
import {
  account, CAP, check, checkTerms, GUARD, LIFETIME, NETWORK, PAYOUT, payoff, POOL, type Quote,
  RPC_URL, type Rejection, type Snapshot, type Terms, USDC, USDC_UNIT, usd, verifyAccrual, XLM, XLM_UNIT,
} from "./terms.ts";

import { quoteHash, randomNonce } from "./codec.ts";
import { TestnetRpc } from "./retry.ts";
import { feeBid } from "./sandbox-fee.ts";
import { localVM, marketFor, v2, type BlendMarket } from "./exit/market.ts";

// An explicit local VM process is isolated from the public RPC, including on failure.
export const server = new TestnetRpc(localVM ? "http://127.0.0.1:33217" : RPC_URL,
  { timeout: 12_000, allowHttp: localVM });
export const builder = (source: Account) =>
  new TransactionBuilder(source, { fee: v2.inclusionBid, networkPassphrase: NETWORK });

export async function assertTestnet() {
  check((await server.getNetwork()).passphrase === NETWORK, "Stellar Testnet RPC required.");
}

export async function simulate(tx: Transaction, mode: "record" | "enforce") {
  const result = await server.simulateTransaction(tx, undefined, mode, true);
  if (rpc.Api.isSimulationError(result)) {
    throw new Error(`Testnet ${mode} simulation failed at ledger ${result.latestLedger}: ${result.error.slice(0, 900)}`);
  }
  check(!rpc.Api.isSimulationRestore(result) && result.result, "Simulation missing result or requires restoration.");
  return { ...result, result: result.result };
}

export function accountKeys(who: string) {
  const accountId = Keypair.fromPublicKey(account(who)).xdrAccountId();
  return [
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
    xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset: usd.toTrustLineXdrObject() })),
  ];
}

export function positionKey(borrower: string, market: BlendMarket = v2) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(market.pool).toScAddress(),
    durability: xdr.ContractDataDurability.persistent,
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Positions"), addr(borrower)]),
  }));
}

export function entry(response: rpc.Api.GetLedgerEntriesResponse, key: xdr.LedgerKey) {
  return response.entries.find(e => e.key.equals(key))?.val;
}

function balances(response: rpc.Api.GetLedgerEntriesResponse, who: string) {
  const [x, u] = accountKeys(who);
  const a = entry(response, x);
  const line = entry(response, u);
  check(a?.type === "account", "Use Prepare Testnet Account first.");
  check(line?.type === "trustline" && (line.value.flags & 1) === 1,
    "Missing authorized test USDC trustline. Prepare both accounts first.");
  check((line.value.ext.value?.liabilities.selling ?? 0n) === 0n, "Unexpected test USDC selling liabilities.");
  return { xlm: a.value.balance.toString(), usdc: line.value.balance.toString() };
}

export async function setupState(who: string) {
  const [x, u] = accountKeys(who);
  const p = positionKey(who);
  const response = await server.getLedgerEntries(x, u, p);
  const a = entry(response, x);
  const line = entry(response, u);
  const position = entry(response, p);
  const debts = position?.type === "contractData" ? scValToNative(position.value.val).liabilities : {};
  return {
    funded: a?.type === "account", trust: line?.type === "trustline",
    source: a?.type === "account" ? new Account(who, String(a.value.seqNum)) : undefined,
    balance: a?.type === "account" ? a.value.balance : 0n,
    usdc: line?.type === "trustline" ? line.value.balance : 0n,
    hasDebt: Object.keys(debts).length > 0,
  };
}

const contractPins = (market: BlendMarket) => [
  [new Contract(market.guard).getFootprint(), market.guardHash],
  [new Contract(market.pool).getFootprint(), market.poolHash],
] as const;
const pins = contractPins(v2);

export function verifyContracts(response: rpc.Api.GetLedgerEntriesResponse, identity: BlendMarket = v2) {
  const market = marketFor(identity.network, identity.guard);
  check(market === identity, "Unrecognized deployment.");
  for (const [key, hash] of market === v2 ? pins : contractPins(market)) {
    const row = entry(response, key);
    check(row?.type === "contractData" && row.value.val.type === "scvContractInstance",
      "Testnet guard or Blend pool is missing.");
    const executable = row.value.val.instance.executable;
    check(executable.type === "contractExecutableWasm" && executable.wasmHash.toString() === hash,
      "Testnet guard or pool Wasm does not match the verified deployment.");
    if (hash === market.poolHash && "backstop" in market) {
      const bs = row.value.val.instance.storage?.filter(e => e.key.equals(xdr.ScVal.scvSymbol("Backstop")));
      check(bs?.length === 1 && scValToNative(bs[0].val) === market.backstop, "Wrong Blend backstop.");
    }
    if (hash === market.guardHash) {
      const storage = row.value.val.instance.storage;
      check(storage?.length === 1 && scValToNative(storage[0].key) === "CONFIG", "Missing guard pins.");
      const config = scValToNative(storage[0].val);
      check(config.pool === market.pool && config.debt_asset === market.debtAsset &&
        config.collateral_asset === market.collateralAsset && config.debt_index === market.debtIndex,
        "Guard constructor pins do not match the Blend pair.");
    }
  }
}

export async function checkDeployment() {
  const response = await server.getLedgerEntries(...pins.map(([key]) => key));
  verifyContracts(response);
  return response.latestLedger;
}

// Simulate the getter for the projected index. The reserve entry alone can be
// several ledgers old. Never combine observations from different ledger closes.
export async function readPosition(borrower: string, dealer: string, otherDealer?: string) {
  const p = positionKey(borrower);
  const keys = [...accountKeys(borrower), ...accountKeys(dealer), ...(otherDealer ? accountKeys(otherDealer) : []),
    p, ...pins.map(([k]) => k)];
  const getter = (asset: string) => builder(new Account(borrower, "0"))
    .addOperation(new Contract(POOL).call("get_reserve", addr(asset))).setTimeout(0).build();
  const debt = getter(USDC);
  const collateral = getter(XLM);
  for (let attempt = 0; attempt < 5; attempt++) {
    const [state, read, supply] = await Promise.all([
      server.getLedgerEntries(...keys), simulate(debt, "record"), simulate(collateral, "record"),
    ]);
    if (state.latestLedger !== read.latestLedger || state.latestLedger !== supply.latestLedger) continue;
    verifyContracts(state);
    const xlm = scValToNative(supply.result.retval);
    check(xlm.asset === XLM && xlm.config.index === v2.collateralIndex && xlm.config.decimals === v2.decimals && xlm.scalar === XLM_UNIT &&
      typeof xlm.data.b_rate === "bigint" && xlm.data.b_rate > 0n, "Unexpected Blend V2 XLM reserve.");
    const reserve = scValToNative(read.result.retval);
    check(reserve.asset === USDC && reserve.config.index === v2.debtIndex && reserve.config.decimals === v2.decimals &&
      reserve.scalar === USDC_UNIT && usd.contractId(NETWORK) === reserve.asset &&
      typeof reserve.data.d_rate === "bigint" && reserve.data.d_rate > 0n, "Unexpected Blend V2 USDC reserve.");
    const row = entry(state, p);
    check(row?.type === "contractData", "No Blend position. Open the test loan first.");
    const position = scValToNative(row.value.val);
    check(Object.keys(position.liabilities).every(k => k === String(v2.debtIndex)), "Only the USDC loan is supported.");
    const debtShares: bigint = position.liabilities[v2.debtIndex] ?? 0n;
    const observation = {
      ledger: state.latestLedger, dRate: String(reserve.data.d_rate), bRate: String(xlm.data.b_rate),
      debtShares: String(debtShares), debt: String(payoff(debtShares, reserve.data.d_rate)),
      collateralShares: String(position.collateral[v2.collateralIndex] ?? 0n), positionXdr: row.value.val.toXdr("base64"),
      borrower: balances(state, borrower), dealer: balances(state, dealer),
    };
    // Both account entries were already read with the balances and position.
    function source(who: string) {
      const a = entry(state, accountKeys(who)[0]);
      check(a?.type === "account", "Missing transaction source.");
      return new Account(who, String(a.value.seqNum));
    }
    // Both offers use the same position XDR, rates, account sequences and ledger.
    const forDealer = (who: string) => ({ ...observation, dealer: balances(state, who) });
    const liveUntil = Math.min(...[p, ...pins.map(([key]) => key)].map(key =>
      state.entries.find(e => e.key.equals(key))?.liveUntilLedgerSeq ?? 0));
    return { observation, forDealer, source, liveUntil,
      cFactor: BigInt(xlm.config.c_factor), lFactor: BigInt(reserve.config.l_factor) };
  }
  throw new Error("Could not align Blend reserve and wallet reads to one ledger. Retry.");
}

export async function snapshot(borrower: string, dealer: string): Promise<Snapshot> {
  return (await readPosition(borrower, dealer)).observation;
}

type PositionRead = Awaited<ReturnType<typeof readPosition>>;

// Direct quotes and Sandbox use the original V2 reader. Only the RFQ
// coordinator performs the market-specific status and freshness checks.
export function checkDirectMarket(t: Terms) {
  check(t.guard === v2.guard && t.pool === v2.pool, "Direct quotes require the V2 market.");
}

function rawClose(terms: Terms, position: PositionRead, cancel = false) {
  checkDirectMarket(terms);
  const source = position.source(cancel ? terms.dealer : terms.borrower);
  const method = cancel ? "cancel_quote" : "execute_close";
  return builder(source).addOperation(new Contract(GUARD).call(method, ...closeArgs(terms)))
    .setTimeout(0).setLedgerbounds(0, terms.expiryLedger + 1).build();
}

export async function draft(borrower: string, dealer: string): Promise<Quote> {
  check(borrower !== dealer, "Borrower and dealer must differ.");
  const [position] = await Promise.all([readPosition(borrower, dealer), assertTestnet()]);
  return draftAt(borrower, dealer, position, PAYOUT);
}

export async function draftAt(borrower: string, dealer: string, position: PositionRead, payout: bigint): Promise<Quote> {
  const state = position.forDealer(dealer);
  check(state.borrower.usdc === "0", "Borrower must have zero USDC.");
  check(BigInt(state.dealer.usdc) >= CAP, "Dealer needs test USDC. Prepare the dealer first.");
  check(BigInt(state.debtShares) > 0n && BigInt(state.debt) <= CAP, "Open the supported test loan first.");
  const terms: Terms = {
    guard: GUARD, pool: POOL, debtAsset: USDC, collateralAsset: XLM,
    borrower, dealer, debtShares: state.debtShares, cap: String(CAP), payout: String(payout),
    expiryLedger: state.ledger + LIFETIME, nonce: randomNonce(),
  };
  const sim = await simulate(rawClose(terms, position), "record");
  checkDigest(terms, sim.result.retval);
  check(sim.latestLedger >= state.ledger && sim.latestLedger < terms.expiryLedger, "Quote expired or simulation is stale.");
  const entry = validateAuth(sim.result.auth, terms);
  const quote: Quote = {
    id: crypto.randomUUID(), state: "OPEN", createdLedger: state.ledger,
    terms, atDraft: state, unsignedEntry: entry.toXdr("base64"),
  };
  verifyDraft(quote);
  return quote;
}

export async function prepareClose(q: Quote, position: PositionRead, comparisonOnly = false) {
  const { expiryLedger } = q.terms;
  const before = position.forDealer(q.terms.dealer);
  const raw = rawClose(q.terms, position);
  verifySigned(q);
  verifyAccrual(q, before, comparisonOnly);
  check(BigInt(before.dealer.usdc) >= BigInt(q.terms.cap), "Insufficient dealer USDC.");
  if (q.sandbox) unchanged(q.signedAt!, before);
  const recorded = await simulate(raw, "record");
  checkDigest(q.terms, recorded.result.retval);
  const withDealer = insertDealer(raw, recorded.result.auth, q);
  const enforced = await simulate(withDealer, "enforce");
  checkDigest(q.terms, enforced.result.retval);
  check(recorded.latestLedger >= before.ledger && enforced.latestLedger >= recorded.latestLedger,
    "Stale close simulation.");
  check(enforced.latestLedger < expiryLedger, "Quote expires before the next close.");
  const assembled = assembleClose(withDealer, enforced, q);
  const { tx, extraResourceFee } = await ensureBlendEmissionFootprint(
    assembled,
    (...keys) => server.getLedgerEntries(...keys),
    { minLedger: enforced.latestLedger },
  );
  checkCloseTx(tx, q);
  if (q.sandbox) {
    check(enforced.minResourceFee !== undefined &&
      feeBid(tx, String(enforced.minResourceFee)) === BigInt(withDealer.fee) + BigInt(enforced.minResourceFee) + extraResourceFee,
    "Sandbox simulation and transaction fee disagree.");
  }
  return { tx, before, simulationLedger: enforced.latestLedger,
    freshDealer: validateAuth(recorded.result.auth, q.terms).toXdr("base64") };
}

export function checkDigest(t: Terms, value: xdr.ScVal) {
  check(value.equals(xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(t), "hex"))),
    "Guard returned a different quote hash.");
}

export function quoteKey(t: Terms) {
  checkTerms(t);
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(t.guard).toScAddress(), durability: xdr.ContractDataDurability.persistent,
    key: xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(t), "hex")),
  }));
}

// A single cheap read while the borrower compares. This can invalidate
// an offer, never authorize one or replace the full simulations.
export async function watchOffers(quotes: Quote[]) {
  for (const q of quotes) checkDirectMarket(q.terms);
  const borrower = quotes[0].terms.borrower;
  const p = positionKey(borrower);
  const keys = quotes.flatMap(q => [quoteKey(q.terms), ...accountKeys(q.terms.dealer)]);
  const rows = await server.getLedgerEntries(p, ...accountKeys(borrower), ...keys, ...pins.map(([k]) => k));
  verifyContracts(rows);
  const row = entry(rows, p);
  return quotes.map(q => {
    const status = entry(rows, quoteKey(q.terms));
    if (rows.latestLedger >= q.terms.expiryLedger) return "expired";
    if (status?.type === "contractData" && scValToNative(status.value.val)[0] === "Cancelled") return "cancelled";
    if (status || row?.type !== "contractData" || row.value.val.toXdr("base64") !== q.signedAt?.positionXdr ||
      balances(rows, borrower).usdc !== "0") return "changed";
    if (BigInt(balances(rows, q.terms.dealer).usdc) < BigInt(q.terms.cap)) return "funds";
  });
}

export async function quoteState(t: Terms) {
  checkDirectMarket(t);
  const key = quoteKey(t);
  const rows = await server.getLedgerEntries(key, ...pins.map(([k]) => k));
  verifyContracts(rows);
  const row = entry(rows, key);
  if (!row) return { state: "Open", ledger: rows.latestLedger } as const;
  check(row.type === "contractData", "Invalid guard status record.");
  const [state] = scValToNative(row.value.val);
  check(state === "Settled" || state === "Cancelled", "Unrecognized on-chain quote status.");
  return { state, ledger: rows.latestLedger };
}

// A borrower may leave the review open while the dealer cancels or another
// tab settles. Read the guard again at the actual signing boundary.
export async function checkOpenForSigning(t: Terms, reviewedLedger: number) {
  checkDirectMarket(t);
  const digest = xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(t), "hex"));
  const tx = builder(new Account(t.borrower, "0"))
    .addOperation(new Contract(GUARD).call("quote_status", digest)).setTimeout(0).build();
  const [status] = await Promise.all([simulate(tx, "enforce"), checkDeployment(), assertTestnet()]);
  const value = scValToNative(status.result.retval);
  check(Array.isArray(value) && value.length === 1 && status.latestLedger >= reviewedLedger,
    "Could not verify the current quote status. Refresh the quote.");
  check(value[0] !== "Cancelled", "Quote cancelled (#8). No signature requested.");
  check(value[0] !== "Settled", "Quote already settled (#7). No signature requested.");
  check(value[0] === "Open" && status.latestLedger < t.expiryLedger,
    "Quote is unavailable or expires before the next close. No signature requested.");
}

export async function prepareCancel(q: Quote, position: PositionRead) {
  verifySigned(q);
  const { expiryLedger } = q.terms;
  const before = position.observation;
  const raw = rawClose(q.terms, position, true);
  const recorded = await simulate(raw, "record");
  checkDigest(q.terms, recorded.result.retval);
  const tx = rpc.assembleTransaction(raw, recorded).build();
  checkCancellation(tx, q.terms);
  const enforced = await simulate(tx, "enforce");
  checkDigest(q.terms, enforced.result.retval);
  check(enforced.latestLedger < expiryLedger, "Quote expires before the next close.");
  const prepared = rpc.assembleTransaction(tx, enforced).build();
  checkCancellation(prepared, q.terms);
  return { tx: prepared, before, simulationLedger: enforced.latestLedger };
}

export function unchanged(before: Snapshot, after: Snapshot, dealerFee = 0n) {
  check(before.positionXdr === after.positionXdr && before.debtShares === after.debtShares &&
    before.collateralShares === after.collateralShares, "Borrower's Blend position changed.");
  check(before.borrower.usdc === after.borrower.usdc && before.borrower.xlm === after.borrower.xlm &&
    before.dealer.usdc === after.dealer.usdc && BigInt(before.dealer.xlm) - BigInt(after.dealer.xlm) === dealerFee,
    "Unexpected wallet balance change.");
}

// Attempt the actual execute_close call with the original dealer entry. The
// borrower is the transaction source. A cancelled invocation must fail before
// assembly, so no fee is charged and no borrower signature is requested.
export async function checkCancelled(q: Quote): Promise<Rejection> {
  checkDirectMarket(q.terms);
  const signed = verifySigned(q);
  const { borrower, dealer } = q.terms;
  const [source, before] = await Promise.all([server.getAccount(borrower), snapshot(borrower, dealer), assertTestnet()]);
  const auth = [
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: expectedTree(q.terms, "borrower"),
    }), signed,
  ];
  validateAuth(auth, q.terms);
  const attempt = builder(source).addOperation(Operation.invokeContractFunction({
    contract: GUARD, function: "execute_close", args: closeArgs(q.terms), auth,
  })).setTimeout(0).build();
  const result = await server.simulateTransaction(attempt, undefined, "enforce", true);
  check(rpc.Api.isSimulationError(result) && result.error.split("\n")[0].includes("Error(Contract, #8)"),
    "Expected the guard to reject a cancelled quote.");
  const after = await snapshot(borrower, dealer);
  unchanged(before, after);
  check(before.ledger <= result.latestLedger && result.latestLedger <= after.ledger, "Unordered observations.");
  return { error: result.error.split("\n")[0], ledger: result.latestLedger, before, after };
}
