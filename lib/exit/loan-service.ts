import { hash, rpc, scValToNative, SorobanDataBuilder, StrKey, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { ensureBlendEmissionFootprint } from "../blend-footprint.ts";
import { openRecord, sealRecord } from "../cas.ts";
import { accountKeys, assertTestnet, entry, server } from "../chain.ts";
import { txId, verifyEnvelope } from "../proof.ts";
import { check, NETWORK, PRINCIPAL, UNIT, USDC, XLM } from "../terms.ts";
import { decode, decodePosition, discoveryKeys, observe, reserve, spending } from "./discovery.ts";
import { exact, invalid, Rejection } from "./errors.ts";
import { publicRfqMarket as m } from "./market.ts";
import { digest } from "./message.ts";
import { testnet } from "./network.ts";
import { footprintCovers } from "./pricing.ts";
import { additionalKeys } from "./resources.ts";
import type { RequestStore } from "./store.ts";
import { checkLoan, checkRecipient, loanCall, LOAN_COLLATERAL, LOAN_MAX_FEE, LOAN_WINDOW } from "./test-loan.ts";

type Sample = NonNullable<Awaited<ReturnType<typeof observe>>>;
function requireLoan(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Rejection(409, message);
}

export function loanSource(borrower: string, recipient: string, { rows, head, reads }: Sample, now: number) {
  checkRecipient(borrower, recipient);
  const k = discoveryKeys(borrower, m);
  const view = decodePosition(borrower, m, rows, head, reads, now);
  const position = decode(reads[5]);
  requireLoan(view.state === "no-debt" && view.poolStatus === m.allowedStatus && view.asOf &&
    !entry(rows, k.auction) && !Object.keys(position.supply).length && !Object.keys(position.collateral).length,
    "Use an empty Blend V2.1 position with pool status 1 and no liquidation auction.");
  const asset = reserve(reads[0], m, m.collateralIndex, view.asOf);
  const debt = reserve(reads[1], m, m.debtIndex, view.asOf);
  const asOf = view.asOf;
  const prices = reads.slice(3, 5).map(decode);
  const [xlm, usdc] = prices;
  requireLoan(asset.config.enabled && debt.config.enabled && decode(reads[2]) === m.priceDecimals &&
    prices.every(p => typeof p?.price === "bigint" && p.price > 0n && typeof p.timestamp === "bigint" &&
      p.timestamp <= BigInt(asOf) && p.timestamp >= BigInt(asOf - m.maxPriceAge)) &&
    LOAN_COLLATERAL * xlm.price * BigInt(asset.config.c_factor) * BigInt(debt.config.l_factor) >
      PRINCIPAL * usdc.price * UNIT * UNIT, "Check the Blend reserves, oracle prices and collateral coverage.");
  const source = entry(rows, k.wallet), line = entry(rows, k.line);
  const [accountKey, lineKey] = accountKeys(recipient);
  const destination = entry(rows, accountKey), incoming = entry(rows, lineKey);
  check(source?.type === "account" && k.wallet.type === "account" && source.value.accountId.equals(k.wallet.value.accountId),
    "Wrong loan source.");
  requireLoan(line?.type === "trustline" && k.line.type === "trustline" && line.value.accountId.equals(source.value.accountId) &&
    line.value.asset.equals(k.line.value.asset) && line.value.balance === 0n && (line.value.flags & 1) === 1,
    "Use a borrower with an authorized Blend USDC trustline and a zero balance.");
  const wallet = spending(source.value, line.value, head.headerXdr.baseReserve);
  requireLoan(wallet.signerAllowed && wallet.walletUsdc === 0n && head.headerXdr.baseFee <= Number(m.inclusionBid) &&
    wallet.walletXlm >= LOAN_COLLATERAL + LOAN_MAX_FEE + UNIT / 2n,
    "The borrower needs signing authority and 285.55 spendable Testnet XLM including fees.");
  requireLoan(destination?.type === "account" && accountKey.type === "account" &&
    destination.value.accountId.equals(accountKey.value.accountId) && incoming?.type === "trustline" &&
    lineKey.type === "trustline" && incoming.value.accountId.equals(destination.value.accountId) &&
    incoming.value.asset.equals(lineKey.value.asset) && (incoming.value.flags & 1) === 1 &&
    incoming.value.limit - incoming.value.balance - (incoming.value.ext.value?.liabilities.buying ?? 0n) >= PRINCIPAL,
    "The recipient needs an authorized Blend USDC trustline with room for 100 USDC.");
  return String(source.value.seqNum);
}

export function loanEffects(borrower: string, recipient: string, result: xdr.ScVal, events: xdr.ContractEvent[]) {
  const p = scValToNative(result);
  const collateral = p.collateral[m.collateralIndex], debt = p.liabilities[m.debtIndex];
  check(Object.keys(p.collateral).length === 1 && Object.keys(p.liabilities).length === 1 &&
    !Object.keys(p.supply).length && typeof collateral === "bigint" && collateral > 0n &&
    typeof debt === "bigint" && debt > 0n, "Unexpected Blend V2.1 position.");
  const rows = events.filter(e => e.type.name === "contract").map(e => ({
    id: e.contractId && StrKey.encodeContract(e.contractId.toBytes()),
    topics: e.body.value.topics.map(t => scValToNative(t)), value: scValToNative(e.body.value.data),
  }));
  function one(id: string, name: string, from: string, to: string) {
    const matches = rows.filter(r => r.id === id && r.topics[0] === name && r.topics[1] === from && r.topics[2] === to);
    check(matches.length === 1, "Missing or ambiguous test loan event.");
    return matches[0].value;
  }
  const supplied = one(m.pool, "supply_collateral", XLM, borrower);
  const borrowed = one(m.pool, "borrow", USDC, borrower);
  check(rows.length === 4 && supplied[0] === LOAN_COLLATERAL && supplied[1] === collateral &&
    borrowed[0] === PRINCIPAL && borrowed[1] === debt &&
    one(XLM, "transfer", borrower, m.pool) === LOAN_COLLATERAL &&
    one(USDC, "transfer", m.pool, recipient) === PRINCIPAL, "Unexpected test loan transfers.");
  return { collateralShares: String(collateral), debtShares: String(debt) };
}

export async function priceLoan(borrower: string, recipient: string, approved?: Transaction) {
  checkRecipient(borrower, recipient);
  await assertTestnet();
  const { wasm, emissions } = additionalKeys(borrower, m);
  for (let attempt = 0; attempt < 4; attempt++) {
    const sample = await observe(borrower, m, [...accountKeys(recipient), ...wasm, ...emissions]);
    if (!sample) continue;
    const { rows, head } = sample;
    const time = Math.floor(Date.now() / 1000);
    const sequence = loanSource(borrower, recipient, sample, time);
    for (const key of wasm) {
      const row = entry(rows, key);
      check(row?.type === "contractCode" && row.value.hash.equals(key.value.hash), "Unverified loan contract.");
    }
    const raw = approved ?? loanCall(borrower, recipient, sequence, Number(head.closeTime) + LOAN_WINDOW).build();
    requireLoan(BigInt(raw.sequence) === BigInt(sequence) + 1n, "Account sequence changed. Review the loan again.");
    const sim = await server.simulateTransaction(raw, approved ? undefined : { cpuInstructions: 850_000 }, "enforce", true);
    if (sim.latestLedger !== head.sequence) continue;
    requireLoan(!rpc.Api.isSimulationError(sim) && !rpc.Api.isSimulationRestore(sim) && sim.result &&
      !sim.transactionData.build().ext.value?.archivedSorobanEntries.length, "Blend V2.1 could not simulate this loan.");
    loanEffects(borrower, recipient, sim.result.retval, sim.events.filter(e => e.inSuccessfulContractCall).map(e => e.event));
    const { tx } = await ensureBlendEmissionFootprint(rpc.assembleTransaction(raw, sim).build(),
      async () => rows, { minLedger: head.sequence, market: m });
    const data = checkLoan(tx, borrower, recipient, time);
    check(data.resourceFee >= BigInt(sim.minResourceFee), "Invalid loan fee.");
    if (approved) {
      const sealed = checkLoan(approved, borrower, recipient, time);
      const a = sealed.resources, b = data.resources;
      requireLoan(sealed.resourceFee >= data.resourceFee && sealed.ext.equals(data.ext) &&
        a.instructions >= b.instructions && a.diskReadBytes >= b.diskReadBytes && a.writeBytes >= b.writeBytes &&
        footprintCovers(a.footprint, b.footprint, borrower, m), "Resource requirements changed. Review the loan again.");
      return { tx: approved, ledger: head.sequence };
    }
    const padded = new SorobanDataBuilder(data).setResourceFee(data.resourceFee + 10_000n).build();
    const reviewed = TransactionBuilder.cloneFrom(tx, { fee: m.inclusionBid, sorobanData: padded }).build();
    checkLoan(reviewed, borrower, recipient, time);
    return { tx: reviewed, ledger: head.sequence };
  }
  throw new Rejection(409, "Reads crossed a ledger close. Review the loan again.");
}

export const loanNetwork = {
  price: priceLoan, enabled: testnet.enabled, lookup: testnet.lookup,
  async send(tx: Transaction) {
    check(testnet.enabled(), "Testnet submission disabled.");
    await server.sendTransaction(tx);
  },
};

export function confirmedLoan(record: rpc.Api.GetSuccessfulTransactionResponse, borrower: string, recipient: string) {
  const { resultXdr, resultMetaXdr: meta, envelopeXdr, txHash, ledger } = record;
  const tx = new Transaction(envelopeXdr, NETWORK);
  check(!record.feeBump && txId(tx) === txHash && tx.signatures.length === 1 &&
    meta.type === "v4" && meta.value.operations.length === 1 && resultXdr.result.type === "txSuccess" &&
    resultXdr.feeCharged > 0n && resultXdr.feeCharged <= BigInt(tx.fee), "Unverified loan confirmation.");
  verifyEnvelope(tx, borrower);
  const createdAt = Number(record.createdAt);
  check(Number.isSafeInteger(createdAt) && createdAt > 0, "Invalid loan close time.");
  checkLoan(tx, borrower, recipient, createdAt, true);
  const { events } = meta.value.operations[0];
  const value = meta.value.sorobanMeta?.returnValue;
  const op = resultXdr.result.value[0];
  check(value && op.type === "opInner" && op.value.type === "invokeHostFunction" &&
    op.value.value.type === "invokeHostFunctionSuccess" && op.value.value.value.toString() ===
      xdr.encodeBytes(hash(new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue: value }).toXdr()), "hex"),
    "Unverified loan events.");
  return { hash: txHash, ledger, ...loanEffects(borrower, recipient, value, events) };
}

