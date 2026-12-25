import { rpc, Transaction } from "@stellar/stellar-sdk";
import { server } from "./chain.ts";
import { txId } from "./proof.ts";
import { check } from "./terms.ts";
import { delay } from "./retry.ts";

type Report = (s: string) => void;

export async function submit(tx: Transaction, report: Report) {
  const hash = txId(tx);
  report(`Submitting ${hash} to Stellar Testnet.`);
  // A dropped response can follow acceptance. Keep the original hash and
  // reconcile it immediately. Never issue a second send from this function.
  const response = await server.sendTransaction(tx).catch(() => undefined);
  const result = response?.hash === hash ? response : undefined;
  if (result) {
    check(result.status !== "ERROR",
      `Testnet rejected ${hash}: ${result.status} ${result.errorResult?.result.type ?? ""}`);
  }
  report(result?.status === "PENDING" ? `Waiting for Testnet confirmation of ${hash}.` :
    `Checking original transaction ${hash} before any retry.`);
  return waitForTransaction(hash, result?.status === "PENDING");
}

export async function waitForTransaction(hash: string, pending = false, interval = 2000) {
  for (let poll = 0; poll < Math.ceil(64_000 / interval); poll++) {
    if (poll || pending) await delay(interval);
    const receipt = await server.getTransaction(hash).catch(() => {
      throw new Error(`Confirmation unavailable for ${hash}. Check the transaction before retrying.`);
    });
    check(receipt.txHash === hash, "Testnet confirmation hash mismatch.");
    if (receipt.status === rpc.Api.GetTransactionStatus.SUCCESS) return receipt;
    if (receipt.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Testnet transaction ${hash} failed at ledger ${receipt.ledger}: ${receipt.resultXdr.result.type}.`);
    }
  }
  throw new Error(`Confirmation pending for ${hash}. Check the transaction before retrying.`);
}
