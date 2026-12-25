# How to verify the market evidence

[Market fit](../market-fit.md) | [Frozen inputs and aggregates](snapshot.json) | [Historical counts and prices](history.json)

Run from the repository root with Node.js 22.18+.

- `node docs/market-fit/replay.mjs` checks aggregate arithmetic, share coverage and the pricing examples offline.
- `node docs/market-fit/scan.mjs` repeats the [read-only queries](scan.mjs) at a **new ledger** with the locked dependencies installed. No wallet or API key is required. Rechecking historical address counts requires archived state because the public data omit account rows.

## One screen for both pools

[Stellar Mainnet L66172327](https://horizon.stellar.org/ledgers/66172327) closed on 24 Dec 2026 at 22:57:47 UTC. Count each address with USDC debt once per pool. Two addresses overlapped, leaving 64 distinct addresses overall. No candidate address repeated.

| Screen | [Fixed V2](https://stellar.expert/explorer/public/contract/CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD) | [Fixed V2.1](https://stellar.expert/explorer/public/contract/CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO) |
| --- | ---: | ---: |
| Pool status | 3 On Ice | 0 Admin Active |
| Positions with USDC debt | 43 | 23 |
| Single pair | 15 | 10 |
| Healthy and above minimum | 7 | 10 |
| Withdrawal constrained | 4 | 6 |
| Pass wallet checks | **3** | **4** |
| Debt in passing positions, USDC | **13,203.04** | **11,075.84** |

- **Fixed V2** `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD`
- **Fixed V2.1** `CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO`

1. **Coverage.** Discover accounts via Stellar Index. The [snapshot](snapshot.json) includes exact queries. Align [ledger entries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries), projected reserves and oracle reads. Raw USDC shares matched each reserve’s entire `d_supply` (161,809,695,139 and 232,722,438,921,834).
2. **Structure.** Require a G account, only XLM collateral and USDC debt, no other supply, enabled reserves and no user liquidation auction (0/66 active). Both [pool statuses](https://github.com/blend-capital/blend-contracts-v2/blob/c19abee5b9be4f49e0cda9057e87d343e5dcc095/pool/src/pool/pool.rs#L71-L82) permit repayment and withdrawal. Exclude eight positions below the five-unit effective collateral minimum.
3. **Withdrawal.** The shared [oracle](https://stellar.expert/explorer/public/contract/CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS) returned $0.1190613 per XLM and $0.9996904 per USDC at 22:55 UTC. [Round](model.mjs) collateral down, debt and burned collateral shares up. Require initial [health](https://github.com/blend-capital/blend-contracts-v2/blob/c19abee5b9be4f49e0cda9057e87d343e5dcc095/pool/src/pool/health_factor.rs#L29-L110) ≥ 1.0000100 (factors 0.75/0.95). Withdrawing XLM worth the payoff at oracle prices must fail a [health or minimum check](https://github.com/blend-capital/blend-contracts-v2/blob/c19abee5b9be4f49e0cda9057e87d343e5dcc095/pool/src/pool/submit.rs#L164-L196) before repayment and fit afterward with collateral left, sufficient pool XLM and utilization below 100%.
4. **Wallet.** Of 66 positions, three belonged to contracts and one lacked an active account. All ten constrained accounts had authorized USDC lines. One could repay, one held a partial balance and eight met the [zero-balance rule](../../lib/exit/position.ts). Seven passed the master-key threshold and covered the [0.0552216 XLM gross fee proxy](../../DEPLOYMENT.md#settlement-amounts). Deduct selling liabilities and sponsorship-adjusted reserves. At individual Classic bid depth all seven remained constrained, with insufficient free XLM for the swap. Actual signing ability and outside funding are unknown.

We reran both pools without a size band. Earlier screens of 3/43 and 5/24 had different criteria.

## Same loan, same endpoint

Rank by rounded payoff before pricing, breaking ties by pool then address. The lower median was 4th of 7, in V2.1. Hold indexes and depth fixed. A minute of delay at the observed rate adds about 0.0000942 USDC to the unpaid debt.

- **Self-funded.** Repay and withdraw together, then restore interest-free upfront cash. [Horizon](https://developers.stellar.org/docs/data/apis/horizon/api-reference/list-strict-receive-payment-paths) returned one direct path at L66172327. Three bid levels reproduced 4,751.9868421 XLM for 566.3476283 USDC, 1.013 bps above top-of-book input. Withdrawing first would take health from 1.5034 to 0.7914.
- **Staged.** Split debt shares equally. Withdraw, swap, repay and withdraw together, swap again, then repay. Use depth once. Post-withdrawal health was 1.1474 and 1.5828. Rounding adds 0.0000001 USDC.
- **Fees.** Median charges from four historical Mainnet repayments and four withdrawals plus the Classic median sum to 0.0029923 XLM per cycle. Staging uses two cycles. Use the [net V2 Testnet fee](../evidence/receipt-6420845.json) of 0.0436238 XLM for the Guard. All fees are estimates.
- **Dealer.** [Binance XLMUSDC](https://api.binance.com/api/v3/depth?symbol=XLMUSDC&limit=100), update 770857774 at 22:57:52–53 UTC, showed 12,949 XLM bid at 0.1192. Minimum [whole-lot](https://api.binance.com/api/v3/exchangeInfo?symbol=XLMUSDC) payout at [9.5 bps](https://www.binance.com/en/fee/trading) gives `4,756 × 0.1192 × 0.99905 − 566.3476283 = +0.02900226 USDC`. Count net repayment once. Unused cap returns to the dealer. Funding, transfers and rebalancing would reduce this result. A bid of 0.1191 gives −0.44614592 USDC. Access and fills are unverified.
- **Borrower.** Subtract the Guard fee from each alternative’s total cost. The payout ceilings are 4,751.9462 XLM against self-repayment and 4,751.9492 against staging. Even a dealer using the same Stellar path needs 4,751.9868 XLM before fees. Better bids or lower costs could change the result. No complete flash exit was priced.

## Historical check

[15 Dec 04:14:23](https://horizon.stellar.org/ledgers/66003353) to [20 Dec 09:15:34 UTC](https://horizon.stellar.org/ledgers/66093352), 2026. The original [getEvents](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents) scan used ten adjacent windows of up to 9,500 ledgers in `[66003353, 66093353)`, limit 300 each. Filter both pool IDs for successful contract events with topics `[repay, USDC, *]` or `[withdraw_collateral, XLM, *]` using the asset IDs in the snapshot. All pages were below the limit. Repeating this query requires an RPC retaining that range.

For V2.1, repayment amounts, times and ledgers matched the original sample. Join 263 repayments in 263 transactions to 58 withdrawals by position address within ±300 seconds. Four repayments had only an earlier withdrawal, five only a later one and two had both. Counting each repayment once yields **11 repayments, 13 withdrawals, 14 pairs and four addresses**. Zero shared a transaction. The 13 repaying addresses are a separate denominator.

The [20 Dec model](history.json) valued whole lots of each swap’s XLM input at observed bids and gave no credit for dust. At 9.5 bps only 2 of 18 gaps were positive, both in one pricing window. Median gaps across six windows were **−0.52, −3.05 and −3.51 USDC** for 800, 5,000 and 12,000 USDC respectively, before funding or borrower savings.