const base = ["action", "borrower", "recipient"];
async function checkPrior(net: typeof loanNetwork, previous?: { hash: string; until: number }) {
  if (!previous) return;
  const prior = await net.lookup(previous.hash);
  requireLoan(prior.txHash === previous.hash && prior.status === rpc.Api.GetTransactionStatus.NOT_FOUND &&
    prior.latestLedgerCloseTime > previous.until, "Check the original loan transaction before opening another.");
}

type Store = (initialize?: boolean) => Promise<RequestStore | undefined>;
const lifetime = 3600;
const prefix = (borrower: string) => "cq_loan_" + digest(borrower).slice(0, 20) + "_";
const markerName = (borrower: string, id: string) => prefix(borrower) + digest(id).slice(0, 16);
const scope = (origin: string, borrower: string) => ["loan-v1", origin, NETWORK, m.guard, m.pool, borrower].join("/");
export function loanCookie(origin: string, borrower: string, id: string, value = "") {
  return markerName(borrower, id) + "=" + value + "; Path=/api/requests; HttpOnly; SameSite=Strict; Max-Age=" +
    (value ? lifetime : 0) + (origin.startsWith("https://") ? "; Secure" : "");
}

async function lookupLoan(net: typeof loanNetwork, borrower: string, recipient: string, id: string) {
  const record = await net.lookup(id);
  check(record.txHash === id, "Wrong loan hash.");
  if (record.status === rpc.Api.GetTransactionStatus.SUCCESS) return { status: "confirmed" as const,
    ...confirmedLoan(record, borrower, recipient) };
  return { hash: id, status: record.status === rpc.Api.GetTransactionStatus.FAILED ? "failed" as const : "pending" as const };
}

