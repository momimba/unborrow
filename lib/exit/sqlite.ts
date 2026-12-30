import { randomBytes } from "node:crypto";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Backend } from "../cas.ts";
import { check } from "../terms.ts";

const directory = ".local/exit-requests";

// A fresh local install gets its own private key. Never look for, import or
// regenerate a missing key next to an existing request database.
export function localKey(initialize = false, dir = directory) {
  const path = join(dir, "local.key");
  if (!existsSync(path) && !existsSync(join(dir, "requests.sqlite"))) {
    if (!initialize) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Publish only a fully written key, with no overwrite across processes.
    const temporary = join(dir, randomBytes(16).toString("hex") + ".key");
    writeFileSync(temporary, randomBytes(32), { flag: "wx", mode: 0o600, flush: true });
    try { linkSync(temporary, path); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    finally { unlinkSync(temporary); }
  }
  // Another writer may have published both files between the two probes.
  // An existing database without its key must still fail closed.
  check(existsSync(path), "Request key unavailable.");
  const key = readFileSync(path);
  check(key.length === 32, "Request key unavailable.");
  return key;
}

export function requestBackend(id: string, dir = directory): Backend {
  const path = join(dir, "requests.sqlite");
  return {
    async read() {
      if (!existsSync(path)) return;
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout=3000");
        // A concurrent first create may still be initializing the table.
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='requests'").get()) return;
        const row = db.prepare("SELECT version, ciphertext FROM requests WHERE id = ?").get(id);
        return row && { version: String(row.version), ciphertext: String(row.ciphertext) };
      } finally { db.close(); }
    },
    async swap(version, ciphertext) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      closeSync(openSync(path, "a", 0o600));
      const db = new DatabaseSync(path);
      try {
        db.exec(`PRAGMA busy_timeout=3000;
          CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, version INTEGER NOT NULL, ciphertext TEXT NOT NULL)`);
        const result = version === undefined
          ? db.prepare("INSERT OR IGNORE INTO requests VALUES (?, 1, ?)").run(id, ciphertext)
          : db.prepare("UPDATE requests SET version=version+1, ciphertext=? WHERE id=? AND version=?")
            .run(ciphertext, id, version);
        return result.changes === 1;
      } finally { db.close(); }
    },
  };
}
