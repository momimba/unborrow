import {
  Address, extractBaseAddress, FeeBumpTransaction, hash, Keypair, rpc, scValToNative, StrKey, Transaction, xdr,
} from "@stellar/stellar-sdk";
import { checkCancellation, checkCloseTx, checkSettlement } from "./auth.ts";
import { checkDirectMarket, readPosition, server, snapshot, unchanged } from "./chain.ts";
import { addr, quoteHash, quoteValue } from "./codec.ts";
import { marketFor } from "./exit/market.ts";
import { ice, verifyRehearsal } from "./on-ice.ts";
import { collateralAfter } from "./collateral.ts";
import {
  type Cancellation, check, checkTerms, NETWORK, type NetworkFee, payoff, type Proof, type Quote,
  type Snapshot, type Terms, USDC, verifyAccrual, XLM,
} from "./terms.ts";

export function txId(tx: Transaction | FeeBumpTransaction) {
  return xdr.encodeBytes(tx.hash(), "hex");
}

export function verifyEnvelope(tx: Transaction, who: string) {
  const key = Keypair.fromPublicKey(who);
  check(tx.signatures.some(s => key.verify(tx.hash(), s.signature.toBytes())),
    "Transaction signature does not match the signing account.");
}

export function settlementEvents(events: xdr.ContractEvent[], terms: Terms) {
  checkTerms(terms);
  return decodeTransfers(events, terms, terms.pool);
}

function decodeTransfers(events: xdr.ContractEvent[], terms: Terms, pool: string) {
  const { borrower, dealer, debtShares, cap, payout } = terms;
  const rows = events.map(e => ({
    id: e.contractId && StrKey.encodeContract(e.contractId.toBytes()),
    topics: e.body.value.topics.map(t => scValToNative(t)),
    data: scValToNative(e.body.value.data),
  }));
  function match(id: string, name: string, a: string, b: string) {
    return rows.filter(r => r.id === id && r.topics[0] === name &&
      r.topics[1] === a && r.topics[2] === b);
  }
  function single(id: string, name: string, a: string, b: string) {
    const matches = match(id, name, a, b);
    check(matches.length === 1, `Missing or ambiguous ${name} event for ${id}.`);
    return matches[0].data;
  }
  const [paid, shares] = single(pool, "repay", USDC, borrower);
  const [withdrawn, burned] = single(pool, "withdraw_collateral", XLM, borrower);
  const sent = single(USDC, "transfer", dealer, pool);
  const refunds = match(USDC, "transfer", pool, dealer);
  const refund = refunds[0]?.data ?? 0n;
  const received = single(XLM, "transfer", pool, dealer);
  check(rows.filter(r => r.topics[0] === "transfer").length === 2 + refunds.length,
    "Unexpected additional token transfer in settlement.");
  check(shares === BigInt(debtShares) && sent === BigInt(cap) && refunds.length <= 1 &&
    refund >= 0n && paid === sent - refund && paid > 0n && paid <= BigInt(cap),
    "Blend debt and USDC transfer events do not reconcile.");
  check(withdrawn === received && received === BigInt(payout), "XLM transfer or withdrawal mismatch.");
  return { debtSpent: String(paid), refund: String(refund), payout: String(received), burned: String(burned) };
}

type RecordXdr = Pick<rpc.Api.GetSuccessfulTransactionResponse,
  "txHash" | "ledger" | "envelopeXdr" | "resultXdr" | "resultMetaXdr"> & { feeBump?: boolean };

