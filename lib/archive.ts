import { xdr } from "@stellar/stellar-sdk";
import { check } from "./terms.ts";

export type ArchiveRecord = {
  status: string; txHash: string; ledger: number;
  envelopeXdr: string; resultXdr: string; resultMetaXdr: string;
};

// Server-side only. Feed the original finalized XDR to the very same decoder
// used by the live route. No stored quote fields supply settlement amounts.
export function archivedRecord(r: ArchiveRecord) {
  check(r.status === "SUCCESS" && Number.isSafeInteger(r.ledger) && r.ledger > 0 &&
    /^[a-f0-9]{64}$/.test(r.txHash), "Archived operation was not finalized successfully.");
  return {
    txHash: r.txHash, ledger: r.ledger,
    envelopeXdr: xdr.TransactionEnvelope.fromXdr(r.envelopeXdr, "base64"),
    resultXdr: xdr.TransactionResult.fromXdr(r.resultXdr, "base64"),
    resultMetaXdr: xdr.TransactionMeta.fromXdr(r.resultMetaXdr, "base64"),
  };
}
