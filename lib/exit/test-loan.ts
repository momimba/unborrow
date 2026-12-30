import { Account, Address, nativeToScVal, Operation, Transaction, xdr } from "@stellar/stellar-sdk";
import { openLoanArgs } from "../auth.ts";
import { accountKeys, builder } from "../chain.ts";
import { addr, invocation } from "../codec.ts";
import { txId } from "../proof.ts";
import { feeBid } from "../sandbox-fee.ts";
import { account, check, NETWORK, UNIT, XLM } from "../terms.ts";
import { discoveryKeys } from "./discovery.ts";
import { publicRfqMarket as market, v21 } from "./market.ts";
import { additionalKeys } from "./resources.ts";

// RFQ 04, 28 December. The loan proceeds go to a separate account so the
// borrower retains a zero USDC balance. No dealer is chosen by this payment.
export const LOAN_COLLATERAL = 285n * UNIT;
export const LOAN_MAX_FEE = UNIT / 20n;
export const LOAN_WINDOW = 220;
export type LoanPreview = { envelope: string; hash: string; ledger: number; enabled: boolean };

export function checkRecipient(borrower: string, recipient: string) {
  check(account(borrower) !== account(recipient) && recipient !== market.debtIssuer,
    "Use a separate Testnet account you control as the USDC recipient.");
}

export function loanCall(borrower: string, recipient: string, sequence: string, end: number) {
  checkRecipient(borrower, recipient);
  check(market === v21, "Only Blend V2.1 test loans are supported.");
  const args = openLoanArgs(borrower, recipient, LOAN_COLLATERAL);
  const transfer = invocation(XLM, "transfer", [addr(borrower), addr(market.pool),
    nativeToScVal(LOAN_COLLATERAL, { type: "i128" })]);
  const auth = [new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(market.pool, "submit", args, [transfer]),
  })];
  return builder(new Account(borrower, sequence)).setTimebounds(0, end)
    .addOperation(Operation.invokeContractFunction({ contract: market.pool, function: "submit", args, auth }));
}

export function loanFootprint(borrower: string, recipient: string) {
  const k = discoveryKeys(borrower, market);
  const { wasm, emissions } = additionalKeys(borrower, market);
  const oracle = [nativeToScVal(0n, { type: "u128" }), nativeToScVal(1n, { type: "u128" }),
    xdr.ScVal.scvSymbol("timestamp")].map(key => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(market.oracle).toScAddress(), durability: xdr.ContractDataDurability.temporary, key,
  })));
  const reads = [k.pool, k.oracle, k.xlm, k.usdc, k.list, k.reserves[1], k.reserves[3], wasm[1], wasm[2], ...oracle];
  const writes = [k.wallet, accountKeys(recipient)[1], k.position, k.xlmBalance, k.usdcBalance, k.reserves[0], k.reserves[2]];
  return { reads, writes, emissions, auction: k.auction };
}

// Rebuild the complete body independently on each side of the wallet boundary.
// The RPC determines resources, never the invocations, signer or destination.
export function checkLoan(tx: Transaction, borrower: string, recipient: string, now: number, finalized = false) {
  const wire = tx.toEnvelope();
  check(wire.type === "envelopeTypeTx" && wire.value.tx.ext.type === "sorobanData" &&
    tx.networkPassphrase === NETWORK && tx.source === borrower, "Unexpected test loan source.");
  const data = wire.value.tx.ext.value;
  const end = Number(tx.timeBounds?.maxTime);
  check(Number.isSafeInteger(end) && end >= now + (finalized ? 0 : 9) && end <= now + LOAN_WINDOW + 5 &&
    feeBid(tx) <= LOAN_MAX_FEE && BigInt(tx.fee) === data.resourceFee + BigInt(market.inclusionBid) &&
    !data.ext.value?.archivedSorobanEntries.length, "Review the test loan fee and expiry again.");
  const expected = loanCall(borrower, recipient, String(BigInt(tx.sequence) - 1n), end).setSorobanData(data).build();
  check(expected.toEnvelope().value.tx.equals(wire.value.tx), "Test loan terms or authorization changed.");
  const { reads, writes, emissions, auction } = loanFootprint(borrower, recipient);
  const { readOnly, readWrite } = data.resources.footprint;
  const has = (keys: xdr.LedgerKey[], k: xdr.LedgerKey) => keys.some(key => key.equals(k));
  check(new Set([...readOnly, ...readWrite].map(k => k.toXdr("base64"))).size === readOnly.length + readWrite.length &&
    reads.every(k => has(readOnly, k)) && writes.every(k => has(readWrite, k)) &&
    readOnly.every(k => has(reads, k) || has(emissions, k) || k.equals(auction)) &&
    readWrite.every(k => has(writes, k) || has(emissions, k)), "Unexpected Blend V2.1 loan footprint.");
  return data;
}

export function reviewLoan(preview: LoanPreview, borrower: string, recipient: string, now: number) {
  const tx = new Transaction(preview.envelope, NETWORK);
  check(!tx.signatures.length && txId(tx) === preview.hash, "Wrong test loan transaction.");
  checkLoan(tx, borrower, recipient, now);
  return tx;
}
