// Offline checks for the published aggregates and the single, preselected case.
// No RPC, package install, private data or credentials required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buy, ceil, feeBudget, format, loan, parse7, rate, units } from './model.mjs';
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const {assets, ledger, byPool, summary, example, pricing} = read('snapshot.json');
const {events, earlierModel, chargedStroops} = read('history.json');
// Preserve the original Testnet fee proxy for this historical model.
const {debitStroops, refundStroops, stroops} = read('fee-proxy.json');
assert.equal(BigInt(debitStroops) - BigInt(refundStroops), BigInt(stroops));
const {classic, receive, dealer} = pricing;
const median = values => {
  const x = [...values].sort((a, b) => a - b);
  return (x[(x.length - 1) >> 1] + x[x.length >> 1]) / 2;
};

const total = field => byPool.reduce((a, m) => a + BigInt(m.review[field]), 0n);
for (const m of byPool) {
  const c = m.review;
  assert.equal(c.dShares, m.U.data.d_supply);
  assert.equal(c.missingShares, '0');
  assert.equal(c.depthConfirmed, c.candidates);
  assert.equal(c.blockedWithLine, c.blocked);
  assert.equal(c.allAuctions, 0);
  assert.equal(c.candidatesWithFreeXlmAtMark, 0);
  assert.equal(c.singlePair, c.belowMinimum + c.healthyNoAuction);
  assert.equal(c.belowThreshold, 0);
  assert(c.positions >= c.singlePair && c.singlePair >= c.healthyNoAuction &&
    c.healthyNoAuction >= c.blocked && c.blocked >= c.blockedZero &&
    c.blockedZero >= c.zeroWithSigner && c.zeroWithSigner >= c.candidates);
}
for (const f of ['positions','blocked','candidates','debt']) assert.equal(total(f), BigInt(summary[f]));
assert.equal(example.rank, Math.ceil(summary.candidates / 2));
assert.equal(summary.feeAllowance, String(feeBudget));
assert.equal(summary.feeAllowance, debitStroops);
assert([classic.ledger, receive.ledger, pricing.feeLedger].every(l => Number(l) === ledger));
console.log('Ledger', ledger, '·', summary.positions, 'positions,', summary.addresses, 'addresses ·',
  summary.candidates, 'candidates,', summary.borrowers, 'addresses ·', format(total('debt')), 'USDC');

const m = byPool[example.poolIndex], b = BigInt(example.b), d = BigInt(example.d);
const v = loan(m, assets, b, d), D = BigInt(m.U.data.d_rate);
const whole = buy(classic.bids)(v.payoff);
assert(whole !== null);
assert.equal(format(whole), receive.best);
assert(receive.direct.includes(receive.best) && v.payoff === BigInt(example.payoff));
assert(v.after(v.headroom).passes && !v.after(v.headroom + 1n).passes && !v.after(whole).passes);
assert.equal(v.payoff * rate / D, d);
const [, num, den] = classic.bids[0];
console.log('Start', format(v.collateral), 'XLM ·', format(v.payoff), 'USDC · HF', format(v.initial.hf),
  '· withdrawable', format(v.headroom), '· oracle need', format(v.need));
console.log('Direct path', format(whole), 'XLM · pre-repay HF', format(v.after(whole).hf),
  '· bps above best bid input', (1e4 * (Number(whole) * num / den / Number(v.payoff) - 1)).toFixed(3));

// Split the debt shares in half. The second strict receive cannot reuse the first bids.
const leg = buy(classic.bids);
const paid1 = ceil((d / 2n) * D, rate), leftD = d - paid1 * rate / D;
const paid2 = ceil(leftD * D, rate);
assert.equal(leftD - paid2 * rate / D, 0n);
const x1 = leg(paid1), x2 = leg(paid2);
assert(x1 !== null && x2 !== null);
const first = v.after(x1);
const mid = structuredClone(m);
mid.X.data.b_supply = BigInt(m.X.data.b_supply) - first.burn;
mid.cash = BigInt(m.cash) - x1;
const second = loan(mid, assets, b - first.burn, leftD).after(x2);
assert(first.passes && second.passes);
console.log('Staged legs [XLM sold, USDC repaid, HF before repayment]',
  [[x1, paid1, first.hf], [x2, paid2, second.hf]].map(r => r.map(format)));

