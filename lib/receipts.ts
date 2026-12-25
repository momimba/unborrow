import type { rpc } from "@stellar/stellar-sdk";
import gate1 from "../records/receipts/stage3-wallet.json" with { type: "json" };
import playwright from "../records/receipts/stage3-playwright.json" with { type: "json" };
import wallet from "../records/receipts/gate2-wallet.json" with { type: "json" };
import sandbox from "../records/receipts/gate2-sandbox.json" with { type: "json" };
import tight from "../records/receipts/run1-tight.json" with { type: "json" };
import onIce from "../records/receipts/on-ice.json" with { type: "json" };
import rfq from "../records/receipts/rfq.json" with { type: "json" };
import warmB from "../records/receipts/warm-b.json" with { type: "json" };
import warmA from "../records/receipts/warm-a.json" with { type: "json" };
import warmFinal from "../records/receipts/warm-final.json" with { type: "json" };
import coldA from "../records/receipts/cold-a.json" with { type: "json" };
import coldB from "../records/receipts/cold-b.json" with { type: "json" };
import coldB2 from "../records/receipts/cold-b2.json" with { type: "json" };
import coldFinal from "../records/receipts/cold-final.json" with { type: "json" };
import fullOrbit from "../records/receipts/full-orbit.json" with { type: "json" };
import fullOrbit6420845 from "../records/receipts/full-orbit-6420845.json" with { type: "json" };
import blendV21 from "../records/receipts/blend-v21-6425671.json" with { type: "json" };
import { archivedRecord } from "./archive.ts";
import { decodeRecordedClose } from "./proof.ts";
import { storedReceipt, type SavedReceipt } from "./receipt-store.ts";
import { TestnetRpc } from "./retry.ts";
import { check, NETWORK, RPC_URL } from "./terms.ts";

// The release proofs survive both an RPC history reset and loss of quote storage.
export const bundledReceipts: readonly SavedReceipt[] = [
  gate1, playwright, wallet, sandbox, onIce, rfq,
  warmB, warmA, warmFinal, coldA, coldB, coldB2, coldFinal, tight, fullOrbit, fullOrbit6420845, blendV21,
];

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

const reader = new TestnetRpc(RPC_URL, { timeout: 3500 });
type Lookup = (hash: string) => Promise<rpc.Api.GetTransactionResponse>;

export async function receipt(hash: string, archiveOnly = false, lookup: Lookup = h => reader.getTransaction(h)) {
  check(/^[0-9a-f]{64}$/.test(hash), "Expected a 64-character Stellar transaction hash.");
  if (!archiveOnly) {
    const live = await lookup(hash).catch(() => undefined);
    // Never mask a finalized failure, mismatched hash or invalid live proof.
    if (live) {
      check(live.txHash === hash && live.status !== "FAILED", "Testnet transaction failed or did not match.");
      if (live.status === "SUCCESS") return present(decodeRecordedClose(live), "live_rpc");
    }
  }
  const saved = bundledReceipts.find(r => r.txHash === hash) ?? await storedReceipt(hash).catch(() => undefined);
  check(saved, "No verified receipt is available for this transaction hash.");
  return verifySaved(hash, saved);
}

export type Receipt = Awaited<ReturnType<typeof receipt>>;