// Use the finalized outer result. A fee bid, wallet delta and USDC repayment
// refund are separate quantities. Fee events are signed amounts in stroops.
function networkFee(envelope: Transaction | FeeBumpTransaction, charged: bigint,
  meta: xdr.TransactionMetaV4): NetworkFee {
  const feeBump = envelope instanceof FeeBumpTransaction;
  const payer = extractBaseAddress(feeBump ? envelope.feeSource : envelope.source);
  let debit = 0n;
  let refund = 0n;
  for (const { event, stage } of meta.events) {
    const { topics, data } = event.body.value;
    if (!topics.length || scValToNative(topics[0]) !== "fee") continue;
    check(event.contractId && StrKey.encodeContract(event.contractId.toBytes()) === XLM &&
      topics.length === 2 && scValToNative(topics[1]) === payer, "Network fee payer mismatch.");
    const value = scValToNative(data);
    check(typeof value === "bigint", "Invalid network fee event.");
    if (stage.name === "transactionEventStageBeforeAllTxs" && value > 0n) debit += value;
    else if (stage.name !== "transactionEventStageBeforeAllTxs" && value < 0n) refund -= value;
    else throw new Error("Unexpected network fee event.");
  }
  check(debit > 0n && debit <= BigInt(envelope.fee) && charged >= 0n && debit - refund === charged,
    "Network fee events disagree with feeCharged.");
  const fee: NetworkFee = {
    label: "Network fee", payer, feeBump, stroops: String(charged),
    debitStroops: String(debit), refundStroops: String(refund),
  };
  const ext = meta.sorobanMeta?.ext;
  if (ext?.type === "v1") {
    const { rentFeeCharged, totalRefundableResourceFeeCharged, totalNonRefundableResourceFeeCharged } = ext.v1;
    check(rentFeeCharged >= 0n && rentFeeCharged <= totalRefundableResourceFeeCharged &&
      totalNonRefundableResourceFeeCharged >= 0n &&
      totalRefundableResourceFeeCharged + totalNonRefundableResourceFeeCharged <= charged,
      "Inconsistent finalized resource fees.");
    fee.rentStroops = String(rentFeeCharged);
  }
  return fee;
}

function decodeTerms(tx: Transaction, cancel: boolean, rehearsal: boolean): Terms {
  const op = tx.operations[0];
  check(op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract" &&
    op.func.invokeContract.functionName.toString() === (cancel ? "cancel_quote" : "execute_close") &&
    op.func.invokeContract.args.length === 1, "This transaction is not the requested Close Quote operation.");
  const guard = Address.fromScAddress(op.func.invokeContract.contractAddress).toString();
  if (rehearsal) check(guard === ice.guard, "Unexpected On Ice guard.");
  const [encoded] = op.func.invokeContract.args;
  const q = scValToNative(encoded);
  const t = {
    guard, pool: q.pool, dealer: q.dealer, borrower: q.borrower,
    debtAsset: q.debt_asset, collateralAsset: q.collateral_asset,
    debtShares: String(q.expected_debt_shares), cap: String(q.max_repay_amount),
    payout: String(q.agreed_collateral_payout), expiryLedger: q.expiry_ledger, nonce: String(q.nonce),
  };
  if (!rehearsal) checkTerms(t);
  check(quoteValue(t).equals(encoded), "Non-canonical or incomplete guard arguments.");
  return t;
}

function contractChange(changes: xdr.LedgerEntryChange[], kind: "ledgerEntryState" | "ledgerEntryUpdated" | "ledgerEntryCreated",
  address: string, key: xdr.ScVal) {
  const matching = changes.flatMap(change => {
    if (change.type !== kind) return [];
    const row = change.value.data;
    if (row.type !== "contractData" || Address.fromScAddress(row.value.contract).toString() !== address ||
      !row.value.key.equals(key)) return [];
    return [row.value.val];
  });
  check(matching.length === 1, "Missing or ambiguous ledger change in the confirmed record.");
  return scValToNative(matching[0]);
}

