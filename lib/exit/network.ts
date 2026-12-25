import { Address, rpc, scValToNative, xdr, type Transaction } from "@stellar/stellar-sdk";
import { verifyEnvelope } from "../proof.ts";
import { checkSelection } from "./rules.ts";
import { verifyDraft } from "../auth.ts";
import { archivedRecord } from "../archive.ts";
import { accountKeys, assertTestnet, entry, positionKey, quoteKey, server, simulate } from "../chain.ts";
import { saveFinalized, storedReceipt } from "../receipt-store.ts";
import { check, NETWORK, type Balances, type Quote, type Snapshot } from "../terms.ts";
import { decodePosition, observe, spending } from "./discovery.ts";
import { requireCheck, VerificationError } from "./errors.ts";
import { localVM, marketFor, v2, v21, type BlendMarket } from "./market.ts";
import { additionalKeys, nonceKey, V21_CPU } from "./resources.ts";
import type { Inspection, OwnerRequest, Position } from "./types.ts";

export type DealerAccount = {
  balances?: Balances; spendable: string | null; permitted: boolean;
};
export type MarketRead = {
  position: Position; sequence: string; borrower: Balances; positionXdr: string;
  accounts: Record<string, DealerAccount>; used: Set<string>;
  emissionEntries?: { key: xdr.LedgerKey; val: xdr.LedgerEntryData }[];
};

export function snapshot(read: MarketRead, dealer: string): Snapshot {
  const { ledger, dRate, bRate, debtShares, debt, collateralShares } = read.position;
  const balances = read.accounts[dealer].balances;
  check(balances, "Dealer account unavailable.");
  return { ledger, dRate, bRate, debtShares, debt, collateralShares, positionXdr: read.positionXdr,
    borrower: read.borrower, dealer: balances };
}

export function authNonce(q: Quote) {
  const c = verifyDraft(q).credentials;
  check(c.type === "sorobanCredentialsAddressV2", "Invalid nonce credential.");
  return c.value.nonce;
}

function wallet(rows: rpc.Api.GetLedgerEntriesResponse, who: string, reserve: number): DealerAccount {
  const [a, u] = accountKeys(who), account = entry(rows, a), line = entry(rows, u);
  if (account?.type !== "account" || a.type !== "account" || !account.value.accountId.equals(a.value.accountId) ||
    line?.type !== "trustline" || u.type !== "trustline" || !line.value.accountId.equals(u.value.accountId) ||
    !line.value.asset.equals(u.value.asset)) return { spendable: null, permitted: false };
  const { walletUsdc, signerAllowed } = spending(account.value, line.value, reserve);
  return { balances: { xlm: String(account.value.balance), usdc: String(line.value.balance) },
    spendable: walletUsdc === null ? null : String(walletUsdc), permitted: signerAllowed };
}

export function eligiblePosition(view: Inspection, market: BlendMarket) {
  if (view.state === "stale") throw new VerificationError("stale_read");
  if (view.poolStatus !== undefined && view.poolStatus !== market.allowedStatus) throw new VerificationError("pool_status");
  requireCheck(view.state === "eligible" && view.position && view.position.poolStatus === market.allowedStatus, "position");
  return view.position;
}

async function current(borrower: string, dealers: string[], offers: Quote[], market: BlendMarket = v2): Promise<MarketRead> {
  check(marketFor(market.network, market.guard) === market && offers.every(({ terms: t }) =>
    t.borrower === borrower && t.guard === market.guard && t.pool === market.pool), "Mismatched market read.");
  await assertTestnet().catch(() => { throw new VerificationError("rpc_read"); });
  const { wasm, emissions } = additionalKeys(borrower, market);
  const keys: xdr.LedgerKey[] = [...dealers.flatMap(accountKeys), ...wasm, ...emissions];
  // Verify the live price and limit in the existing same-ledger read. This
  // configuration key never enters the contract invocation's footprint.
  const compute = market === v21 && !localVM ? xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({
    configSettingId: xdr.ConfigSettingId.configSettingContractComputeV0,
  })) : undefined;
  if (compute) keys.push(compute);
  const checks = offers.map(q => ({ id: q.id, guard: quoteKey(q.terms), nonce: nonceKey(q.terms.dealer, authNonce(q)) }));
  keys.push(...checks.flatMap(q => [q.guard, q.nonce]));
  for (let attempt = 0; attempt < 4; attempt++) {
    const sample = await observe(borrower, market, keys).catch(() => { throw new VerificationError("rpc_read"); });
    if (!sample) continue;
    const { rows, head, reads } = sample;
    if (compute) {
      const cfg = entry(rows, compute);
      requireCheck(cfg?.type === "configSetting" && cfg.value.type === "configSettingContractComputeV0" &&
        cfg.value.value.txMaxInstructions === BigInt(V21_CPU.limit) &&
        cfg.value.value.feeRatePerInstructionsIncrement === V21_CPU.cost, "market_read");
    }
    const view = decodePosition(borrower, market, rows, head, reads, Math.floor(Date.now() / 1000));
    const position = eligiblePosition(view, market);
    const a = entry(rows, accountKeys(borrower)[0]);
    const raw = entry(rows, positionKey(borrower, market));
    const read = (who: string) => wallet(rows, who, head.headerXdr.baseReserve);
    const owner = read(borrower);
    requireCheck(raw?.type === "contractData" && a?.type === "account" &&
      owner.balances?.usdc === "0" && owner.permitted, "position");
    for (const key of wasm) {
      const code = entry(rows, key);
      check(code?.type === "contractCode" && code.value.hash.equals(key.value.hash), "Unverified contract code.");
    }
    const emissionEntries = rows.entries.filter(row => emissions.some(key => row.key.equals(key)));
    check(new Set(emissionEntries.map(row => row.key.toXdr("base64"))).size === emissionEntries.length,
      "Duplicate Blend emission observation.");
    const additional = [...wasm, ...emissionEntries.map(e => e.key)];
    position.liveUntil = Math.min(position.liveUntil, ...additional.map(k =>
      rows.entries.find(e => e.key.equals(k))?.liveUntilLedgerSeq ?? 0));
    return {
      position, sequence: String(a.value.seqNum), positionXdr: raw.value.val.toXdr("base64"),
      borrower: owner.balances, accounts: Object.fromEntries(dealers.map(who => [who, read(who)])),
      used: new Set(checks.filter(c => entry(rows, c.guard) || entry(rows, c.nonce)).map(c => c.id)),
      emissionEntries,
    };
  }
  throw new VerificationError("ledger_changed");
}

