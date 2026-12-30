import { Account, Address, Contract, hash, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { accountKeys, assertTestnet, builder, entry, positionKey, server, verifyContracts } from "../chain.ts";
import { addr } from "../codec.ts";
import { account, check, UNIT } from "../terms.ts";
import { withdraw, withdrawalResult } from "../withdrawal.ts";
import { marketFor, v2, type BlendMarket } from "./market.ts";
import { evaluatePosition, type Reserve } from "./position.ts";
import type { Inspection, Position, Withdrawal } from "./types.ts";

type Entries = rpc.Api.GetLedgerEntriesResponse;
type Sim = rpc.Api.SimulateTransactionResponse;
type Head = rpc.Api.GetLatestLedgerResponse;
const sym = xdr.ScVal.scvSymbol;
const vector = xdr.ScVal.scvVec;
const footprint = (id: string) => new Contract(id).getFootprint();
function dataKey(id: string, key: xdr.ScVal, durability = xdr.ContractDataDurability.persistent) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(id).toScAddress(), durability, key,
  }));
}

export function discoveryKeys(borrower: string, m: BlendMarket) {
  check(marketFor(m.network, m.guard) === m, "Unverified market.");
  const auction = nativeToScVal({ auct_type: 0, user: borrower },
    { type: { auct_type: ["symbol", "u32"], user: ["symbol", "address"] } });
  const [wallet, line] = accountKeys(borrower);
  const reserves = (asset: string) => ["ResData", "ResConfig"].map(k => dataKey(m.pool, vector([sym(k), addr(asset)])));
  const balance = (asset: string) => dataKey(asset, vector([sym("Balance"), addr(m.pool)]));
  return {
    wallet, line, position: positionKey(borrower, m),
    auction: dataKey(m.pool, vector([sym("Auction"), auction]), xdr.ContractDataDurability.temporary),
    guard: footprint(m.guard), pool: footprint(m.pool), oracle: footprint(m.oracle),
    xlm: footprint(m.collateralAsset), usdc: footprint(m.debtAsset), list: dataKey(m.pool, sym("ResList")),
    xlmBalance: balance(m.collateralAsset), usdcBalance: balance(m.debtAsset),
    reserves: [...reserves(m.collateralAsset), ...reserves(m.debtAsset)],
  };
}

function value(rows: Entries, key: xdr.LedgerKey) {
  const row = entry(rows, key);
  check(row?.type === "contractData", "Missing market data.");
  return row.value.val;
}

function instance(rows: Entries, key: xdr.LedgerKey) {
  const data = value(rows, key);
  check(data.type === "scvContractInstance", "Missing contract.");
  return data.instance;
}

function archived(result: Sim) {
  return !rpc.Api.isSimulationError(result) && (rpc.Api.isSimulationRestore(result) ||
    !!result.transactionData.build().ext.value?.archivedSorobanEntries.length);
}

function returnedValue(result: Sim) {
  check(!rpc.Api.isSimulationError(result) && !archived(result) && result.result &&
    !result.result.auth.length, "Inconclusive getter.");
  return result.result.retval;
}

export const decode = (result: Sim) => scValToNative(returnedValue(result));

export function reserve(sim: Sim, m: BlendMarket, index: number, asOf: number): Reserve {
  const r = decode(sim);
  check(r.asset === m.reserves[index] && r.config.index === index &&
    typeof r.config.enabled === "boolean" && r.config.decimals === m.decimals && r.scalar === UNIT &&
    typeof r.data.b_rate === "bigint" && r.data.b_rate > 0n && typeof r.data.d_rate === "bigint" &&
    r.data.d_rate > 0n && typeof r.data.b_supply === "bigint" && r.data.b_supply > 0n &&
    typeof r.data.d_supply === "bigint" && r.data.d_supply >= 0n && r.data.last_time === BigInt(asOf),
    "Unexpected reserve data.");
  return r;
}

