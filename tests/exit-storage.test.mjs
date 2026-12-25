import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { localKey, requestBackend } from "../lib/exit/sqlite.ts";
import { openRecord, sealRecord } from "../lib/cas.ts";

const id = "b".repeat(48);
if (!isMainThread) {
  // Start all independent SQLite connections from the same expected version.
  const { dir, index } = workerData;
  const backend = requestBackend(id, dir);
  for (const version of [undefined, "1"]) {
    const start = once(parentPort, "message");
    parentPort.postMessage("ready");
    await start;
    const key = localKey(true, dir);
    const value = sealRecord({ index, version }, key, id);
    const won = await backend.swap(version, value);
    parentPort.postMessage({ won, index, value });
  }
} else {
  test("cold-starting SQLite writers agree on one key and commit just one create and one CAS update", async t => {
    const dir = mkdtempSync(join(tmpdir(), "exit-writers-"));
    const backend = requestBackend(id, dir);
    assert.equal(localKey(false, dir), undefined);
    assert.equal(await backend.read(), undefined);
    assert.deepEqual(readdirSync(dir), []);
    const workers = Array.from({ length: 5 }, (_, index) =>
      new Worker(new URL(import.meta.url), { workerData: { dir, index } }));
    t.after(async () => {
      await Promise.all(workers.map(w => w.terminate()));
      rmSync(dir, { recursive: true, force: true });
    });
    const ready = workers.map(w => once(w, "message"));
    for (const version of [undefined, "1"]) {
      for (const [message] of await Promise.all(ready)) assert.equal(message, "ready");
      const round = workers.map((worker, index) => {
        const done = new Promise((resolve, reject) => {
          worker.once("error", reject);
          worker.once("message", result => {
            if (!version) ready[index] = once(worker, "message");
            resolve(result);
          });
        });
        worker.postMessage("start");
        return done;
      });
      const results = await Promise.all(round);
      const key = localKey(false, dir);
      const winners = results.filter(r => r.won);
      assert.equal(winners.length, 1);
      const row = await backend.read();
      assert.equal(row.ciphertext, winners[0].value);
      assert.equal(row.version, version ? "2" : "1");
      for (const { index, value } of results) assert.equal(openRecord(value, key, id).index, index);
    }
    assert.deepEqual(readdirSync(dir).sort(), ["local.key", "requests.sqlite"]);
    for (const name of readdirSync(dir)) assert.equal(statSync(join(dir, name)).mode & 0o077, 0);
    rmSync(join(dir, "local.key"));
    assert.throws(() => localKey(true, dir), /key unavailable/);
  });
}