function guardRecord(record: RecordXdr, cancel: boolean, rehearsal = false) {
  const { ledger, txHash, envelopeXdr, resultMetaXdr: meta, resultXdr } = record;
  const envelope = envelopeXdr.type === "envelopeTypeTxFeeBump"
    ? new FeeBumpTransaction(envelopeXdr, NETWORK) : new Transaction(envelopeXdr, NETWORK);
  const bumped = envelope instanceof FeeBumpTransaction;
  const tx = bumped ? envelope.innerTransaction : envelope;
  const outer = resultXdr.result;
  check(txId(envelope) === txHash && (record.feeBump === undefined || record.feeBump === bumped) &&
    meta.type === "v4" && meta.value.operations.length === 1, "Unverified transaction result or metadata.");
  if (bumped) {
    check(outer.type === "txFeeBumpInnerSuccess" && outer.value.transactionHash.toString() === txId(tx),
      "Unverified fee-bump result.");
  } else check(outer.type === "txSuccess", "Expected a successful transaction.");
  const outcome = outer.type === "txFeeBumpInnerSuccess" ? outer.value.result.result : outer;
  check(outcome.type === "txSuccess", "Expected successful guard execution.");
  const verifiedFee = networkFee(envelope, resultXdr.feeCharged, meta.value);
  const terms = decodeTerms(tx, cancel, rehearsal);
  if (rehearsal) {
    check(!cancel && !bumped && ledger === ice.ledger && txHash === ice.hash, "Unexpected On Ice record.");
    verifyRehearsal(tx, terms);
  } else if (cancel) checkCancellation(tx, terms);
  else checkSettlement(tx, terms);
  verifyEnvelope(tx, cancel ? terms.dealer : terms.borrower);
  check(ledger <= terms.expiryLedger, "Transaction executed after quote expiry.");
  const { events, changes } = meta.value.operations[0];
  const returnValue = meta.value.sorobanMeta?.returnValue;
  const digest = quoteHash(terms);
  const key = xdr.ScVal.scvBytes(xdr.decodeBytes(digest, "hex"));
  check(returnValue && returnValue.equals(key), "Wrong quote hash returned.");
  const success = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue });
  const result = outcome.value[0];
  check(result.type === "opInner" && result.value.type === "invokeHostFunction" &&
    result.value.value.type === "invokeHostFunctionSuccess" &&
    result.value.value.value.toString() === xdr.encodeBytes(hash(success.toXdr()), "hex"),
    "Contract events do not match the transaction result commitment.");
  const guard = events.filter(e => e.contractId && StrKey.encodeContract(e.contractId.toBytes()) === terms.guard);
  check(guard.length === 1, "Expected exactly one event from the pinned guard.");
  const { topics, data } = guard[0].body.value;
  const expected = cancel ? "Cancelled" : "Settled";
  const terminal = contractChange(changes, "ledgerEntryCreated", terms.guard, key);
  check(terminal.length === 1 && terminal[0] === expected && topics.length === 2 &&
    scValToNative(topics[0]) === "Quote" + expected && topics[1].equals(key), "Guard status or event mismatch.");
  const event = scValToNative(data);
  check(event.pool === terms.pool && event.borrower === terms.borrower && event.dealer === terms.dealer &&
    event.ledger === ledger, "Guard event participants or ledger mismatch.");
  return { tx, terms, events, changes, event, quoteHash: digest, ledger, txHash, fee: verifiedFee.stroops, networkFee: verifiedFee };
}

// The signed-out view needs only the finalized transaction. The coordinator
// can additionally check it against the original signed quote at confirmation.
export function decodeReceipt(record: RecordXdr, expectedQuote?: Quote, excludedDealers: string[] = []) {
  return decodeClose(record, false, expectedQuote, excludedDealers);
}

// Only the signed-out reader accepts the historical rehearsal. The wallet,
// coordinator, Sandbox and cancellation verifier retain their original pins.
export function decodeRecordedClose(record: RecordXdr) {
  return decodeClose(record, record.txHash === ice.hash);
}

function decodeClose(record: RecordXdr, rehearsal: boolean, expectedQuote?: Quote, excludedDealers: string[] = []) {
  const { tx, terms, events, changes, event, quoteHash, ledger, txHash, fee, networkFee } =
    guardRecord(record, false, rehearsal);
  // Only the separately verified historical transaction may use the On Ice pins.
  const { pool, debtIndex, collateralIndex } = rehearsal ?
    { pool: ice.pool, debtIndex: ice.debtIndex, collateralIndex: 0 } : marketFor(NETWORK, terms.guard);
  if (expectedQuote) checkCloseTx(tx, expectedQuote);
  const sandboxDealer = expectedQuote?.sandbox?.competition?.otherDealer;
  for (const other of sandboxDealer ? [sandboxDealer, ...excludedDealers] : excludedDealers) {
    const accountId = Keypair.fromPublicKey(other).xdrAccountId();
    check(other !== terms.dealer && other !== networkFee.payer &&
      !events.some(e => e.body.value.topics.some(t => t.equals(addr(other)))) &&
      !changes.some(c => {
        const row = c.type === "ledgerEntryRemoved" ? c.value : c.value.data;
        return (row.type === "account" || row.type === "trustline") && row.value.accountId.equals(accountId);
      }), "The other dealer participated in this settlement.");
  }
  const { burned, ...amounts } = decodeTransfers(events, terms, pool);
  const key = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Positions"), addr(terms.borrower)]);
  const start = contractChange(changes, "ledgerEntryState", pool, key);
  const end = contractChange(changes, "ledgerEntryUpdated", pool, key);
  const supply = contractChange(changes, "ledgerEntryUpdated", pool,
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("ResData"), addr(XLM)]));
  const collateral = collateralAfter(start.collateral[collateralIndex], supply.b_rate, BigInt(amounts.payout));
  check(collateral.sharesBurned === burned && BigInt(collateral.sharesLeft) === (end.collateral[collateralIndex] ?? 0n),
    "XLM reserve, withdrawn shares or remaining collateral mismatch.");
  const reserve = contractChange(changes, "ledgerEntryUpdated", pool,
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("ResData"), addr(USDC)]));
  const residual: bigint = end.liabilities[debtIndex] ?? 0n;
  check(start.liabilities[debtIndex] === BigInt(terms.debtShares) && residual === 0n &&
    payoff(start.liabilities[debtIndex], reserve.d_rate) === BigInt(amounts.debtSpent),
    "Recorded Blend index, debt or residual shares mismatch.");
  check(event.exact_debt_spent === BigInt(amounts.debtSpent) &&
    event.exact_collateral_payout === BigInt(amounts.payout), "Guard and asset events disagree.");
  return { terms, quoteHash, ledger, txHash, fee, networkFee, collateral, ...amounts, residualShares: String(residual),
    rate: String(reserve.d_rate), residualDebt: String(payoff(residual, reserve.d_rate)) };
}