function masterAllowed(a: xdr.AccountEntry) {
  const [master, low, medium] = a.thresholds.toBytes();
  return master >= Math.max(1, low, medium);
}

// Recovery depends only on the active Testnet account, even after the
// position and trustline have gone away.
export async function activeSigner(who: string) {
  await assertTestnet();
  const [key] = accountKeys(who);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [rows, head] = await Promise.all([server.getLedgerEntries(key), server.getLatestLedger()]);
    if (head.sequence !== rows.latestLedger) continue;
    const a = entry(rows, key);
    const age = Math.floor(Date.now() / 1000) - Number(head.closeTime);
    return age >= -5 && age <= 30 && a?.type === "account" &&
      key.type === "account" && a.value.accountId.equals(key.value.accountId) && masterAllowed(a.value);
  }
  return false;
}

export function spending(a: xdr.AccountEntry, line: xdr.TrustLineEntry | undefined, baseReserve: number) {
  const signerAllowed = masterAllowed(a);
  const sponsors = a.ext.value?.ext.value;
  const units = 2 + a.numSubEntries + (sponsors?.numSponsoring ?? 0) - (sponsors?.numSponsored ?? 0);
  check(units >= 0 && baseReserve > 0, "Invalid wallet reserve.");
  const free = a.balance - BigInt(units) * BigInt(baseReserve) - (a.ext.value?.liabilities.selling ?? 0n);
  const walletUsdc = line && (line.flags & 1) === 1 ? line.balance - (line.ext.value?.liabilities.selling ?? 0n) : null;
  check(walletUsdc === null || walletUsdc >= 0n, "Invalid trustline liabilities.");
  return { walletXlm: free > 0n ? free : 0n, walletUsdc, signerAllowed, hasUsdcBalance: !!line?.balance };
}

function unsupported(borrower: string, reason: string, ledger: number, asOf: number, poolStatus: number): Inspection {
  return { borrower, state: "unsupported", reason, ledger, asOf, poolStatus };
}

