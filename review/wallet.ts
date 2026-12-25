import type { Wallet } from "../lib/wallet.ts";
import { archive, direct } from "./archives.json";
import { draft, fillExample } from "./direct";
import { borrower, dealers } from "./market";
import { dealer } from "./scenes";

export const secondDealer = (scene: string) => ["06c", "06d", "decline", "decline-recorded"].includes(scene);

function account(scene: string) {
  if (["10a", "10b", "10c"].includes(scene)) return direct.terms.dealer;
  if (["10d", "10e"].includes(scene)) return direct.terms.borrower;
  if (Object.hasOwn(dealer, scene)) return dealers[secondDealer(scene) ? 1 : 0];
  return /^09[abc]$/.test(scene) ? archive.terms.borrower : borrower;
}

function blocked(): never { throw new Error("Unavailable in local review."); }

// No extension, private keys or signing methods. Empty strings represent the
// unsigned demo actions accepted only by the in-memory request adapter.
export function demoWallet(scene: string): Wallet {
  let who = "", grant = 0;
  let finish: (() => void) | undefined;
  const listeners = new Set<() => void>();
  function change(address: string) {
    ++grant;
    who = address;
    finish?.();
    listeners.forEach(fn => fn());
  }
  return {
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    address: () => who, available: async () => true,
    connect: async signal => {
      signal.throwIfAborted();
      change(account(scene));
      if (scene === "10a") requestAnimationFrame(fillExample);
    },
    disconnect: async () => change(""),
    watch: () => () => {},
    dispose: async () => { listeners.clear(); change(""); },
    signer() {
      const current = grant;
      return {
        isCurrent: () => grant === current, signEnvelope: blocked,
        async authorizeDealer(sample) {
          if (current !== grant) return blocked();
          if (who === draft.terms.dealer && sample.id === draft.id && sample.unsignedEntry === draft.unsignedEntry)
            return direct.signedEntry;
          if (!dealers.includes(who) || !Object.hasOwn(dealer, scene)) return blocked();
          return "";
        },
        authenticateAction: async () => ({ signer: who, signature: "" }),
        async authenticateRequest() {
          await new Promise<void>(resolve => {
            finish = () => {
              window.removeEventListener("review-continue", finish!);
              finish = undefined;
              window.dispatchEvent(new CustomEvent("review-pending", { detail: false }));
              resolve();
            };
            window.addEventListener("review-continue", finish);
            window.dispatchEvent(new CustomEvent("review-pending", { detail: true }));
          });
          return { signer: who, signature: "" };
        },
      };
    },
  };
}