// The hedge sells whole XLM at the recorded top bid. Refuse to extrapolate beyond that level.
const [[bid, size]] = dealer.bids;
assert(dealer.status === 'TRADING' && Number(dealer.lot) === 1);
const price = parse7(bid), tick = parse7(dealer.tick);
const scale = 100_000n, net = scale - BigInt(earlierModel.takerBps * 10); // 9.5 bps
const lots = ceil(v.payoff * scale, price * net);
assert(lots * units <= parse7(size) && lots * price >= parse7(dealer.min));
const pnl = p => Number(lots * p * net - v.payoff * scale) / 1e12;
assert(pnl(price) >= 0 && (lots - 1n) * price * net < v.payoff * scale);
const payout = lots * units;
const clear = loan(m, assets, b, 0n);
assert(clear.after(whole).passes && clear.after(payout).passes);
const classicFee = BigInt(median(chargedStroops.repay) + median(chargedStroops.withdraw_collateral)) +
  BigInt(pricing.classicFeeStroops);
const guardFee = BigInt(stroops);
const route = (left, fee) => ({fee, left, cost: v.collateral - left + fee, net: left - fee});
const self = route(clear.after(whole).left, classicFee);
const staged = route(second.left, 2n * classicFee);
const rfqModel = route(clear.after(payout).left, guardFee);
console.table([self, staged, rfqModel].map((r, i) => ({route: ['Self', 'Staged', 'Dealer model'][i],
  fee: format(r.fee), inBlend: format(r.left), cost: format(r.cost), netXLM: format(r.net)})));
console.log('Minimum whole payout', String(lots), '· gross USDC', format(lots * price),
  '· net less payoff [tick down / base / tick up]', [price - tick, price, price + tick].map(p => pnl(p).toFixed(8)));
for (const r of [self, staged]) {
  const ceiling = r.cost - guardFee; // An upper bound even before share rounding.
  assert(ceiling * price * net < v.payoff * units * scale);
  console.log('Borrower ceiling', format(ceiling), 'XLM · premium', format(rfqModel.cost - r.cost),
    'XLM ≈', (Number(rfqModel.cost - r.cost) / Number(whole) * Number(v.payoff) / 1e7).toFixed(5), 'USDC');
}

// One-minute delay at the observed marginal annual rate, no assumption of a guaranteed fill.
const {data: u, config: cfg} = m.U;
const util = ceil(ceil(BigInt(u.d_supply) * D, rate) * units,
  BigInt(u.b_supply) * BigInt(u.b_rate) / rate);
assert(util > cfg.util && util <= 9_500_000n);
const excess = ceil((util - BigInt(cfg.util)) * units, 9_500_000n - BigInt(cfg.util));
const apr = ceil((BigInt(cfg.r_base + cfg.r_one) + ceil(excess * BigInt(cfg.r_two), units)) *
  BigInt(u.ir_mod), units);
const later = ceil(D * (rate + ceil((60n * rate / 31536000n) * apr, units)), rate);
console.log('Extra USDC for 60 s without payments', format(ceil(later * d, rate) - v.payoff));

const h = events.fixedV21;
assert.equal(h.afterOnly + h.beforeOnly + h.both, h.matchedRepayTx);
assert.equal(h.matchedRepayTx + h.unmatched, h.repayTx);
assert.equal(events.endExclusive - events.startInclusive, 90_000);
console.log('Historical repayment transactions', h.repayTx, '· ±5 minutes', h.matchedRepayTx,
  '· later', h.afterOnly + h.both, '· earlier', h.beforeOnly + h.both, '· both', h.both);
earlierModel.sizesUSDC.forEach((amount, i) => {
  const gaps = earlierModel.windows.map(w => Number(w.grossUSDC[i]) * (1 - earlierModel.takerBps / 1e4) - amount);
  console.log(amount, 'USDC · positive windows', gaps.filter(g => g > 0).length,
    '/', gaps.length, '· median USDC', median(gaps).toFixed(2));
});