export function decodePosition(borrower: string, m: BlendMarket, rows: Entries, head: Head,
  reads: Sim[], now: number): Inspection {
  const ledger = rows.latestLedger, asOf = Number(head.closeTime);
  const stale: Inspection = { borrower, state: "stale", reason: "The ledger or price is stale. Refresh to try again." };
  if (reads.length !== 6 || head.sequence !== ledger || reads.some(s => s.latestLedger !== ledger) ||
    !Number.isSafeInteger(asOf) || now - asOf > 30 || asOf > now + 5) return stale;
  const header = head.headerXdr;
  check(header.ledgerSeq === ledger && header.scpValue.closeTime === BigInt(asOf) && header.baseFee > 0,
    "Ledger header mismatch.");
  const k = discoveryKeys(borrower, m);
  const live = (key: xdr.LedgerKey) => rows.entries.find(e => e.key.equals(key))?.liveUntilLedgerSeq ?? 0;
  verifyContracts(rows, m);
  const pool = instance(rows, k.pool);
  const configs = pool.storage?.filter(e => e.key.equals(sym("Config")));
  check(configs?.length === 1, "Missing or ambiguous pool configuration.");
  const [configEntry] = configs;
  const config = scValToNative(configEntry.val);
  const status = config.status;
  const oracle = instance(rows, k.oracle).executable;
  const list = scValToNative(value(rows, k.list));
  check(Number.isSafeInteger(status) && config.oracle === m.oracle && typeof config.min_collateral === "bigint" &&
    config.min_collateral >= 0n && oracle.type === "contractExecutableWasm" &&
    oracle.wasmHash.toString() === m.oracleHash && JSON.stringify(list) === JSON.stringify(m.reserves) &&
    [k.xlm, k.usdc].every(key => instance(rows, key).executable.type === "contractExecutableStellarAsset"),
    "Unverified V2 market.");
  const keys = [k.guard, k.pool, k.oracle, k.list, k.xlm, k.usdc, ...k.reserves, k.xlmBalance, k.usdcBalance];
  const liveUntil = Math.min(...keys.map(live), entry(rows, k.position) ? live(k.position) : Infinity);
  if (liveUntil < ledger || reads.some(archived)) return stale;
  const wallet = entry(rows, k.wallet), line = entry(rows, k.line);
  if (wallet?.type !== "account") return { state: "unavailable", borrower, ledger, asOf, poolStatus: status,
    reason: "No active account at this address." };
  check(!line || line.type === "trustline", "Unexpected trustline entry.");
  const raw = entry(rows, k.position);
  check(!raw || raw.type === "contractData", "Unexpected position entry.");
  // Absence from the active ledger alone is insufficient to infer zero
  // debt. Require an unarchived, same-ledger getter to agree with the row.
  const confirmed = returnedValue(reads[5]);
  const p = scValToNative(confirmed);
  check(p?.liabilities && p.collateral && p.supply && (raw ? confirmed.equals(raw.value.val) :
    [p.liabilities, p.collateral, p.supply].every(map => !Object.keys(map).length)), "Position getter mismatch.");
  if (!raw || Object.keys(p.liabilities).length === 0)
    return { state: "no-debt", borrower, ledger, asOf, poolStatus: status };
  if (Object.keys(p.liabilities).join() !== String(m.debtIndex) ||
    Object.keys(p.collateral).join() !== String(m.collateralIndex) || Object.keys(p.supply).length)
    return unsupported(borrower, "Only one Blend USDC debt with XLM collateral and no other supply is supported.",
      ledger, asOf, status);
  const collateralShares = p.collateral[m.collateralIndex], debtShares = p.liabilities[m.debtIndex];
  const collateral = reserve(reads[0], m, m.collateralIndex, asOf);
  const debt = reserve(reads[1], m, m.debtIndex, asOf);
  check(typeof collateralShares === "bigint" && collateralShares > 0n && collateralShares <= collateral.data.b_supply &&
    typeof debtShares === "bigint" && debtShares > 0n && debtShares <= debt.data.d_supply &&
    decode(reads[2]) === m.priceDecimals, "Invalid reserves or position.");
  const prices = [decode(reads[3]), decode(reads[4])];
  check(prices.every(q => typeof q?.price === "bigint" && q.price > 0n && typeof q.timestamp === "bigint"),
    "Missing oracle prices.");
  if (prices.some(q => q.timestamp > BigInt(asOf) || q.timestamp < BigInt(asOf - m.maxPriceAge))) return stale;
  const balances = [k.xlmBalance, k.usdcBalance].map(key => scValToNative(value(rows, key)));
  check(balances.every(b => b.authorized === true && typeof b.amount === "bigint" && b.amount >= 0n),
    "Pool balances unavailable.");
  const inspection = evaluatePosition({
    market: m, borrower, ledger, asOf, liveUntil, status, baseFee: header.baseFee,
    positionHash: xdr.encodeBytes(hash(raw.value.val.toXdr()), "hex"),
    collateral, debt, debtShares, collateralShares, poolXlm: balances[0].amount, minCollateral: config.min_collateral,
    xlmPrice: prices[0].price, usdcPrice: prices[1].price, priceTime: Math.min(...prices.map(q => Number(q.timestamp))),
    inLiquidation: !!entry(rows, k.auction), ...spending(wallet.value, line?.value, header.baseReserve),
  });
  if (inspection.position) {
    const config = vector([configEntry.val, value(rows, k.reserves[1]), value(rows, k.reserves[3])]);
    inspection.position.configHash = xdr.encodeBytes(hash(config.toXdr()), "hex");
  }
  return inspection;
}

