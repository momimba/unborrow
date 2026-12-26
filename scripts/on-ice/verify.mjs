// SPDX-License-Identifier: Apache-2.0
// Offline arithmetic for one historical settlement. No SDK, transaction or network access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const scale = 1_000_000_000_000n;
const ceil = (n, d) => (n + d - 1n) / d;

// Only compare the public amount fields. Never include wallet details in the summary.
function receiptAmounts(r) {
  const { terms, collateral: c, networkFee: f } = r;
  return {
    debtShares: terms.debtShares, dRate: r.rate, cap: terms.cap, spent: r.debtSpent,
    refund: r.refund, residualShares: r.residualShares, residualDebt: r.residualDebt,
    agreed: terms.payout, payout: r.payout, bRate: c.bRate, sharesBefore: c.sharesBefore,
    sharesBurned: c.sharesBurned, sharesLeft: c.sharesLeft, remaining: c.remaining,
    feeDebit: f.debitStroops, feeRefund: f.refundStroops, fee: r.fee,
  };
}

export function verifySummary(summary, receipt) {
  const { amounts, ...reference } = summary;
  assert.deepEqual(reference, {
    network: "Stellar Testnet",
    change: {
      txHash: "88fb05ac2a3aaa4c337c39aa9d086e8422a7a7558bdb92a281236ed228718eda",
      ledger: 6367100, before: 0, after: 3,
    },
    close: {
      txHash: "94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930",
      ledger: 6367102,
    },
  });
  const fields = ["debtShares", "dRate", "cap", "spent", "refund", "residualShares", "residualDebt",
    "agreed", "payout", "bRate", "sharesBefore", "sharesBurned", "sharesLeft", "remaining",
    "feeDebit", "feeRefund", "fee"];
  assert.deepEqual(Object.keys(amounts).sort(), fields.sort());
  const a = {};
  for (const field of fields) {
    assert.match(amounts[field], /^(0|[1-9][0-9]{0,38})$/, field);
    a[field] = BigInt(amounts[field]);
  }
  assert(a.dRate > 0n && a.bRate > 0n && a.payout > 0n && a.spent > 0n && a.fee > 0n);
  assert.equal(ceil(a.debtShares * a.dRate, scale), a.spent, "USDC repayment");
  assert.equal(a.spent + a.refund, a.cap, "USDC cap");
  assert.equal(a.residualShares, 0n, "Residual debt shares");
  assert.equal(a.residualDebt, 0n, "Residual USDC");
  assert.equal(a.payout, a.agreed, "XLM payout");
  assert.equal(ceil(a.payout * scale, a.bRate), a.sharesBurned, "Burned shares");
  assert.equal(a.sharesBefore - a.sharesBurned, a.sharesLeft, "Remaining shares");
  assert.equal(a.sharesLeft * a.bRate / scale, a.remaining, "Remaining XLM in Blend");
  assert.equal(a.feeDebit - a.feeRefund, a.fee, "Wallet fee in stroops");

  if (receipt !== undefined) {
    assert.equal(receipt.verificationSource, "saved_archive");
    assert.equal(receipt.txHash, reference.close.txHash);
    assert.equal(receipt.ledger, reference.close.ledger);
    assert.equal(receipt.networkFee.stroops, amounts.fee);
    assert.deepEqual(receiptAmounts(receipt), amounts);
  }
}

// The documented command also works on Node versions without import.meta.main.
if (process.argv[1] === import.meta.filename) {
  assert(process.argv.length <= 3, "Usage: node verify.mjs [receipt.json]");
  const read = path => JSON.parse(readFileSync(path, "utf8"));
  const summary = read(new URL("./summary.json", import.meta.url));
  const receipt = process.argv[2] === undefined ? undefined : read(process.argv[2]);
  verifySummary(summary, receipt);
  console.log("OK — Testnet references and settlement arithmetic match at L6367102.");
  if (receipt) console.log("OK — Saved receipt reference and amounts match.");
  console.log("Signatures, ledger inclusion and simulations were not verified.");
}
