"use client";

import { useState } from "react";
import { check } from "../../lib/terms.ts";
import type { Ticket } from "../../lib/exit/message.ts";
import { ConnectWallet, useConnection, useWallet, WalletNotice } from "../wallet-ui";
import { fetchJson } from "../exit/shared";
import DeskCard from "../desk-raster";
import styles from "../exit/exit.module.css";

export function Verify() {
  const { who, revision } = useConnection();
  return <Compatibility key={revision + who} />;
}

function Compatibility() {
  const wallet = useWallet();
  const { who, report, busy } = wallet;
  const [done, finish] = useState(false);
  async function verify() {
    const signer = wallet.signing();
    const endpoint = "/api/wallet-check";
    const { ticket } = await fetchJson<{ ticket: Ticket }>(endpoint, { action: "challenge", signer: who });
    report("Review the local message in your wallet");
    const proof = await signer.authenticateAction(ticket, "wallet", "", who);
    if (!signer.isCurrent()) return;
    const result = await fetchJson<{ verified: boolean; signer: string }>(endpoint, { action: "verify", ticket, ...proof });
    check(result.verified && result.signer === who, "Couldn’t verify this message.");
    report("");
    finish(true);
  }
  return <article className={styles.dealer}>
    <div className="spread"><h1>Wallet check</h1></div>
    <DeskCard className={"sheet " + styles.panel}>
      <div className={styles.stack}>
        <h2>Message signing</h2>
        <p>Use your own Stellar Testnet wallet. Approve only “Check wallet compatibility” for this local origin.
          No login, request, transaction or funds are involved.</p>
        {who && <code>{who}</code>}
        {!who ? <ConnectWallet busy={busy} /> : done ?
          <p role="status">SEP-53 signature verified in this browser and by the local server. No exit request was created.</p> :
          <button className="button primary wide" disabled={busy} onClick={() => wallet.run(verify)}>Sign check message</button>}
        <WalletNotice {...wallet} />
      </div>
    </DeskCard>
  </article>;
}