export async function observe(borrower: string, m: BlendMarket, extraKeys: xdr.LedgerKey[] = []) {
  const k = discoveryKeys(borrower, m);
  const read = (contract: string, method: string, ...args: xdr.ScVal[]) => {
    const tx = builder(new Account(borrower, "0")).addOperation(new Contract(contract).call(method, ...args))
      .setTimeout(0).build();
    return server.simulateTransaction(tx, undefined, "enforce", true);
  };
  const price = (id: string) => read(m.oracle, "lastprice", vector([sym("Stellar"), addr(id)]));
  const [rows, head, ...reads] = await Promise.all([
    server.getLedgerEntries(...Object.values(k).flat(), ...extraKeys), server.getLatestLedger(),
    read(m.pool, "get_reserve", addr(m.collateralAsset)), read(m.pool, "get_reserve", addr(m.debtAsset)),
    read(m.oracle, "decimals"), price(m.collateralAsset), price(m.debtAsset),
    read(m.pool, "get_positions", addr(borrower)),
  ]);
  if (head.sequence !== rows.latestLedger || reads.some(s => s.latestLedger !== rows.latestLedger)) return;
  return { rows, head, reads };
}

// Compare the shortfall at the oracle price. This is not a swap quote. Only
// label a withdrawal as simulated when its exact events match this ledger.
async function probe(p: Position, rows: Entries): Promise<Withdrawal | undefined> {
  if (p.walletUsdc === null) return;
  const gap = BigInt(p.debt) - BigInt(p.walletUsdc);
  if (gap <= 0n) return;
  const price = BigInt(p.xlmPrice);
  const amount = (gap * BigInt(p.usdcPrice) + price - 1n) / price;
  const estimate: Withdrawal = { amount: String(amount), result: "estimate" };
  const a = entry(rows, accountKeys(p.borrower)[0]);
  if (a?.type !== "account" || amount > BigInt(p.collateral)) return estimate;
  try {
    const market = marketFor(p.network, p.guard);
    const result = await withdraw(new Account(p.borrower, String(a.value.seqNum)), amount, market);
    if (result.latestLedger !== p.ledger || archived(result)) return estimate;
    const event = withdrawalResult(result, p.borrower, amount, BigInt(p.collateralShares), BigInt(p.bRate), market);
    if (event.status === "REJECTED") return { amount: String(amount), result: "blocked" };
    if (rpc.Api.isSimulationError(result) || !result.result) return estimate;
    const after = scValToNative(result.result.retval);
    if (Object.keys(after.liabilities).join() !== String(market.debtIndex) ||
      after.liabilities[market.debtIndex] !== BigInt(p.debtShares) ||
      Object.keys(after.collateral).join() !== String(market.collateralIndex) ||
      after.collateral[market.collateralIndex] !== BigInt(p.collateralShares) - BigInt(event.simulatedShares) ||
      Object.keys(after.supply).length) return estimate;
    return { amount: String(amount), result: "passed" };
  } catch { return estimate; }
}

export async function inspectPosition(address: unknown, compare = true, market: BlendMarket = v2): Promise<Inspection> {
  const borrower = account(address);
  check(marketFor(market.network, market.guard) === market, "Unverified market.");
  try {
    check((await server.getNetwork()).passphrase === market.network, "Unexpected network.");
    for (let attempt = 0; attempt < 4; attempt++) {
      const sample = await observe(borrower, market);
      if (!sample) continue;
      const result = decodePosition(borrower, market, sample.rows, sample.head, sample.reads, Math.floor(Date.now() / 1000));
      if (compare && result.position) result.withdrawal = await probe(result.position, sample.rows);
      if (result.asOf && Math.floor(Date.now() / 1000) - result.asOf > 30)
        return { borrower, state: "stale", reason: "The ledger is stale. Refresh to try again." };
      return result;
    }
    return { borrower, state: "stale", reason: "Reads crossed ledger closes. Refresh to try again." };
  } catch {
    return { borrower, state: "unavailable", reason: "Couldn’t verify this position on Stellar. Try again." };
  }
}
