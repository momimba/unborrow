import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { scValToNative, type rpc } from "@stellar/stellar-sdk";
import { get, put } from "@vercel/blob";
import { archivedRecord, type ArchiveRecord } from "./archive.ts";
import { decodeReceipt } from "./proof.ts";
import { hosted } from "./store.ts";
import { recordPath } from "./storage-path.ts";
import { check, NETWORK } from "./terms.ts";

export type SavedReceipt = ArchiveRecord & { network: string };
const directory = ".local/receipts";
const filename = (hash: string) => {
  check(/^[0-9a-f]{64}$/.test(hash), "Invalid receipt hash.");
  return hash + ".json";
};

// Two RPC nodes can enumerate the same changes in different orders and
// record different invocation timings. Compare decoded copies only. Never
// rewrite the original XDR or reorder contract events, fee events or results.
export function sameFinalized(a: SavedReceipt, b: SavedReceipt) {
  if (a.network !== NETWORK || b.network !== NETWORK || a.txHash !== b.txHash || a.ledger !== b.ledger ||
    a.envelopeXdr !== b.envelopeXdr || a.resultXdr !== b.resultXdr) return false;
  const comparable = (saved: SavedReceipt) => {
    const record = archivedRecord(saved);
    decodeReceipt(record);
    const meta = record.resultMetaXdr;
    check(meta.type === "v4", "Unsupported receipt metadata.");
    meta.value.operations[0].changes.sort((left, right) => Buffer.compare(left.toXdr(), right.toXdr()));
    const diagnostics = meta.value.diagnosticEvents;
    const timing = diagnostics.findIndex(({ event }) => {
      const { topics, data } = event.body.value;
      return event.type.name === "diagnostic" && !event.contractId && topics.length === 2 &&
        topics.every(t => t.type === "scvSymbol") && scValToNative(topics[0]) === "core_metrics" &&
        scValToNative(topics[1]) === "invoke_time_nsecs" && data.type === "scvU64";
    });
    const successful = timing >= 0 && diagnostics.splice(timing, 1)[0].inSuccessfulContractCall;
    return { meta, timing, successful };
  };
  const first = comparable(a), second = comparable(b);
  return first.timing === second.timing && first.successful === second.successful && first.meta.equals(second.meta);
}

// Never read a quote or accept uploaded XDR on the signed-out receipt path.
export async function storedReceipt(hash: string, abortSignal?: AbortSignal): Promise<SavedReceipt | undefined> {
  const name = filename(hash);
  if (hosted()) {
    const blob = await get(recordPath("receipts", name), { access: "private", useCache: false, abortSignal });
    if (blob?.statusCode === 200) return new Response(blob.stream).json();
    return;
  }
  try {
    return JSON.parse(await readFile(directory + "/" + name, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

// Called only after the coordinator verifies the prepared, signed settlement
// against finalized Testnet XDR and the post-settlement position and balances.
export async function saveFinalized(record: rpc.Api.GetSuccessfulTransactionResponse) {
  const { status, txHash, ledger, envelopeXdr, resultXdr, resultMetaXdr } = record;
  const name = filename(txHash);
  const saved: SavedReceipt = {
    network: NETWORK, status, txHash, ledger, envelopeXdr: envelopeXdr.toXdr("base64"),
    resultXdr: resultXdr.toXdr("base64"), resultMetaXdr: resultMetaXdr.toXdr("base64"),
  };
  const contents = JSON.stringify(saved);
  try {
    if (hosted()) {
      await put(recordPath("receipts", name), contents, {
        access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json",
      });
    } else {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const tmp = directory + "/" + crypto.randomUUID();
      await writeFile(tmp, contents, { flag: "wx", mode: 0o600 });
      try { await link(tmp, directory + "/" + name); }
      finally { await unlink(tmp); }
    }
  } catch {
    // A competing confirmation can have archived the same verified close.
    const existing = await storedReceipt(txHash).catch(() => undefined);
    check(existing && sameFinalized(saved, existing), "The close was verified but its receipt could not be archived. Refresh the quote.");
  }
}