async function transaction(txHash: string) {
  check(/^[0-9a-f]{64}$/.test(txHash), "Expected a 64-character Stellar transaction hash.");
  const record = await server.getTransaction(txHash);
  check(record.status === rpc.Api.GetTransactionStatus.SUCCESS && record.txHash === txHash,
    `Stellar Testnet reports ${record.status}. Only confirmed transactions in RPC history are available.`);
  return record;
}

// Status changes require a matching successful RPC record and wallet deltas.
export async function confirmed(q: Quote) {
  checkDirectMarket(q.terms);
  const { pendingHash, signedAt, before, simulationLedger, terms } = q;
  check(pendingHash && before && signedAt && simulationLedger, "No prepared transaction for this quote.");
  verifyAccrual(q, before);
  const pair = q.sandbox?.competition;
  const observe = () => readPosition(terms.borrower, terms.dealer, pair?.otherDealer);
  const [record, observed] = await Promise.all([transaction(pendingHash), observe()]);
  const result = decodeReceipt(record, q);
  check(result.ledger > simulationLedger && result.quoteHash === quoteHash(terms),
    "Confirmation ledger or hash mismatch.");
  const position = observed.observation.ledger >= result.ledger ? observed : await observe();
  const after = position.observation;
  if (pair) {
    const other = position.forDealer(pair.otherDealer).dealer;
    check(other.usdc === pair.otherBalances.usdc && other.xlm === pair.otherBalances.xlm,
      "Other dealer balances changed.");
  }
  const spent = BigInt(result.debtSpent);
  const feePaidBy = (account: string) => result.networkFee.payer === account ? BigInt(result.fee) : 0n;
  check(after.ledger >= result.ledger && after.debtShares === "0" && after.debt === "0" &&
    after.borrower.usdc === "0", "Residual debt or unexpected borrower USDC.");
  check(spent >= BigInt(before.debt) && spent > BigInt(signedAt.debt) &&
    BigInt(before.dealer.usdc) - BigInt(after.dealer.usdc) === spent &&
    BigInt(after.dealer.xlm) - BigInt(before.dealer.xlm) === BigInt(terms.payout) - feePaidBy(terms.dealer) &&
    BigInt(before.borrower.xlm) - BigInt(after.borrower.xlm) === feePaidBy(terms.borrower),
    "Post-settlement wallet changes do not reconcile with the confirmed transaction.");
  const { txHash, ledger, quoteHash: digest, debtSpent, payout, refund, fee } = result;
  const proof: Proof = { txHash, ledger, quoteHash: digest, debtSpent, payout, refund, fee,
    collateral: result.collateral, networkFee: result.networkFee, after };
  return { proof, record };
}

export function decodeCancellation(record: RecordXdr) {
  const { terms, ledger, quoteHash, txHash, fee } = guardRecord(record, true);
  return { terms, ledger, quoteHash, txHash, fee };
}

export async function confirmedCancel(q: Quote, txHash: string, before: Snapshot, simulationLedger: number): Promise<Cancellation> {
  checkDirectMarket(q.terms);
  const result = decodeCancellation(await transaction(txHash));
  check(result.ledger > simulationLedger && result.quoteHash === quoteHash(q.terms),
    "Cancellation ledger or quote hash mismatch.");
  const after = await snapshot(q.terms.borrower, q.terms.dealer);
  check(after.ledger >= result.ledger, "Stale post-cancellation observation.");
  unchanged(before, after, BigInt(result.fee));
  return { txHash, ledger: result.ledger, fee: result.fee, before, after };
}
