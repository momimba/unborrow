"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { requestId, type Ticket } from "../../lib/exit/message.ts";
import type { OwnerRequest } from "../../lib/exit/types.ts";
import { check, GUARD } from "../../lib/terms.ts";
import { WalletNotice, useWallet } from "../wallet-ui";
import { Dialog } from "../primitives";
import { DeskIcon } from "../desk-workspace";
import modal from "../wallet-picker.module.css";
import { fetchJson, RequestError } from "./shared";
import styles from "./exit.module.css";

export async function recover(wallet: ReturnType<typeof useWallet>, id: string) {
  const { who, report } = wallet;
  const signer = wallet.signing();
  const endpoint = "/api/requests";
  const { ticket } = await fetchJson<{ ticket: Ticket }>(endpoint, { action: "recoveryChallenge", id, signer: who });
  report("Sign the recovery message in your wallet");
  const proof = await signer.authenticateAction(ticket, "recover", id, who);
  if (!signer.isCurrent()) return;
  report("Restoring access");
  try {
    await fetchJson(endpoint, { action: "recover", id, ticket, ...proof });
  } catch (e) {
    // The browser may already have the rotated cookie. Read it once, never replay a proof.
    if (e instanceof RequestError && e.status < 500) throw e;
  }
  const { request } = await fetchJson<{ request: OwnerRequest | null }>(endpoint, undefined, who)
    .catch(() => ({ request: null }));
  check(request?.id === id && request.borrower === who && request.guard === (ticket.guard ?? GUARD), "Couldn’t restore access. Sign a fresh recovery message.");
  report("");
  return signer.isCurrent() ? request : undefined;
}

// Both entry points accept only an ID or a dealer link issued on this origin.
function idFrom(text: string) {
  const prefix = location.origin + "/request/";
  const id = text.startsWith(prefix) ? text.slice(prefix.length) : text;
  return requestId.test(id) ? id : undefined;
}

export function DealerEntry({ text, change }: { text: string; change: (text: string) => void }) {
  const router = useRouter();
  const id = text && idFrom(text);
  return <form className={styles.lookup} aria-label="Dealer invitation" onSubmit={event => {
    event.preventDefault();
    if (id) router.push("/request/" + id);
  }}>
    <h3>Open a request</h3>
    <label htmlFor="dealer-link">Dealer link or request ID</label>
    <textarea id="dealer-link" rows={2} autoComplete="off" spellCheck={false} autoCapitalize="none"
      placeholder="Paste an invitation" aria-invalid={!!text && !id} value={text}
      onChange={event => change(event.target.value.trim())} />
    {text && !id && <p role="alert" className={styles.error}>Enter a request ID or a dealer link for this site</p>}
    <button className="button primary wide" disabled={!id}>View dealer request</button>
  </form>;
}

export function RecoverFromLink({ restored, disabled }: {
  restored: (r: OwnerRequest) => void; disabled: boolean;
}) {
  const wallet = useWallet();
  const [text, setText] = useState("");
  const [trigger, setTrigger] = useState<HTMLButtonElement>();
  return <>
    <button type="button" className={styles.utility} aria-haspopup="dialog" disabled={disabled}
      onClick={event => { wallet.clear(); setTrigger(event.currentTarget); }}>
      <DeskIcon name="history" />Recover a request
    </button>
    {trigger && <Dialog title="Recover a request" trigger={trigger} className={modal.picker + " " + styles.recovery}
      onClose={() => {
        if (wallet.busy) return;
        setTrigger(undefined);
        setText("");
        wallet.clear();
      }}>
    <form className={styles.lookup} onSubmit={event => {
      event.preventDefault();
      void wallet.run(async () => {
        const id = idFrom(text);
        check(id, "Enter the original request ID or a dealer link for this site.");
        const owner = await recover(wallet, id);
        if (owner) restored(owner);
      });
    }}>
      <label htmlFor="recover-link">Request ID or dealer link</label>
      <textarea id="recover-link" rows={2} autoComplete="off" spellCheck={false} autoCapitalize="none"
        disabled={wallet.busy} value={text} onChange={event => { wallet.clear(); setText(event.target.value.trim()); }} />
      <button className="button primary wide" disabled={!text || wallet.busy}>Sign recovery message</button>
      <WalletNotice {...wallet} />
    </form>
    </Dialog>}
  </>;
}
