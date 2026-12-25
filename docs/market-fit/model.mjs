// Amounts and prices use 7 decimals, reserve indexes use 12. Positive integer arithmetic only.
import assert from 'node:assert/strict';
export const units = 10_000_000n;
export const rate = 1_000_000_000_000n;
export const ceil = (n, d) => (n + d - 1n) / d;
export function format(n) {
  const magnitude = n < 0n ? -n : n;
  return (n < 0n ? '-' : '') + String(magnitude / units) + '.' +
    String(magnitude % units).padStart(7, '0');
}
export function parse7(value) {
  assert(/^\d+(?:\.\d{1,7}0*)?$/.test(value), 'Unsupported precision');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * units + BigInt(fraction.padEnd(7, '0').slice(0, 7));
}
export const threshold = 10_000_100n;
export const feeBudget = 552_216n; // Gross debit at Testnet L6420845 as a fee allowance only.
const sum = (rows, key) => rows.reduce((a, r) => a + r[key], 0n);
const unique = rows => new Set(rows.map(r => r.who)).size;

export function loan(market, assets, b, d) {
  const {X, U, cash, config} = market;
  const B = BigInt(X.data.b_rate), D = BigInt(U.data.d_rate);
  const px = BigInt(assets.x.price), pu = BigInt(assets.u.price);
  const cf = BigInt(X.config.c_factor), lf = BigInt(U.config.l_factor);
  const collateral = b * B / rate, payoff = ceil(d * D, rate);
  const need = ceil(payoff * pu, px);
  const liability = ceil(ceil(payoff * units, lf) * pu, units);
  const borrowed = ceil(BigInt(X.data.d_supply) * BigInt(X.data.d_rate), rate);
  function after(amount) {
    const burn = ceil(amount * rate, B);
    const left = (b - burn) * B / rate;
    const supplied = (BigInt(X.data.b_supply) - burn) * B / rate;
    const liquid = burn <= b && amount <= BigInt(cash) &&
      (borrowed === 0n || borrowed * units <= supplied * (units - 1n));
    const effective = left * cf / units * px / units;
    const hf = liability ? effective * units / liability : null;
    const passes = liquid && (hf === null ||
      (hf >= threshold && effective >= BigInt(config.min_collateral)));
    return {burn, left, liquid, effective, hf, passes};
  }
  let lo = 0n, hi = collateral;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (after(mid).passes) lo = mid;
    else hi = mid - 1n;
  }
  return {collateral, payoff, need, headroom: lo, initial: after(0n), direct: after(need), after};
}

// A Classic bid's amount is USDC. Consume depth once across successive strict receives.
export function buy(bids) {
  const depth = bids.map(([quantity, n, d]) => [parse7(quantity), BigInt(n), BigInt(d)]);
  return amount => {
    let remaining = amount, xlm = 0n;
    for (const level of depth) {
      const [available, n, d] = level;
      const take = remaining < available ? remaining : available;
      xlm += ceil(take * d, n);
      level[0] -= take;
      remaining -= take;
      if (!remaining) return xlm;
    }
    return null;
  };
}

export function screen(markets, assets, bids) {
  const all = [], selected = [];
  const byPool = markets.map(({market, discoveryInfo, positions}, i) => {
    const {X, U} = market;
    const one = (map, index) => Object.keys(map).length === 1 && map[index] > 0n;
    const audit = positions.map(p => {
      const d = p.liabilities[U.config.index], b = p.collateral[X.config.index];
      const row = {who: p.who, poolIndex: i, d, b, auction: p.auction,
        account: p.who.startsWith('G'), checked: p.usdcFree != null};
      row.pair = row.account && one(p.liabilities, U.config.index) &&
        one(p.collateral, X.config.index) && !Object.keys(p.supply).length;
      if (!row.pair) return row;
      const v = loan(market, assets, b, d);
      Object.assign(row, {payoff: v.payoff, healthy: v.initial.passes,
        empty: p.balance === 0n && p.usdcFree === 0n,
        funded: p.usdcFree != null && p.usdcFree >= v.payoff});
      row.belowThreshold = v.initial.hf < threshold;
      row.belowMinimum = v.initial.effective < BigInt(market.config.min_collateral);
      row.sound = row.healthy && !p.auction;
      row.blocked = row.sound && v.direct.liquid && v.direct.left > 0n && !v.direct.passes;
      row.signable = row.blocked && p.canSign;
      row.fee = row.signable && p.xlmFree >= feeBudget;
      row.selected = row.fee && row.empty;
      if (bids && row.selected) {
        const cost = buy(bids)(v.payoff);
        row.priced = cost !== null;
        row.depthConfirmed = row.priced && cost > v.headroom && v.after(cost).liquid &&
          v.after(cost).left > 0n && p.xlmFree < cost + feeBudget;
      }
      row.freeXlmCoversMark = p.xlmFree >= v.need + feeBudget;
      return row;
    });
    const count = test => audit.filter(test).length;
    const candidates = audit.filter(r => r.selected);
    all.push(...audit);
    selected.push(...candidates);
    const observed = sum(audit, 'd');
    assert(observed <= BigInt(U.data.d_supply) && unique(audit) === audit.length);
    return {...market, discoveryInfo, review: {positions: audit.length, dShares: observed,
      missingShares: BigInt(U.data.d_supply) - observed, allAuctions: count(r => r.auction),
      gAccounts: count(r => r.account), authorizedBalances: count(r => r.checked),
      singlePair: count(r => r.pair), belowThreshold: count(r => r.belowThreshold),
      belowMinimum: count(r => r.belowMinimum),
      healthyNoAuction: count(r => r.sound), blocked: count(r => r.blocked),
      blockedWithLine: count(r => r.blocked && r.checked), blockedFullyFunded: count(r => r.blocked && r.funded),
      blockedZero: count(r => r.blocked && r.empty), zeroWithSigner: count(r => r.empty && r.signable),
      candidates: candidates.length, debt: sum(candidates, 'payoff'),
      candidatesWithFreeXlmAtMark: candidates.filter(r => r.freeXlmCoversMark).length,
      pricedIndividually: count(r => r.priced), depthConfirmed: count(r => r.depthConfirmed)}};
  });
  const blocked = all.filter(r => r.blocked);
  const summary = {positions: all.length, addresses: unique(all),
    blocked: blocked.length, blockedAddresses: unique(blocked), blockedDebt: sum(blocked, 'payoff'),
    feeAllowance: feeBudget, candidates: selected.length, borrowers: unique(selected), debt: sum(selected, 'payoff')};
  // Predetermined lower median by rounded payoff, then pool and address. No book data used.
  selected.sort((a,b) => a.payoff === b.payoff ? a.poolIndex - b.poolIndex ||
    (a.who < b.who ? -1 : 1) : a.payoff < b.payoff ? -1 : 1);
  const rank = Math.ceil(selected.length / 2);
  if (!rank) return {byPool, summary};
  summary.largestShareBps = Number(selected.at(-1).payoff * 10_000n / summary.debt);
  const {poolIndex, b, d, payoff} = selected[rank - 1];
  return {byPool, summary, example: {rank, poolIndex, b, d, payoff}};
}
