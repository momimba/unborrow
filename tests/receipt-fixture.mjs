import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Even one unbundled lookup now charges a durable row. Keep these sequential
// Node fixtures out of both the developer's local store and any hosted store.
export function isolateReceiptStore(t) {
  const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), "unborrow-receipts-"));
  const saved = {};
  t.after(() => {
    process.chdir(cwd);
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  });
  for (const key of Object.keys(process.env)) if (/^(BLOB_|VERCEL)/.test(key)) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.chdir(dir);
}
