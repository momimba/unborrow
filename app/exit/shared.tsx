"use client";

import { useEffect, useState } from "react";
import type { DealerRequest, Market, Position } from "../../lib/exit/types.ts";
import { Digits } from "../figures";
import { Identifier } from "../links";
import { ValueId } from "../value-id";
import { DottedTooltip } from "../primitives";
import { Copy } from "../copy";
import { localReview } from "../local-review";
import styles from "./exit.module.css";

export const now = () => Math.floor(Date.now() / 1000);

export function useElapsed(deadline?: number) {
  const [time, setTime] = useState(now);
  useEffect(() => {
    const sync = () => setTime(now());
    sync();
    if (!deadline) return;
    const timer = setTimeout(sync, Math.max(0, deadline * 1000 - Date.now()) + 50);
    document.addEventListener("visibilitychange", sync);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", sync); };
  }, [deadline]);
  return !!deadline && time >= deadline;
}

export function When({ seconds, date }: { seconds: number; date?: boolean }) {
  const iso = new Date(seconds * 1000).toISOString();
  return <time dateTime={iso} title={iso}>
    {date && iso.slice(0, 10) + " "}{iso.slice(11, 19)} UTC
  </time>;
}

// Capitalization is presentation-only. Keep signed market names unchanged.
export function marketLabel(name: string) {
  return name.replace(/^Blend v/, "Blend V");
}

export function ProtocolBadge({ name }: { name: string }) {
  return <span className={styles.protocol}>{name.replace(/\s+v\d+(?:\.\d+)*$/i, "")}</span>;
}

export function RemainingLabel() {
  return <DottedTooltip tip="Estimated collateral remaining in the lending pool after this payout. It isn’t withdrawn to the borrower’s wallet.">
    Est. remaining collateral
  </DottedTooltip>;
}

export function ContractAddress({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  return <div>
    <dt>{label}</dt>
    <dd><code><Identifier value={value} /></code>
      {copy && <Copy label={"Copy " + label} value={value} variant="icon" />}
    </dd>
  </div>;
}

export function MarketDetails({ p, copy, compact }: { p: Market; copy?: boolean; compact?: boolean }) {
  const contracts = [
    ["Pool", p.pool], ["Guard", p.guard], ["XLM contract", p.collateralAsset],
    ["USDC contract", p.debtAsset], ["USDC issuer", p.debtIssuer],
  ];
  return <>{contracts.map(([label, value]) => compact ?
    <div key={label}><dt>{label}</dt><dd><ValueId label={label} value={value} /></dd></div> :
    <ContractAddress key={label} label={label} value={value} copy={copy} />)}</>;
}

export function DebtShares({ value }: { value: string }) {
  return <div><dt>Debt shares (raw)</dt><dd><Digits value={value} /></dd></div>;
}

export function ShareDetails({ p }: { p: DealerRequest | Position }) {
  return <>
    <div><dt>Collateral shares (raw)</dt><dd><Digits value={p.collateralShares} /></dd></div>
    <div><dt>Debt index</dt><dd><Digits value={p.dRate} /></dd></div>
    <div><dt>Supply index</dt><dd><Digits value={p.bRate} /></dd></div>
  </>;
}

export function requestStatus(request: DealerRequest, elapsed: boolean) {
  if (elapsed && (request.status === "open" || request.status === "reviewing")) return "Expired";
  return request.status[0].toUpperCase() + request.status.slice(1);
}

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function fetchJson<T>(path: string, body?: object, borrower?: string, signal?: AbortSignal): Promise<T> {
  const response = process.env.NODE_ENV === "development" && localReview ?
    (await localReview).request(path, body, borrower) : await fetch(path, {
    // Platform access cookies must still work on protected origins. The
    // borrower credential is path-scoped to /api/requests by the server.
    method: body ? "POST" : "GET", cache: "no-store", redirect: "error", credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : borrower ? { "x-unborrow-borrower": borrower } : {},
    body: body && JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35_000)]) : AbortSignal.timeout(35_000),
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(response.status, result.error || "Couldn’t load this request.");
  return result;
}
