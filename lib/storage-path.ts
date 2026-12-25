import { check } from "./terms.ts";

export function namespace() {
  const value = process.env.SANDBOX_POOL_NAMESPACE;
  check(value && /^[a-z0-9][a-z0-9-]{2,62}$/.test(value), "Missing private pool namespace.");
  if (process.env.VERCEL_ENV === "preview") check(value.startsWith("preview-"), "Preview namespace required.");
  return value;
}

// A Preview must point to a dedicated store even when both Blob credential
// types are present. Match the pinned SDK's store_ normalization and token
// segment. Never include a credential, token fragment or URL in an error.
export function checkPreviewStore() {
  if (process.env.VERCEL_ENV !== "preview") return;
  namespace();
  const normalize = (id?: string) => id?.trim().replace(/^store_/, "");
  const expected = normalize(process.env.SANDBOX_PREVIEW_STORE_ID);
  const store = normalize(process.env.BLOB_STORE_ID);
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  check(expected && /^[a-zA-Z0-9]+$/.test(expected) && (!store || store === expected) &&
    (!token || (token.startsWith("vercel_blob_rw_") && token.split("_")[3] === expected)) &&
    (token || (store && process.env.VERCEL_OIDC_TOKEN)), "Isolated Preview storage required.");
}

// Preview requires a separate private store, even with these extra prefixes.
// The funding authority must never be selectable through a pool name.
export const fundingPath = "testnet/sandbox-funding/state.v2";
export function recordPath(kind: "quotes" | "receipts" | "exit-requests", file: string) {
  const root = process.env.VERCEL_ENV === "preview" ? "testnet/previews/" + namespace() : "testnet";
  return root + "/" + kind + "/" + file;
}
