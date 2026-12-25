// Read-only Gate 2 verification while Stellar Testnet retains the transactions.
// First decode finalized XDR with no coordinator data. Then check each public
// quote against the authorization and the independently reconstructed result.
import assert from "node:assert/strict";
import { decodeEntry, verifySigned } from "../lib/auth.ts";
import { assertTestnet, checkDeployment, server } from "../lib/chain.ts";
import { decodeReceipt } from "../lib/proof.ts";
import { amount, CAP, PAYOUT, verifyAccrual } from "../lib/terms.ts";

const app = "https://close-quote-testnet.vercel.app";
const closes = [
  ["Varial", "78352ad4-b152-4f93-b09d-078c3cbe13d0",
    "ca3d18d4cbc72d78e85265a6f27dd9fa64d782a5b91615ded0368532d9d55a0f", 6350749],
  ["Sandbox", "231318cb-85d9-4bcd-8576-a49286568572",
    "82ca09b8ba1f465d7b60eaba0ee46fdc48cf79155e4649bf8d3e3b9f062eae71", 6350851],
];

await assertTestnet();
console.log("Pinned guard and pool verified at ledger", await checkDeployment());
for (const [label, id, hash, ledger] of closes) {
  const record = await server.getTransaction(hash);
  assert.equal(record.status, "SUCCESS", "A live check requires the finalized record in Testnet RPC history.");
  const r = decodeReceipt(record);
  assert.equal(r.txHash, hash);
  assert.equal(r.ledger, ledger);
  assert.equal(r.residualShares, "0");
  assert.equal(r.residualDebt, "0");
  assert.equal(BigInt(r.debtSpent) + BigInt(r.refund), CAP);
  assert.equal(BigInt(r.payout), PAYOUT);
  assert.equal(r.networkFee.payer, r.terms.borrower);
  assert.equal(BigInt(r.networkFee.debitStroops) - BigInt(r.networkFee.refundStroops), BigInt(r.fee));
  console.log(label, "RPC verified", app + "/receipt/" + hash, ledger,
    "repaid", amount(r.debtSpent), "refund", amount(r.refund), "payout", amount(r.payout),
    "remaining", amount(r.collateral.remaining), "fee", amount(r.fee));

  const response = await fetch(app + "/api/quotes/" + id, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const { quote: q } = await response.json();
  assert.equal(q.id, id);
  assert.equal(q.state, "SETTLED");
  assert.deepEqual(q.terms, r.terms);
  assert.equal(q.pendingHash, hash);
  assert.ok(verifySigned(q).rootInvocation.equals(decodeEntry(q.freshDealer).rootInvocation));
  assert.deepEqual(decodeReceipt(record, q), r);
  verifyAccrual({ ...q, state: "DEALER_SIGNED" }, q.before);
  assert.ok(q.simulationLedger < ledger && ledger <= q.proof.after.ledger);
  const { after, ...proof } = q.proof;
  for (const [field, value] of Object.entries(proof)) assert.deepEqual(value, r[field], field);
  assert.equal(after.debt, r.residualDebt);
  assert.equal(after.debtShares, r.residualShares);
  assert.equal(after.collateralShares, r.collateral.sharesLeft);
  assert.equal(after.borrower.usdc, "0");
  assert.equal(BigInt(q.before.dealer.usdc) - BigInt(after.dealer.usdc), BigInt(r.debtSpent));
  assert.equal(BigInt(after.dealer.xlm) - BigInt(q.before.dealer.xlm), BigInt(r.payout));
  assert.equal(BigInt(q.before.borrower.xlm) - BigInt(after.borrower.xlm), BigInt(r.fee));
  console.log(label, "hosted quote matched", app + "/quote/" + id,
    "signed", q.signedAt.ledger, amount(q.signedAt.debt), "reviewed", q.before.ledger, amount(q.before.debt),
    "simulated", q.simulationLedger, "debt shares cleared", r.terms.debtShares);
}
