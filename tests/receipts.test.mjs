import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { archivedRecord } from "../lib/archive.ts";
import { sameFinalized } from "../lib/receipt-store.ts";
import { bundledReceipts, receipt, verifySaved } from "../lib/receipts.ts";
import { v2, v21 } from "../lib/exit/market.ts";
import { ice } from "../lib/on-ice.ts";
import { decodeReceipt, decodeRecordedClose, settlementEvents } from "../lib/proof.ts";
import { checkTerms, GUARD, USDC, XLM } from "../lib/terms.ts";
import { isolateReceiptStore } from "./receipt-fixture.mjs";
import summary from "../scripts/on-ice/summary.json" with { type: "json" };
import { verifySummary } from "../scripts/on-ice/verify.mjs";
import { pack } from "../app/proofs/on-ice/pack.ts";

test("the documented On Ice command reports a completed check and its limits", () => {
  const [node, ...args] = pack.commands[1].split(" ");
  assert.equal(node, "node");
  const result = execFileSync(process.execPath, args, {
    cwd: new URL("../scripts/on-ice/", import.meta.url), encoding: "utf8",
  });
  assert.match(result, /^OK .*settlement arithmetic match at L6367102\./);
  assert.match(result, /Signatures, ledger inclusion and simulations were not verified\./);
});

test("the public On Ice summary reconciles exactly with the saved receipt and excludes raw material", () => {
  const saved = bundledReceipts.find(r => r.txHash === ice.hash);
  const projection = verifySaved(ice.hash, saved);
  verifySummary(summary);
  verifySummary(summary, projection);
  assert.throws(() => verifySummary(summary, { ...projection, fee: "0" }));
  assert.throws(() => verifySummary(summary, { ...projection, txHash: "0".repeat(64) }));
  assert.throws(() => verifySummary(summary, null));
  for (const edit of [
    s => { s.network = "Mainnet"; }, s => { s.change.after = 0; },
    s => { s.close.ledger = s.change.ledger; }, s => { s.close.txHash = "0".repeat(64); },
    s => { s.amounts.spent = "1000000008"; }, s => { s.amounts.residualShares = "1"; },
    s => { s.amounts.refund = "04999991"; }, s => { s.amounts.remaining = "348765432"; },
    s => { s.amounts.fee = "2710254"; }, s => { s.amounts.bRate = 1000000000000; },
    s => { s.amounts.sharesBurned = "2501234566"; }, s => { s.close.envelopeXdr = "extra"; },
    s => { s.amounts.borrower = "extra"; }, s => { s.other = true; },
  ]) {
    const copy = structuredClone(summary);
    edit(copy);
    assert.throws(() => verifySummary(copy), String(edit));
  }
});

const v21Hash = "9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5";
const cases = new Map([
  ["03f59e78e2e0d2eb71a72dd8f60dd016de95e5c539d4dbcef2fc9bb0a14fb150", 6349173],
  ["556b8f84adffa1240566dcb862542ec2cedf096b25d2eced6810d0f918313212", 6349239],
  ["ca3d18d4cbc72d78e85265a6f27dd9fa64d782a5b91615ded0368532d9d55a0f", 6350749],
  ["82ca09b8ba1f465d7b60eaba0ee46fdc48cf79155e4649bf8d3e3b9f062eae71", 6350851],
  ["cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df", 6351607],
  ["94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930", 6367102],
  ["ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914", 6381316],
  ["b5288c4de50d75aa9e2b4a17273d6f0442537b1b66bcd4fe0f7a0dc7b347eaa5", 6382243],
  ["3c33e90479060cee4a68d2f149760029b9c2ce207aa12851a7e4f873e4ed029f", 6382315],
  ["afa82fe2f3b7c8069e57801ed27dd7c5d53bdc4e20ad616cc38ed29dcd2b70ae", 6382455],
  ["847417b8a598c7cfdce947735f277b2d139f3a07eefc84ddc027ad44f6b16139", 6382279],
  ["c62067f2581e09b93a00f2c244592f56781e94c816f138d8f4b55c508842030e", 6382349],
  ["ddcb3a9838ffcb2b8895da4047d2e778b5277dffd81a6ac722086b806d424184", 6382398],
  ["2bfd37cc81cac581acc589a07bc77c4bcdbe41e854598b5564cb081ce9990bca", 6382475],
  ["b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab", 6419429],
  ["022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a", 6420845],
  [v21Hash, 6425671],
  ["4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708", 6438057],
]);

