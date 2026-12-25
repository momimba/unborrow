"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Wallet } from "../lib/wallet.ts";
import { WalletError } from "../lib/wallet-error.ts";
import { newTab } from "./links";
import { Dialog } from "./primitives";
import styles from "./wallet-picker.module.css";

const install = "https://chromewebstore.google.com/detail/freighter/bcacfldlkkdogcmkkibnjlakofdplcbk";

export function WalletPicker({ trigger, wallet, issue, onClose }: {
  trigger: HTMLElement; wallet?: Wallet; issue?: WalletError; onClose: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(issue);

  useEffect(() => {
    if (!wallet || pending || error) return;
    let active = true;
    void wallet.available().then(found => {
      if (active && !found) setError(new WalletError("missing"));
    });
    return () => { active = false; };
  }, [wallet, pending, error]);

  useLayoutEffect(() => () => request.current?.abort(), []);

  async function connect() {
    if (!wallet || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setPending(true);
    try {
      await wallet.connect(controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (e) {
      if (controller.signal.aborted) return;
      request.current = null;
      setPending(false);
      setError(e instanceof WalletError ? e : new WalletError("unavailable"));
    }
  }

  const problem = wallet ? error : issue;
  return <Dialog title="Connect Wallet" className={styles.picker + " " + styles.connection} trigger={trigger} onClose={onClose}>
    <button type="button" className={styles.wallet} aria-disabled={!wallet || pending}
      aria-busy={pending} onClick={connect}>
      <img width="24" height="24" alt="" src="/varial-mark.svg" />
      <span>Varial<small>Formerly Freighter</small></span>
    </button>
    <div role="status" className={styles.message}>
      {pending ? "Approve connection in your wallet" : problem?.message.replace(/\.$/, "")}
      {problem?.reason === "missing" && <a href={install} {...newTab}>
        Install Varial for desktop
      </a>}
    </div>
    <Link href="/sandbox" prefetch={false} className={styles.sandbox}
      onNavigate={() => { if (location.pathname === "/sandbox") onClose(); }}>Try Sandbox</Link>
  </Dialog>;
}
