# How to verify the market evidence

[Market fit](../market-fit.md) | [Frozen inputs and aggregates](snapshot.json) | [Historical counts and prices](history.json)

Run from the repository root with Node.js 22.18+.

- `node docs/market-fit/replay.mjs` checks the original aggregates, share coverage and pricing examples offline. The wallet calculation, 26 December screen and event classification below require additional historical data.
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
4. **Wallet.** Of 66 positions, three belonged to contracts and one lacked an active account. All ten constrained accounts had authorized USDC lines. One could repay, one held a partial balance and eight met the [zero-balance rule](../../lib/exit/position.ts). Seven passed the master-key threshold and covered the [0.0552216 XLM gross fee proxy](../../DEPLOYMENT.md#settlement-amounts). Actual signing ability and outside funding are unknown.

We reran both pools without a size band. Earlier screens of 3/43 and 5/24 had different criteria.

### Wallet plus withdrawal

For each of the seven positions at L66172327, calculate free XLM as `max(0, wallet balance − sponsorship-adjusted minimum reserve − selling liabilities)`. Add the largest initial withdrawal that passes the [model](model.mjs). Price each full USDC payoff independently against a fresh copy of the captured Classic bids, rounding the XLM input up at each level.

The book had enough depth for each loan individually. **0 of 7** could cover the required XLM from the two sources combined, even with no deduction for fees. This additional check used private account rows. It excludes other routes and staged sales.

## 26 December recheck

At [L66197951, 10:33:34 UTC](https://horizon.stellar.org/ledgers/66197951), the same screen again found 66 positions at 64 addresses, 25 single-pair loans, 17 above the health and minimum thresholds and 10 constrained. Seven of the ten had zero USDC, down from eight. Six passed all checks.

| Pool and status | Raw USDC debt shares | Zero USDC among constrained | Passed | Debt of passing positions (USDC) |
| --- | ---: | ---: | ---: | ---: |
| Fixed V2.1, Admin Active (0) | 232,724,297,639,409 | 4 of 6 | 3 | 10,513.1430018 |
| Fixed V2, On Ice (3) | 161,809,695,139 | 3 of 4 | 3 | 13,203.1995723 |
| **Total** | | **7 of 10** | **6** | **23,716.3425741** |

The index flagged both initial account lists as stale. An independent check with refreshed lists at L66198175 reproduced the L66197951 totals. In each pool the debt shares matched the reserve’s entire `d_supply`. The two snapshots overlap and their totals should not be added.

We rechecked all 66 positions and the ten constrained accounts and USDC trustlines at L66198990. Their `lastModifiedLedgerSeq` values were at or before L66197951. We used the reserve indexes and oracle prices at L66197951 and checked pool events for user liquidations between the two snapshots. Repeating the screen after entries change requires archived state.

## Same loan, same endpoint

Rank the **24 December** positions by rounded payoff before pricing, breaking ties by pool then address. The median was 4th of 7, in V2.1. Hold indexes and depth fixed. A minute of delay at the observed rate adds about 0.0000942 USDC to the unpaid debt.

- **Self-funded.** Repay and withdraw together, then restore interest-free upfront cash. [Horizon](https://developers.stellar.org/docs/data/apis/horizon/api-reference/list-strict-receive-payment-paths) returned one direct path at L66172327. Three bid levels reproduced 4,751.9868421 XLM for 566.3476283 USDC, 1.013 bps above top-of-book input. Withdrawing first would take health from 1.5034 to 0.7914.
- **Staged.** Split debt shares equally. Withdraw, swap, repay and withdraw together, swap again, then repay. Use depth once. Post-withdrawal health was 1.1474 and 1.5828. Rounding adds 0.0000001 USDC.
- **Fees.** Median charges from four historical Mainnet repayments and four withdrawals plus the Classic median sum to 0.0029923 XLM per cycle. Staging uses two cycles. Use the [net V2 Testnet fee](../evidence/receipt-6420845.json) of 0.0436238 XLM for the Guard. All fees are estimates.
- **Dealer.** [Binance XLMUSDC](https://api.binance.com/api/v3/depth?symbol=XLMUSDC&limit=100), update 770857774 at 22:57:52–53 UTC, showed 12,949 XLM bid at 0.1192. Minimum [whole-lot](https://api.binance.com/api/v3/exchangeInfo?symbol=XLMUSDC) payout at [9.5 bps](https://www.binance.com/en/fee/trading) gives `4,756 × 0.1192 × 0.99905 − 566.3476283 = +0.02900226 USDC`. Count net repayment once. Unused cap returns to the dealer. Funding, transfers and rebalancing would reduce this result. A bid of 0.1191 gives −0.44614592 USDC. Access and fills are unverified.
- **Borrower.** Subtract the Guard fee from each alternative’s total cost. The payout ceilings are 4,751.9462 XLM against self-repayment and 4,751.9492 against staging. Even a dealer using the same Stellar path needs 4,751.9868 XLM before fees. Better bids or lower costs could change the result. No complete flash exit was priced.

## Historical check

[15 Dec 04:14:23](https://horizon.stellar.org/ledgers/66003353) to [20 Dec 09:15:34 UTC](https://horizon.stellar.org/ledgers/66093352), 2026. The original [getEvents](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents) scan used ten adjacent windows of up to 9,500 ledgers in `[66003353, 66093353)`, limit 300 each. Filter both pool IDs for successful contract events with topics `[repay, USDC, *]` or `[withdraw_collateral, XLM, *]` using the asset IDs in the snapshot. All pages were below the limit. Repeating this query requires an RPC retaining that range.

For Fixed V2.1 the [original counts](history.json) were **263 USDC `repay` events in 263 transactions at 13 addresses** and 58 XLM collateral withdrawals. Match by position address within ±300 seconds across page boundaries. Four events had only an earlier withdrawal, five only a later one and two had both. Counting each `repay` once yields **11 matched events, 13 withdrawals, 14 pairs and four addresses**. None shared a transaction. Timing alone cannot establish a full close.

### Classifying repay events

On 26 December 2026 we checked two fixed ranges on `rpc.mainnet.stellar.gateway.fm`. The table uses **inclusive** ledgers. Pass the last ledger plus one as `endLedger`. Use the same page size and limit as above, restricting the filter to Fixed V2.1 and adding `[flash_loan, USDC, *, *]`. All 12 pages were below the limit and each `repay` was in a distinct successful transaction.

| Ledger range | `repay` | With flash loan | Reduced prior debt | Full XLM/USDC closes | XLM withdrawals | `repay` within ±300 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [66079353](https://horizon.stellar.org/ledgers/66079353)–66093352 (14,000 ledgers) | 52 | 51 | 1 | 0 | 0 | 0 |
| [66107952](https://horizon.stellar.org/ledgers/66107952)–[66197951](https://horizon.stellar.org/ledgers/66197951) (90,000 ledgers) | 71 | 67 | 4 | 1 | 13 | 3 |

1. Match a USDC `flash_loan` by pool, transaction hash and position address. Cross-check the events in [getTransaction](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction) metadata.
2. In `resultMetaXdr`, find the `Positions` entry for the same pool and address. Compare USDC shares in `liabilities[1]` before (`ledgerEntryState`) and after (`ledgerEntryUpdated`). A position created in the transaction (`ledgerEntryCreated`) had no prior debt. Count a repayment of existing debt only when positive starting shares decreased.
3. Within those repayments, count a **full XLM/USDC close** only if the starting position had XLM as its sole collateral (index 0), USDC as its sole debt (index 1) and an empty supply map. The final liabilities map must be empty. Collateral may remain in Blend.

- **19 Dec 13:48:51 to 20 Dec 09:15:34 UTC.** All 51 flash-loan transactions started and ended with zero USDC debt. The remaining repayment was partial.
- **21 Dec 05:32:24 to 26 Dec 10:33:34 UTC.** The 71 events spanned 11 addresses. Of 67 flash-loan transactions, 65 had zero USDC debt before and after, and two created positions that ended debt-free. Four repayments at three addresses reduced existing debt. Three were partial and one fully cleared a single-pair loan. Three repayments at two addresses had nearby XLM withdrawals, all in separate transactions.

During the check (11:35:18–11:36:08 UTC), [getHealth](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getHealth) showed the retained range moving from L66077732–L66198691 to L66077742–L66198701. Only the last two complete windows of the original ten were still available. The other **211 events remain unclassified**. Neither sample provides a close rate for the full scan.

### Earlier pricing check

The [20 Dec model](history.json) valued whole lots of each swap’s XLM input at observed bids and gave no credit for dust. At 9.5 bps only 2 of 18 gaps were positive, both in one pricing window. Median gaps across six windows were **−0.52, −3.05 and −3.51 USDC** for 800, 5,000 and 12,000 USDC respectively, before funding or borrower savings.
