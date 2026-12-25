import { useState } from "react";
import { ConnectWallet, useConnection } from "../app/wallet-ui";
import { Review } from "../app/quote/[id]/review";
import type { Quote } from "../lib/terms.ts";
import { direct } from "./archives.json";
import { route } from "./scenes";

const { terms, createdLedger, unsignedEntry, signedEntry, signedAt, before, maxFee, proof } = direct;
export const draft = { id: "preview-direct", state: "OPEN", terms, createdLedger, unsignedEntry } satisfies Quote;
const signed = { ...draft, state: "DEALER_SIGNED", signedAt, signedEntry } satisfies Quote;
const checked = { ...signed, before, simulationLedger: before.ledger };
const closed: Quote = { ...checked, state: "SETTLED",
  proof: { ...proof, networkFee: { ...proof.networkFee, label: "Network fee" } } };

export function fillExample() {
  const field = document.querySelector<HTMLTextAreaElement>("textarea#other");
  if (field?.labels?.[0]?.textContent?.startsWith("Borrower")) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, terms.borrower);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

// Replay this exact public quote only. Never return the historic transaction envelope.
export async function replayQuote<T>(path: string, data?: { dealer?: string; borrower?: string; action?: string; signedEntry?: string }): Promise<T> {
  if (path === "/api/quotes" && data?.dealer === terms.dealer && data.borrower === terms.borrower)
    return { quote: { ...draft, atDraft: signedAt } } as T;
  if (path === "/api/quotes/" + draft.id && data?.action === "sign" && data.signedEntry === signedEntry)
    return { quote: signed } as T;
  throw new Error("Open Local demo and use the sample borrower.");
}

export function Direct({ settled }: { settled: boolean }) {
  const { who, disconnect } = useConnection();
  const [compared, setCompared] = useState(false);
  if (settled) return <Review quote={closed} />;
  const connected = who === terms.borrower;
  const ready = connected && compared;
  return <Review quote={ready ? checked : signed} ledger={before.ledger} maxFee={ready ? maxFee : undefined}
    reload={connected ?
      <button type="button" className="text-button" onClick={() => { disconnect(); setCompared(false); }}>Disconnect</button> :
      <button type="button" className="text-button" onClick={() => setCompared(false)}>Refresh quote</button>}
    note={ready && <p className="demo-check" role="status">Saved simulation. Signing and submission are disabled.</p>}>
    {!connected ? <ConnectWallet busy={false} /> : ready ?
      <a href={route("10f")} className="button primary wide">View archived settlement</a> :
      <button className="button primary wide" type="button" onClick={() => setCompared(true)}>Check debt and simulate</button>}
  </Review>;
}
