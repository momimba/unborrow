// Read-only audit of local public archives. Optional --rpc also checks the
// Testnet ledger metadata and the rent schedule in force at each close.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Address, hash, Transaction, xdr } from "@stellar/stellar-sdk";
import { archivedRecord } from "../../lib/archive.ts";
import { assertTestnet, server } from "../../lib/chain.ts";
import { sameFinalized } from "../../lib/receipt-store.ts";
import { verifySaved } from "../../lib/receipts.ts";
import { feeBid } from "../../lib/sandbox-fee.ts";
import { amount, GUARD, GUARD_WASM, NETWORK } from "../../lib/terms.ts";

const args = process.argv.slice(2);
const live = args[0] === "--rpc";
if (live) args.shift();
assert(args.length && args.every(h => /^[0-9a-f]{64}$/.test(h)), "Supply one or more archived Testnet transaction hashes.");
const records = await Promise.all(args.map(h => readFile(".local/receipts/" + h + ".json", "utf8")
  .then(input => ({ hash: h, saved: JSON.parse(input) }))));

async function configuration() {
  await assertTestnet();
  const ids = [xdr.ConfigSettingId.configSettingContractLedgerCostV0, xdr.ConfigSettingId.configSettingStateArchival];
  const rows = await server.getLedgerEntries(...ids.map(configSettingId =>
    xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }))));
  const get = type => rows.entries.find(e => e.val.value.type === type);
  const cost = get("configSettingContractLedgerCostV0"), ttl = get("configSettingStateArchival");
  assert(cost && ttl);
  return { cost: cost.val.value.value, ttl: ttl.val.value.value, observed: rows.latestLedger,
    lastChange: Math.max(cost.lastModifiedLedgerSeq, ttl.lastModifiedLedgerSeq) };
}
const config = live && await configuration();
const ceil = (a, b) => (a + b - 1n) / b;

// Stellar soroban-env-host/src/fees.rs, compute_rent_write_fee_per_1kb.
// This attribution is independent of the total charged in finalized metadata.
function price(size, cost) {
  const { sorobanStateTargetSizeBytes: target, rentFee1KbSorobanStateSizeLow: low,
    rentFee1KbSorobanStateSizeHigh: high, sorobanStateRentFeeGrowthFactor: factor } = cost;
  const rate = size < target ? low + ceil((high - low) * size, target) :
    high + ceil((high - low) * (size - target) * BigInt(factor), target);
  return rate < 1000n ? 1000n : rate;
}

for (const { hash: id, saved } of records.sort((a,b) => a.saved.ledger - b.saved.ledger)) {
  const proof = verifySaved(id, saved);
  const record = archivedRecord(saved);
  const tx = new Transaction(record.envelopeXdr, NETWORK);
  const data = record.envelopeXdr.value.tx.ext.value;
  const { ledger, terms, networkFee: fee } = proof;
  assert.equal(proof.residualShares, "0");
  assert.equal(proof.residualDebt, "0");
  assert(!fee.feeBump && fee.payer === terms.borrower);
  assert.equal(BigInt(fee.debitStroops) - BigInt(fee.refundStroops), BigInt(fee.stroops));
  const changes = record.resultMetaXdr.value.operations[0].changes;
  const keys = [...data.resources.footprint.readOnly, ...data.resources.footprint.readWrite];
  const isStatus = k => k.type === "contractData" && Address.fromScAddress(k.value.contract).toString() === GUARD &&
    k.value.key.type === "scvBytes" && k.value.key.value.toString() === proof.quoteHash;
  function ttl(key, type) {
    const digest = xdr.encodeBytes(hash(key.toXdr()), "hex");
    const rows = changes.filter(c => c.type === type && c.value.data.type === "ttl" &&
      c.value.data.value.keyHash.toString() === digest);
    assert.equal(rows.length, 1);
    return rows[0].value.data.value.liveUntilLedgerSeq;
  }
  const status = changes.find(c => c.type === "ledgerEntryCreated" && isStatus(c.value.data));
  const bytes = status.value.toXdr().length;
  const lifetime = ttl(keys.find(isStatus), "ledgerEntryCreated") - ledger + 1;
  const code = keys.find(k => k.type === "contractCode" && k.value.hash.toString() === GUARD_WASM);
  const extension = ttl(code, "ledgerEntryUpdated") - ttl(code, "ledgerEntryState");
  const row = { hash: id, ledger, expiry: terms.expiryLedger, bid: amount(feeBid(tx)), resource: amount(data.resourceFee),
    debit: amount(fee.debitStroops), refund: amount(fee.refundStroops), net: amount(fee.stroops),
    rent: amount(fee.rentStroops), nonRent: amount(BigInt(fee.stroops) - BigInt(fee.rentStroops)),
    bytes, lifetime, extension, writeBytes: data.resources.writeBytes };
  if (config) {
    assert(config.lastChange < ledger, "Current configuration cannot explain this historical price.");
    assert.equal(lifetime, config.ttl.maxEntryTtl);
    const [remote, batch] = await Promise.all([server.getTransaction(id),
      server.getLedgers({ startLedger: ledger, pagination: { limit: 1 } })]);
    assert.equal(remote.status, "SUCCESS");
    assert(sameFinalized(saved, { network: NETWORK, txHash: remote.txHash, status: remote.status, ledger: remote.ledger,
      envelopeXdr: remote.envelopeXdr.toXdr("base64"), resultXdr: remote.resultXdr.toXdr("base64"),
      resultMetaXdr: remote.resultMetaXdr.toXdr("base64") }));
    const [close] = batch.ledgers;
    assert.equal(close.sequence, ledger);
    const size = close.metadataXdr.value.totalByteSizeOfLiveSorobanState;
    const rate = price(size, config.cost);
    const statusRent = ceil(BigInt(bytes) * rate * BigInt(lifetime), 1024n * config.ttl.persistentRentRateDenominator);
    assert(statusRent <= BigInt(fee.rentStroops));
    Object.assign(row, { checkedAt: config.observed, expired: config.observed > terms.expiryLedger, stateBytes: String(size),
      rate: String(rate), modeledStatusRent: amount(statusRent) });
  }
  console.log(JSON.stringify(row));
}
