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
const legacyHash = "cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df";
const cases = new Map([
  [legacyHash, 6351607],
  [ice.hash, 6367102],
  [v21Hash, 6425671],
  ["01f24b7657ce7116eb8ba6d5649d88a974057d91212bb0a212c062210ca428b3", 6483877],
  ["2f3bcf03fab3ae8cf34effe9587dc20397edbf70ae1cd97c6ca6ad415a42dac0", 6483917],
  ["07ac4fa6d0d58b5e5c7135ddbcb67ddac52650281dadfc597c41c9618c20cd9d", 6483966],
  ["e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f", 6484077],
  ["b72b994552c83e9c8ec758288218701bcfb624184c6efd47c347d76dd1f87c5e", 6484103],
  ["4ac6cb85c3c3ed8b256d60e3d50ece7849a2554f036a67dc13ae77ed45a31b03", 6484129],
  ["7335949613d9eb06811044530ba2ec726a6bf687fa7353c9047e01a74b79eb7e", 6484151],
  ["6fa20f18a0404bfb1b6a6561a036c620e804ac2dbde872e1b9d18c6aaee8cc78", 6484177],
  ["fb60fe70ae5e27d9cfb99c180dd0b8fd301615415d3457aa7ce210e28ac488af", 6484200],
  ["3f2afe103eb616c0e0f784acbd34ca994739f2db29012069dc29b3a79d520c09", 6484225],
  ["ba7dc3290a77bfaa009c603e7e9061c19d831ce55cc0d4b4e40c8ae53e7e6bc1", 6484249],
  ["35af89504ead67dc8d47d264925a177723ed90975eb8367a9ef8c8ea0abfa31e", 6484272],
  ["8198ec0c368c77d4bb32b38a3e086d0cbe4296936260a314ec1e2d5690edbe4d", 6484294],
  ["2e65ef2e0d1277c1adc68dce9bf7d2f91bb9cc489c3321ecb81508b7b5d64682", 6484316],
  ["1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134", 6484338],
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

test("V2.1 RFQ L6484077 verifies the Dealer 2 close without RPC", async () => {
  const hash = "e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f";
  const saved = bundledReceipts.find(r => r.txHash === hash);
  assert(saved);
  const result = await receipt(hash, true, () => assert.fail("Unexpected RPC lookup"));
  assert.deepEqual(result, verifySaved(hash, saved));
  assert.equal(result.ledger, 6484077);
  assert.equal(result.terms.dealer, "GB647QWRAEQFRJ5F5NY622HE4EY4AT7XJOWR7VUJX3L4RAIP4QUVV4QJ");
  assert.equal(result.payout, "2501234567");
  assert.equal(result.debtSpent, "1000000398");
  assert.equal(result.collateral.remaining, "348776371");
  assert.equal(result.networkFee.stroops, "511073");
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
});

test("V2.1 RFQ L6484225 verifies the Dealer 1 close without RPC", async () => {
  const hash = "3f2afe103eb616c0e0f784acbd34ca994739f2db29012069dc29b3a79d520c09";
  const saved = bundledReceipts.find(r => r.txHash === hash);
  assert(saved);
  const result = await receipt(hash, true, () => assert.fail("Unexpected RPC lookup"));
  assert.deepEqual(result, verifySaved(hash, saved));
  assert.equal(result.ledger, 6484225);
  assert.equal(result.terms.dealer, "GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ");
  assert.equal(result.payout, "2980123456");
  assert.equal(result.debtSpent, "1200000512");
  assert.equal(result.collateral.remaining, "439890603");
  assert.equal(result.networkFee.stroops, "502937");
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
    assert.equal(r.stellarExpertContractUrl, "https://stellar.expert/explorer/testnet/contract/" + (hash === ice.hash ? ice.guard : hash === legacyHash ? GUARD : v21.guard));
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