// Set the marker before the wallet prompt so a lost dispatch response cannot
// erase the recovery path. Only a matching durable claim activates a preview.
export async function recoverLoan(request: Request, origin: string, borrower: string, net: typeof loanNetwork,
  store: Store, now: () => number) {
  const cookies = request.headers.get("cookie")?.split(";").map(c => c.trim()).filter(c => c.startsWith(prefix(borrower)));
  if (!cookies?.length) return;
  const db = await store();
  check(db, "Private storage unavailable.");
  for (const cookie of cookies) {
    const [name, value, extra] = cookie.split("=");
    if (!value || extra !== undefined || value.length > 512 ||
      value.split(".").some(s => Buffer.from(s, "base64url").toString("base64url") !== s)) continue;
    let mark: { hash: string; sequence: string; recipient: string; expires: number };
    try { mark = openRecord(value, db.loanKey, scope(origin, borrower)); }
    catch { continue; }
    if (mark.expires <= now() || name !== markerName(borrower, mark.hash)) continue;
    const { previous } = await db.loanAttempt(borrower, mark.sequence);
    if (previous?.hash !== mark.hash) continue;
    return lookupLoan(net, borrower, mark.recipient, mark.hash).catch(() => ({ hash: mark.hash, status: "pending" as const }));
  }
}

