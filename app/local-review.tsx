"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import type { Wallet } from "../lib/wallet.ts";

// The development entry point installs an in-memory adapter *before* hydration
// on explicit local fixture URLs only. A loading or failed adapter must never
// fall back to a real wallet or coordinator.
export type LocalReview = {
  createWallet(): Wallet;
  request(path: string, data?: object, borrower?: string): Response;
  call: typeof import("../lib/client.ts").call;
  Panel: ComponentType;
  closePreview?: ReactNode;
  Direct: ComponentType<{ settled: boolean }>;
};

export let localReview: Promise<LocalReview> | undefined;

export function registerLocalReview(session: Promise<LocalReview>) {
  if (process.env.NODE_ENV === "development") localReview = session;
}

export function ReviewSurface({ direct }: { direct?: "ready" | "settled" }) {
  const [session, setSession] = useState<LocalReview>();
  useEffect(() => { void localReview?.then(setSession); }, []);
  if (!session) return null;
  return direct ? <session.Direct settled={direct === "settled"} /> : <session.Panel />;
}
