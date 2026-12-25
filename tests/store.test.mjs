// Optional opt-in integration test for an isolated Preview Blob store only.
// A synthetic unsigned record is created and cleaned up under a fresh UUID.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { del } from "@vercel/blob";
import { insert, load } from "../lib/store.ts";
import { checkPreviewStore, recordPath } from "../lib/storage-path.ts";

test("a full-sized quote survives fresh reads and rejects stale simultaneous writes", async () => {
  assert.equal(process.env.VERCEL_ENV, "preview", "Use an isolated Preview only.");
  checkPreviewStore();
  const { quote } = JSON.parse(readFileSync(new URL("../evidence/stage3-freighter-settlement.json", import.meta.url)));
  const id = crypto.randomUUID();
  const draft = { id, terms: quote.terms, unsignedEntry: quote.unsignedEntry, atDraft: quote.signedAt,
    state: "OPEN", createdLedger: quote.createdLedger };
  await insert(draft);
  try {
    const [a, b] = await Promise.all([load(id), load(id)]);
    assert.deepEqual(a.q, draft);
    const next = { ...draft, state: "EXPIRED" };
    await a.save(next);
    await assert.rejects(b.save(draft), /changed in another tab/);
    assert.deepEqual((await load(id)).q, next);
  } finally { await del(recordPath("quotes", id + ".json")); }
});
