# What would make a dealer-funded exit worthwhile?

[Market fit](../market-fit.md) · [Screen and route assumptions](method.md) · [24 December 2026 snapshot](snapshot.json) · [Earlier observations](history.json)

At the captured prices the borrower would pay **4.0508 XLM more than staging**, while the dealer would have just **0.0290 USDC** left before funding and other costs. A better hedge price could change both results. All trades and shocks below are hypothetical. We have no independent dealer quote or Mainnet fill for this loan.

## Borrower cost at the same endpoint

The [median position](method.md#same-loan-same-endpoint) at [L66172327](https://horizon.stellar.org/ledgers/66172327) had 10,034.0100615 XLM in Blend and a payoff of **566.3476283 USDC**. Every route clears the debt and restores any upfront USDC. The borrower pays network fees from the wallet. For each route, `cost = initial XLM in Blend − final XLM in Blend + wallet fee`.

| Route | Final XLM in Blend | Wallet fee (XLM) | Total cost (XLM) |
| --- | ---: | ---: | ---: |
| Self-funded | 5,282.0232194 | 0.0029923 | 4,751.9898344 |
| Staged | 5,282.0232185 | 0.0059846 | 4,751.9928276 |
| Dealer-funded | 5,278.0100615 | 0.0436238 | 4,756.0436238 |

The [Stellar Classic bids](snapshot.json) require 4,751.9868421 XLM to buy the payoff in one sale. Initial withdrawal capacity is 3,359.8370273 XLM, leaving a **1,392.1498148 XLM gap** if the sale relies entirely on withdrawn collateral. For [all seven positions](method.md#wallet-plus-withdrawal), free wallet XLM plus the maximum initial withdrawal still fell short at those bids, even before fees. Other routes may differ.

The dealer-funded premium is **4.0507962 XLM** over staging and **4.0537894 XLM** over self-repayment. At the direct path’s effective rate, `4.0507962 × 566.3476283 / 4751.9868421 ≈ 0.48278 USDC`, about $0.48 or 8.5 bps of debt.

The [fee proxies](method.md#same-loan-same-endpoint) use historical Mainnet charges for the first two routes and the [net L6420845 Testnet fee](../evidence/receipt-6420845.json) for the dealer route. Live offer ranking uses the maximum fee, while this historical comparison estimates the final charge. Run `node docs/market-fit/replay.mjs` from the repository root to reproduce the base case offline.

## Dealer break-even

The [snapshot](snapshot.json) records Binance XLMUSDC update 770857774 at 22:57:52–53 UTC on 24 December, a few seconds after the ledger closed. The best bid was 0.1192 USDC per XLM for 12,949 XLM. Assume immediate access, whole XLM lots, a 5 USDC order minimum and a [9.5 bps taker fee](https://www.binance.com/en/fee/trading). Actual fees, venue access and fills can differ.

For payout `P` in XLM, bid `p` in USDC per XLM, fee fraction `f` and net repayment `D` in USDC, the dealer retains `P × p × (1 − f) − D` before other costs. Blend returns the unused repayment cap. At the recorded bid, the smallest whole payout covering the debt is `ceil(D / (p × (1 − f))) = 4756` XLM. Gross proceeds are 566.9152 USDC.

To match the staged cost the borrower could pay at most `4751.9928276 − 0.0436238 = 4751.9492038` XLM before share rounding. That leaves at most **4,751 whole XLM**. The first table holds the fee at 9.5 bps and varies the bid. Its second payout tests whether the dealer could also meet the borrower’s price.

| Bid (USDC per XLM) | Residual at 4,756 XLM (USDC) | Residual at 4,751 XLM (USDC) |
| ---: | ---: | ---: |
| 0.1191 | −0.44614592 | −1.04108020 |
| **0.1192** | **+0.02900226** | **−0.56643154** |
| 0.1193 | +0.50415044 | −0.09178289 |
| 0.1194 | +0.97929862 | +0.38286577 |

At 0.1194 both sides could gain before other costs, assuming the Stellar path stayed unchanged. That bid is a scenario. The snapshot provides no evidence of a simultaneous fill at that price.

| Assumed trading fee (bps) | Residual at 4,756 XLM and 0.1192 (USDC) |
| ---: | ---: |
| 0 | +0.56757170 |
| 7.125 | +0.16364462 |
| **9.5** | **+0.02900226** |
| 10 | +0.00065650 |

## Funding, transfers and inventory

Each row deducts one hypothetical cost from the base residual. Combine costs by subtracting each once. Funding assumes simple interest on the net payoff at 10% annually, `D × 0.10 × hours / (365 × 24)`. A dealer may need to reserve the full cap for longer.

| Assumption | Cost (USDC) | Residual (USDC) |
| --- | ---: | ---: |
| Fund for 1 hour | 0.006465 | +0.022537 |
| Fund for 6 hours | 0.038791 | −0.009789 |
| Fund for 24 hours | 0.155164 | −0.126161 |
| Fixed transfer cost | 0.050000 | −0.020998 |
| Rebalance at 1 bp of gross proceeds | 0.056692 | −0.027689 |

A one-tick adverse move alone erases the base residual. Inventory risk, rejected trades, settlement delays and the dealer’s required margin remain unpriced.

## Debt size and visible depth

At the same bid and fee, the captured top level supports at most `12949 × 0.1192 × 0.99905 = 1542.05445524` USDC of net proceeds. Price each loan separately. The table uses the same whole-lot ceiling and assumes the entire level is available to that one order.

| Debt (USDC) | Minimum payout at the assumed price (XLM) | Residual (USDC) |
| ---: | ---: | ---: |
| 100 | 840 | +0.03287840 |
| 566.3476283 | 4,756 | +0.02900226 |
| 800 | 6,718 | +0.02485368 |
| 1,500 | 12,596 | +0.01682896 |
| 2,000 | Exceeds this level | Unpriced |

This limit describes one recorded bid. Deeper levels, other venues, repeated fills and concurrent orders require separate pricing. In a [different six-window exercise on 20 December](method.md#historical-check), median gaps after trading fees were −0.52, −3.05 and −3.51 USDC on 800, 5,000 and 12,000 USDC respectively. Only two of 18 gaps were positive, both in the same window.

## Can the borrower still stage repayments?

In the base case the borrower can split debt shares in half and sell collateral twice across **five transactions**. First withdraw XLM, then swap for USDC. Repay and withdraw together in the third transaction, swap again and repay the balance. Health factors after withdrawal and before each repayment are 1.1474221 and 1.5828406.

For the stress case, lower the XLM oracle price and every Classic bid by 30%. Round the oracle price down to seven decimals (0.0833429). Hold USDC prices, bid quantities in USDC, reserve indexes and risk parameters fixed. Initial health falls from 1.5034237 to **1.0523965** and initial withdrawal capacity falls to **499.4760115 XLM**.

The following schedule works under the [integer model](model.mjs). Each percentage refers to original debt shares. Round down the first five allocations and clear all remaining shares in the last repayment. Use each bid’s depth once, updating collateral shares, debt shares, reserve supply and cash after every tranche.

| Share of initial debt | XLM available before withdrawal | XLM sold | USDC repaid | Health before repayment |
| ---: | ---: | ---: | ---: | ---: |
| 7% | 499.4760115 | 475.1964200 | 39.6443340 | 1.0025565 |
| 9% | 691.6969736 | 610.9699555 | 50.9712865 | 1.0091141 |
| 12% | 938.8350816 | 814.6266081 | 67.9617154 | 1.0155187 |
| 17% | 1,268.3525578 | 1,154.0543612 | 96.2790968 | 1.0166599 |
| 22% | 1,735.1689846 | 1,493.4821144 | 124.5964782 | 1.0460987 |
| 33% | 2,339.2843588 | 2,240.2231763 | 186.8947177 | 1.0314943 |

All six withdrawals pass the 1.0000100 minimum health factor and the model’s liquidity and collateral checks. These are **six repayment tranches**. The transaction count depends on batching. This feasible schedule establishes neither a minimum number of tranches nor protection from liquidation. Prices, depth, fees and interest can change between transactions.

<details>
<summary>Reproduce the six tranches offline with Node.js 22.18+ from the repository root</summary>

~~~sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buy, ceil, format, loan, rate } from './docs/market-fit/model.mjs'
const { assets, byPool, example, pricing } =
  JSON.parse(readFileSync('docs/market-fit/snapshot.json', 'utf8'))
const pool = byPool[example.poolIndex]
const index = BigInt(pool.U.data.d_rate)
const initial = BigInt(example.d)
let debt = initial, collateral = BigInt(example.b)
assets.x.price = BigInt(assets.x.price) * 7n / 10n
const sell = buy(pricing.classic.bids.map(([q, n, d]) => [q, BigInt(n) * 7n, BigInt(d) * 10n]))
for (const pct of [7n, 9n, 12n, 17n, 22n, 33n]) {
  const before = loan(pool, assets, collateral, debt)
  const shares = pct === 33n ? debt : initial * pct / 100n
  const usdc = ceil(shares * index, rate)
  const xlm = sell(usdc)
  assert(xlm !== null)
  const after = before.after(xlm)
  assert(after.passes)
  console.log(String(pct), ...[before.headroom, xlm, usdc, after.hf].map(format))
  debt -= usdc * rate / index
  collateral -= after.burn
  pool.X.data.b_supply = BigInt(pool.X.data.b_supply) - after.burn
  pool.cash = BigInt(pool.cash) - xlm
}
assert.equal(debt, 0n)
JS
~~~

</details>
