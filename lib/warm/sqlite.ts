import { mkdirSync, openSync, closeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Backend } from "./store.ts";

// Local loopback only. The same CAS protocol runs across independent processes.
export function localBackend(name: string, directory = ".local/pools"): Backend {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = directory + "/" + name + ".sqlite";
  closeSync(openSync(path, "a", 0o600));
  function run<T>(fn: (db: DatabaseSync) => T) {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS pool (id INTEGER PRIMARY KEY, version INTEGER, ciphertext TEXT)");
      return fn(db);
    } finally { db.close(); }
  }
  return {
    async read() {
      return run(db => {
        const row = db.prepare("SELECT version,ciphertext FROM pool WHERE id=1").get();
        return row && { version: String(row.version), ciphertext: String(row.ciphertext) };
      });
    },
    async swap(expected, value) {
      return run(db => (expected === undefined
        ? db.prepare("INSERT OR IGNORE INTO pool VALUES (1,1,?)").run(value)
        : db.prepare("UPDATE pool SET version=version+1,ciphertext=? WHERE id=1 AND version=?").run(value, expected)
      ).changes === 1);
    },
  };
}
