import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { check, checkTerms, type Quote, type Snapshot } from "./terms.ts";
import { checkPreviewStore, recordPath } from "./storage-path.ts";

export type Attempt = {
  hash: string;
  cancel: boolean;
  details: { before: Snapshot; simulationLedger: number; freshDealer?: string };
};

// An attempt and the matching quote revision must commit together. This keeps
// every browser's prepared hash recoverable even after a later simulation.
type Record = { q: Quote; attempts: Attempt[] };
export type Loaded = Record & { save(next: Quote, attempt?: Attempt): Promise<Quote> };
export const conflict = "Quote changed in another tab. Refresh and retry.";

export function hosted() {
  checkPreviewStore();
  if (!process.env.VERCEL && !process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_STORE_ID) return false;
  check(process.env.BLOB_READ_WRITE_TOKEN || (process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN),
    "Quote storage is not configured.");
  return true;
}

const name = (id: string) => recordPath("quotes", id + ".json");

async function write(record: Record, etag?: string) {
  try {
    await put(name(record.q.id), JSON.stringify(record), {
      access: "private", addRandomSuffix: false, contentType: "application/json",
      ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
    });
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) throw new Error(conflict);
    throw new Error("Could not save this quote. Refresh before retrying.");
  }
}

async function fromBlob(id: string): Promise<Loaded> {
  // Brotli responses carry weak ETags on larger quotes. Ask for the original
  // representation so ifMatch uses a strong validator for exactly this read.
  const blob = await get(name(id), {
    access: "private", useCache: false, headers: { "Accept-Encoding": "identity" },
  }).catch(() => {
    throw new Error("Quote storage is unavailable. Try again shortly.");
  });
  check(blob?.statusCode === 200, "Quote not found.");
  check(blob.blob.etag && !/^W\//i.test(blob.blob.etag) && blob.blob.etag === blob.headers.get("etag") &&
    blob.blob.pathname === name(id), "Could not verify the stored quote version.");
  const { q, attempts }: Record = await new Response(blob.stream).json();
  return {
    q, attempts,
    async save(next, attempt) {
      const updated = attempt && !attempts.some(a => a.hash === attempt.hash)
        ? [attempt, ...attempts] : attempts;
      await write({ q: next, attempts: updated }, blob.blob.etag);
      return next;
    },
  };
}

export async function insert(q: Quote) {
  if (hosted()) await write({ q, attempts: [] });
  else (await import("./local-store.ts")).insertLocal(q);
}

export async function load(id: string) {
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id), "Invalid quote ID.");
  const record = hosted() ? await fromBlob(id) : (await import("./local-store.ts")).loadLocal(id);
  check(record.q.id === id, "Wrong quote ID.");
  checkTerms(record.q.terms);
  return record;
}
