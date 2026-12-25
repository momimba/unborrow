// Exports only public Testnet facts from closed quotes. Never accepts wallet material.
import { DatabaseSync } from "node:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { server } from "../lib/chain.ts";
import { verifySigned } from "../lib/auth.ts";
import { txId } from "../lib/proof.ts";
import { NETWORK } from "../lib/terms.ts";
import { Transaction } from "@stellar/stellar-sdk";

const [label, id, ...hashes] = process.argv.slice(2);
assert.match(label, /^[a-z0-9-]+$/);
const db = new DatabaseSync(".local/quotes.sqlite", { readOnly: true });
const quote = JSON.parse(db.prepare("SELECT record FROM quotes WHERE id=?").get(id).record);
db.close();
assert(["SETTLED", "CANCELLED"].includes(quote.state));
const terminal = quote.proof ?? quote.cancellation;
assert(terminal?.txHash);
verifySigned(quote);
const transactions = await Promise.all([...hashes, terminal.txHash].map(async hash => {
  assert.match(hash, /^[a-f0-9]{64}$/);
  const result = await server._getTransaction(hash);
  assert.equal(result.status, "SUCCESS");
  assert.equal(result.txHash, hash);
  assert.equal(txId(new Transaction(result.envelopeXdr, NETWORK)), hash);
  const { status, txHash, ledger, createdAt, envelopeXdr, resultXdr, resultMetaXdr } = result;
  console.log(status, ledger, txHash);
  return { status, txHash, ledger, createdAt, envelopeXdr, resultXdr, resultMetaXdr };
}));
await mkdir("evidence", { recursive: true });
await writeFile("evidence/" + label + ".json", JSON.stringify({ network: NETWORK, quote, transactions }, null, 2) + "\n", { flag: "wx" });