test("V2.1 verifies one exact close offline and rejects crossed pairs and substituted evidence", async () => {
  const saved = bundledReceipts.find(r => r.txHash === v21Hash);
  assert(saved);
  const proof = await receipt(v21Hash, true, () => assert.fail("Unexpected RPC"));
  assert.deepEqual(proof, verifySaved(v21Hash, saved));
  const { terms } = proof;
  assert.equal(terms.guard, "CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC");
  assert.equal(terms.pool, "CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q");
  assert.equal(terms.dealer, "GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ");
  assert.deepEqual([proof.ledger, proof.debtSpent, proof.refund, proof.payout, proof.residualDebt,
    proof.residualShares, proof.networkFee.stroops], [6425671, "90003207", "496793", "225000000", "0", "0", "410694"]);
  for (const change of [{ guard: v2.guard }, { pool: v2.pool }, { guard: ice.guard }, { pool: ice.pool },
    { guard: v21.pool }, { debtAsset: XLM }, { collateralAsset: USDC }]) {
    assert.throws(() => checkTerms({ ...terms, ...change }));
  }
  for (const key of ["envelopeXdr", "resultXdr", "resultMetaXdr", "ledger"])
    assert.throws(() => verifySaved(v21Hash, { ...saved, [key]: bundledReceipts[0][key] }));
});

test("the L6420845 close with Dealer 2 is in the public archive without local storage or RPC", async () => {
  const hash = "022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a";
  const saved = bundledReceipts.find(r => r.txHash === hash);
  assert.ok(saved, "Missing L6420845 in the release");
  const result = verifySaved(hash, saved);
  assert.deepEqual(await receipt(hash, true, () => assert.fail("Unexpected RPC lookup")), result);
  assert.equal(result.ledger, 6420845);
  assert.equal(result.terms.dealer, "GB647QWRAEQFRJ5F5NY622HE4EY4AT7XJOWR7VUJX3L4RAIP4QUVV4QJ");
  assert.equal(result.payout, "250000000");
  assert.equal(result.debtSpent, "100000629");
  assert.equal(result.networkFee.stroops, "436238");
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
});

test("the Full Orbit receipt reproduces the finalized Gate 2 close without RPC", async () => {
  const hash = "b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab";
  const result = await receipt(hash, true);
  assert.equal(result.verificationSource, "saved_archive");
  assert.equal(result.txHash, hash);
  assert.equal(result.ledger, 6419429);
  assert.match(result.terms.dealer, /^GDAN[A-Z2-7]{48}XRDZ$/);
  assert.equal(result.payout, "252000000");
  assert.equal(result.debtSpent, "100074378");
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
});

test("pruned or unreachable RPC replays each exact archive with clear provenance and explorer URLs", async () => {
  assert.deepEqual(new Map(bundledReceipts.map(r => [r.txHash, r.ledger])), cases);
  for (const saved of bundledReceipts) {
    const { txHash: hash } = saved;
    const r = await receipt(hash, false, async txHash => ({ status: "NOT_FOUND", txHash }));
    assert.equal(r.verificationSource, "saved_archive");
    assert.equal(r.txHash, hash);
    assert.equal(r.ledger, cases.get(hash));
    assert.equal(r.stellarExpertTxUrl, "https://stellar.expert/explorer/testnet/tx/" + hash);
    assert.equal(r.stellarExpertContractUrl, "https://stellar.expert/explorer/testnet/contract/" + (hash === ice.hash ? ice.guard : hash === v21Hash ? v21.guard : GUARD));
    assert.equal(r.horizonTxUrl, "https://horizon-testnet.stellar.org/transactions/" + hash);
    assert.equal(r.terms.debtAsset, USDC);
    assert.equal(r.terms.collateralAsset, XLM);
    assert.equal(r.residualShares, "0");
    assert.equal(r.residualDebt, "0");
    assert.equal(r.payout, r.terms.payout);
    assert.equal(BigInt(r.debtSpent) + BigInt(r.refund), BigInt(r.terms.cap));
    assert.equal(BigInt(r.networkFee.debitStroops) - BigInt(r.networkFee.refundStroops), BigInt(r.fee));
    assert.ok(BigInt(r.networkFee.rentStroops) <= BigInt(r.fee));
    assert.deepEqual(await receipt(hash, false, async () => { throw new Error("offline"); }), r);
    let lookups = 0;
    assert.deepEqual(await receipt(hash, true, async () => { lookups++; }), r);
    assert.equal(lookups, 0);
    const live = await receipt(hash, false, async () => ({ ...archivedRecord(saved), status: "SUCCESS" }));
    assert.deepEqual(live, { ...r, verificationSource: "live_rpc" });
  }
});