// A separate observation after confirmation. A successful close can leave
// no position entry, so require a same-ledger, unarchived getter to agree.
async function after(borrower: string, dealers: string[], market: BlendMarket = v2) {
  await assertTestnet();
  for (let attempt = 0; attempt < 4; attempt++) {
    const sample = await observe(borrower, market, dealers.flatMap(accountKeys));
    if (!sample) continue;
    const { rows, head, reads } = sample;
    const view = decodePosition(borrower, market, rows, head, reads, Math.floor(Date.now() / 1000));
    check(view.state === "no-debt", "Outstanding or unverified debt.");
    const read = (who: string) => wallet(rows, who, head.headerXdr.baseReserve).balances;
    const raw = entry(rows, positionKey(borrower, market));
    const left = raw?.type === "contractData" ? scValToNative(raw.value.val).collateral[market.collateralIndex] : 0n;
    return { ledger: rows.latestLedger, borrower: read(borrower), collateralShares: String(left ?? 0n),
      dealers: Object.fromEntries(dealers.map(who => [who, read(who)])) };
  }
  throw new Error("Unable to reconcile balances.");
}

export type Simulation = Awaited<ReturnType<typeof simulate>>;
export type MarketNetwork = {
  current: typeof current; after: typeof after; simulate: typeof simulate;
  availability: (q: Quote) => Promise<{ ledger: number; unused: boolean }>;
  enabled: () => boolean;
  send: (tx: Transaction, review: OwnerRequest, dispatching: () => void) => Promise<void>;
  lookup: (hash: string) => Promise<rpc.Api.GetTransactionResponse>;
  archived: (hash: string) => Promise<ReturnType<typeof archivedRecord>>;
  save: typeof saveFinalized; latest: () => Promise<number>;
};

export function checkDispatch(tx: Transaction, review: OwnerRequest, now: number) {
  const op = tx.operations[0], selected = review.selection;
  check(selected && tx.networkPassphrase === NETWORK && tx.operations.length === 1 &&
    tx.signatures.length === 1 && BigInt(tx.fee) <= 5_000_000n &&
    op.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" &&
    Address.fromScAddress(op.func.invokeContract.contractAddress).toString() === review.guard &&
    op.func.invokeContract.functionName.toString() === "execute_close", "Invalid signed request settlement.");
  // Bind the signed body to the original, pinned market and reviewed terms.
  checkSelection(tx, review, selected, now);
  verifyEnvelope(tx, review.borrower);
}

const enabled = () => !localVM && process.env.EXIT_TESTNET_SUBMISSION === "enabled";
export const testnet: MarketNetwork = {
  current, after, simulate, enabled,
  async availability(q) {
    const rows = await server.getLedgerEntries(quoteKey(q.terms), nonceKey(q.terms.dealer, authNonce(q)));
    return { ledger: rows.latestLedger, unused: rows.entries.length === 0 };
  },
  async send(tx, review, dispatching) {
    check(enabled(), "Live request settlement disabled.");
    checkDispatch(tx, review, Math.floor(Date.now() / 1000));
    // The coordinator already owns the durable hash. Reconcile all responses
    // (including dropped, duplicate and rejected submissions) by that hash.
    dispatching();
    await server.sendTransaction(tx);
  },
  async lookup(hash) { await assertTestnet(); return server.getTransaction(hash); },
  async archived(hash) {
    const saved = await storedReceipt(hash);
    check(saved?.txHash === hash && saved.network === NETWORK, "Wrong archive.");
    return archivedRecord(saved);
  },
  save: saveFinalized,
  async latest() { await assertTestnet(); return (await server.getLatestLedger()).sequence; },
};
