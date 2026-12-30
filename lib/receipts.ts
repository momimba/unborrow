import { rpc } from "@stellar/stellar-sdk";
import onboarding from "../public/settlement-6524849.json" with { type: "json" };
import rfq6483877 from "../records/receipts/blend-v21-rfq-6483877.json" with { type: "json" };
import rfq6483917 from "../records/receipts/blend-v21-rfq-6483917.json" with { type: "json" };
import rfq6483966 from "../records/receipts/blend-v21-rfq-6483966.json" with { type: "json" };
import rfq6484077 from "../records/receipts/blend-v21-rfq-6484077.json" with { type: "json" };
import rfq6484103 from "../records/receipts/blend-v21-rfq-6484103.json" with { type: "json" };
import rfq6484129 from "../records/receipts/blend-v21-rfq-6484129.json" with { type: "json" };
import rfq6484151 from "../records/receipts/blend-v21-rfq-6484151.json" with { type: "json" };
import rfq6484177 from "../records/receipts/blend-v21-rfq-6484177.json" with { type: "json" };
import rfq6484200 from "../records/receipts/blend-v21-rfq-6484200.json" with { type: "json" };
import rfq6484225 from "../records/receipts/blend-v21-rfq-6484225.json" with { type: "json" };
import rfq6484249 from "../records/receipts/blend-v21-rfq-6484249.json" with { type: "json" };
import rfq6484272 from "../records/receipts/blend-v21-rfq-6484272.json" with { type: "json" };
import rfq6484294 from "../records/receipts/blend-v21-rfq-6484294.json" with { type: "json" };
import rfq6484316 from "../records/receipts/blend-v21-rfq-6484316.json" with { type: "json" };
import rfq6484338 from "../records/receipts/blend-v21-rfq-6484338.json" with { type: "json" };
import blendV21 from "../records/receipts/blend-v21-6425671.json" with { type: "json" };
import onIce from "../records/receipts/on-ice.json" with { type: "json" };
import legacyV2 from "../records/receipts/run1-tight.json" with { type: "json" };
import { archivedRecord } from "./archive.ts";
import { admit } from "./admission.ts";
import { AdmissionError } from "./http.ts";
import { decodeRecordedClose } from "./proof.ts";
import { storedReceipt, type SavedReceipt } from "./receipt-store.ts";
import { check, NETWORK, RPC_URL } from "./terms.ts";

// The release proofs survive both an RPC history reset and loss of quote storage.
export const competitiveV21: readonly SavedReceipt[] = [
  rfq6483877, rfq6483917, rfq6483966, rfq6484077, rfq6484103,
  rfq6484129, rfq6484151, rfq6484177, rfq6484200, rfq6484225,
  rfq6484249, rfq6484272, rfq6484294, rfq6484316, rfq6484338,
];
export const exampleReceipt = rfq6484077;
export const filmedReceiptHash = "69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae";
export const bundledReceipts: readonly SavedReceipt[] = [
  ...competitiveV21, blendV21, onIce, legacyV2,
];
// The 30 December run has its own evidence file and keeps the original registry intact.
export const onboardingReceipt: SavedReceipt = { network: onboarding.network, ...onboarding.transactions.settle };

type Source = "live_rpc" | "live_horizon_fallback" | "saved_archive";
function present(result: ReturnType<typeof decodeRecordedClose>, verificationSource: Source) {
  return {
    ...result, verificationSource,
    stellarExpertTxUrl: "https://stellar.expert/explorer/testnet/tx/" + result.txHash,
    horizonTxUrl: "https://horizon-testnet.stellar.org/transactions/" + result.txHash,
    stellarExpertContractUrl: "https://stellar.expert/explorer/testnet/contract/" + result.terms.guard,
  };
}

export function verifySaved(hash: string, saved: SavedReceipt) {
  check(saved.network === NETWORK && saved.txHash === hash, "Wrong Testnet archive record.");
  return present(decodeRecordedClose(archivedRecord(saved)), "saved_archive");
}

// No coordinator transport retries on the signed-out lookup path.
const reader = new rpc.Server(RPC_URL, { timeout: 3500 });
type Lookup = (hash: string) => Promise<rpc.Api.GetTransactionResponse>;
const unavailable = "No verified receipt is available for this transaction hash.";
const pending = new Map<string, Promise<Receipt>>();
const misses = new Map<string, number>();

async function resolve(hash: string, lookup?: Lookup, saved?: SavedReceipt) {
  if (lookup) {
    const live = await lookup(hash).catch(() => undefined);
    // Never mask a finalized failure, mismatched hash or invalid live proof.
    if (live) {
      check(live.txHash === hash && live.status !== "FAILED", "Testnet transaction failed or did not match.");
      if (live.status === "SUCCESS") return present(decodeRecordedClose(live), "live_rpc");
    }
  }
  const record = saved ?? await storedReceipt(hash, AbortSignal.timeout(4000));
  return record && verifySaved(hash, record);
}

export type Receipt = ReturnType<typeof present>;

// Both the dynamic page and JSON endpoint enter here after route decoding.
// Explicit verification against a supplied record still rejects failed or
// mismatched live results. Public release proofs always use the pinned XDR.
export async function receipt(hash: string, archiveOnly = false, lookup?: Lookup,
  headers: Pick<Headers, "get"> = new Headers()): Promise<Receipt> {
  check(/^[0-9a-f]{64}$/.test(hash), "Expected a 64-character Stellar transaction hash.");
  const bundled = hash === onboardingReceipt.txHash ? onboardingReceipt : bundledReceipts.find(r => r.txHash === hash);
  if (bundled) return (await resolve(hash, archiveOnly ? undefined : lookup, bundled))!;
  const key = (archiveOnly ? "archive/" : "live/") + hash;
  const now = Date.now();
  for (const [k, until] of misses) if (until <= now) misses.delete(k);
  check(!misses.has(key), unavailable);
  const existing = pending.get(key);
  if (existing) return existing;
  if (pending.size >= 8) throw new AdmissionError(429);
  const work = (async () => {
    await admit("receipts", headers, hash);
    const result = await resolve(hash, archiveOnly ? undefined : lookup ?? (h => reader.getTransaction(h)));
    if (!result) {
      if (misses.size < 64) misses.set(key, Date.now() + 4000);
      throw new Error(unavailable);
    }
    return result;
  })();
  pending.set(key, work);
  try { return await work; }
  finally { pending.delete(key); }
}