export async function loanAction(body: Record<string, unknown>, borrower: string, recipient: string,
  net: typeof loanNetwork, store: Store, now: () => number, origin: string) {
  if (body.action === "prepare") {
    exact(body, base);
    const { tx, ledger } = await net.price(borrower, recipient);
    checkLoan(tx, borrower, recipient, now());
    const enabled = net.enabled(), db = await store(enabled);
    if (db) await checkPrior(net, (await db.loanAttempt(borrower, tx.sequence)).previous);
    const id = txId(tx);
    let cookie: string | undefined;
    if (enabled) {
      check(db, "Private storage unavailable.");
      const marker = sealRecord({ hash: id, sequence: tx.sequence, recipient, expires: now() + lifetime },
        db.loanKey, scope(origin, borrower));
      cookie = loanCookie(origin, borrower, id, marker);
    }
    return { envelope: tx.toXdr(), hash: id, ledger, enabled, cookie };
  }
  const id = body.hash;
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw invalid();
  if (body.action === "status") {
    exact(body, [...base, "hash"]);
    return lookupLoan(net, borrower, recipient, id);
  }
  exact(body, [...base, "hash", "envelope"]);
  if (body.action !== "open" || typeof body.envelope !== "string") throw invalid();
  requireLoan(net.enabled(), "Testnet submission is disabled.");
  let signed: Transaction, unsigned: Transaction;
  try {
    signed = new Transaction(body.envelope, NETWORK);
    check(signed.signatures.length === 1 && txId(signed) === id, "Incorrect loan approval.");
    verifyEnvelope(signed, borrower);
    const sorobanData = checkLoan(signed, borrower, recipient, now());
    unsigned = TransactionBuilder.cloneFrom(signed, { sorobanData }).build();
  } catch { throw invalid(); }
  // Never send the wallet signature to simulation. Check the original body
  // again after the prompt, then durably reserve this sequence before sending.
  check(!unsigned.signatures.length && txId(unsigned) === id, "Loan body changed.");
  const db = await store(true);
  check(db, "Private storage unavailable.");
  const { previous, claim } = await db.loanAttempt(borrower, signed.sequence);
  if (previous?.hash === id) return { hash: id, status: "pending" };
  await checkPrior(net, previous);
  await net.price(borrower, recipient, unsigned);
  checkLoan(signed, borrower, recipient, now());
  requireLoan(net.enabled(), "Testnet submission is disabled.");
  if (!await claim(id, Number(signed.timeBounds!.maxTime))) {
    // Another tab may already be sending this exact transaction.
    const winner = await db.loanAttempt(borrower, signed.sequence);
    requireLoan(winner.previous?.hash === id, "Check the original loan transaction.");
    return { hash: id, status: "pending" };
  }
  // A dropped reply is indistinguishable from acceptance. Reconcile only by hash.
  await net.send(signed).catch(() => undefined);
  return { hash: id, status: "pending" };
}