test("wrong network, failed live records, mismatched hashes and corrupt XDR cannot borrow a valid archive", async t => {
  isolateReceiptStore(t);
  const [one, other] = bundledReceipts;
  const hash = one.txHash;
  assert.throws(() => verifySaved(hash, other));
  assert.throws(() => verifySaved(hash, { ...one, network: "other network" }));
  assert.throws(() => verifySaved(hash, { ...one, resultMetaXdr: other.resultMetaXdr }));
  assert.throws(() => verifySaved(hash, { ...one, ledger: one.ledger + 1 }));
  await assert.rejects(receipt(hash, false, async () => ({ status: "FAILED", txHash: hash })));
  await assert.rejects(receipt(hash, false, async () => ({ status: "SUCCESS", ...archivedRecord(other) })));
  await assert.rejects(receipt(hash, false, async () => ({ status: "SUCCESS", ...archivedRecord(one), ledger: 1 })));
  await assert.rejects(receipt("../bad", true));
  await assert.rejects(receipt("0".repeat(64), true), /No verified receipt/);
});

test("duplicate archive writes tolerate node timing and change ordering only, preserving the original XDR", () => {
  const saved = bundledReceipts[0];
  const original = saved.resultMetaXdr;
  const { resultMetaXdr: meta } = archivedRecord(saved);
  const retry = () => ({ ...saved, resultMetaXdr: meta.toXdr("base64") });
  meta.value.operations[0].changes.reverse();
  const metrics = meta.value.diagnosticEvents;
  metrics[42].event.body.value.data = xdr.ScVal.scvU64(99n);
  assert.notEqual(retry().resultMetaXdr, original);
  assert(sameFinalized(saved, retry()));
  assert.equal(saved.resultMetaXdr, original);
  assert(!sameFinalized(saved, { ...retry(), network: "other" }));
  assert(!sameFinalized(saved, { ...retry(), ledger: saved.ledger + 1 }));
  assert(!sameFinalized(saved, { ...retry(), resultXdr: bundledReceipts[1].resultXdr }));
  const changed = metrics[41].event.body.value.data;
  metrics[41].event.body.value.data = xdr.ScVal.scvU64(9n);
  assert(!sameFinalized(saved, retry()));
  metrics[41].event.body.value.data = changed;
  meta.value.sorobanMeta.ext.value.rentFeeCharged--;
  assert(!sameFinalized(saved, retry()));
  meta.value.sorobanMeta.ext.value.rentFeeCharged++;
  meta.value.operations[0].events.reverse();
  assert.throws(() => sameFinalized(saved, retry()));
});

test("the isolated On Ice archive cannot select another market for a new quote or coordinator close", () => {
  const close = bundledReceipts.find(r => r.txHash === ice.hash);
  const rec = archivedRecord(close);
  const proof = decodeRecordedClose(rec);
  assert.equal(proof.terms.pool, ice.pool);
  assert.equal(proof.quoteHash, ice.quote);
  assert.equal(proof.ledger, ice.ledger);
  assert.equal(proof.debtSpent, "1000000009");
  assert.equal(proof.networkFee.stroops, "2710253");
  assert.equal(proof.collateral.remaining, "348765433");
  assert.throws(() => checkTerms(proof.terms), /mismatch/);
  assert.throws(() => decodeReceipt(rec));
  assert.throws(() => settlementEvents(rec.resultMetaXdr.value.operations[0].events, proof.terms));
  assert.throws(() => decodeRecordedClose({ ...rec, txHash: bundledReceipts[0].txHash }));
  assert.throws(() => decodeRecordedClose({ ...rec, ledger: ice.ledger + 1 }));
  assert.throws(() => decodeRecordedClose({ ...rec, resultMetaXdr: archivedRecord(bundledReceipts[0]).resultMetaXdr }));
  rec.envelopeXdr.value.signatures.length = 0;
  assert.throws(() => decodeRecordedClose(rec), /signature/);
});
