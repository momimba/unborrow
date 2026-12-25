// Loopback only. Keep the Gate 1 development database and schema compatible.
// This file is lazy-loaded on the first local quote request, never by receipts.
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { conflict, type Loaded } from "./store.ts";
import { check, type Quote } from "./terms.ts";

mkdirSync(".local", { recursive: true, mode: 0o700 });
const db = new DatabaseSync(".local/quotes.sqlite");
db.exec(`PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS quotes (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, record TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attempts (
    quote_id TEXT NOT NULL, tx_hash TEXT PRIMARY KEY, cancel INTEGER NOT NULL, details TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attempts_by_quote ON attempts (quote_id, cancel)`);

export function insertLocal(q: Quote) {
  db.prepare("INSERT INTO quotes VALUES (?,0,?)").run(q.id, JSON.stringify(q));
}

export function loadLocal(id: string): Loaded {
  const row = db.prepare("SELECT version, record FROM quotes WHERE id = ?").get(id);
  check(row, "Quote not found.");
  const { version, record } = row;
  const attempts = db.prepare("SELECT tx_hash, cancel, details FROM attempts WHERE quote_id=? ORDER BY rowid DESC")
    .all(id).map(a => ({ hash: String(a.tx_hash), cancel: Boolean(a.cancel), details: JSON.parse(String(a.details)) }));
  return {
    q: JSON.parse(String(record)), attempts,
    async save(next, attempt) {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (attempt) db.prepare("INSERT OR IGNORE INTO attempts VALUES (?, ?, ?, ?)")
          .run(id, attempt.hash, attempt.cancel ? 1 : 0, JSON.stringify(attempt.details));
        const result = db.prepare("UPDATE quotes SET version=version+1,record=? WHERE id=? AND version=?")
          .run(JSON.stringify(next), id, version);
        check(result.changes === 1, conflict);
        db.exec("COMMIT");
        return next;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
