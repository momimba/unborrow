# Unborrow market fit

## Liquidity to exit a loan, not another way to borrow.

Blend can limit how much collateral a borrower can withdraw before repaying a loan. On Stellar Testnet a borrower sends a request for quotes (RFQ), chooses a dealer and signs. The dealer repays USDC for an agreed XLM payout. One atomic settlement removes the need to source USDC upfront or manage intermediate sales and repayments.

[DeFi Saver reported $47M across 1,335 Repay transactions](https://blog.defisaver.com/defi-saver-newsletter-november/) since 1 October in its 12 November 2026 report. The category includes [partial repayments](https://help.defisaver.com/features/boost-and-repay). Its [25 bps fee](https://help.defisaver.com/general/what-is-defi-saver/defi-saver-fees) applies to the amount swapped between uncorrelated assets. Neither measure establishes Unborrow’s market size or borrowers’ willingness to pay.

[Curve’s StableSwap on Stellar](https://stellar.org/press/curve-brings-onchain-liquidity-infrastructure-to-the-stellar-network-in-its-first-native-non-evm-integration) is designed for similarly priced assets and could complement lending exits. We have not verified an XLM/USDC route. [Real-world assets](https://www.redstone.finance/research/next-phase-rwa-stellar-2026/) are a roadmap item subject to issuer permissions.

## Blend Mainnet positions

On 24 December 2026 we screened **66 positions at 64 distinct addresses** in two Blend pools at [L66172327, 22:57:47 UTC](https://horizon.stellar.org/ledgers/66172327). Two addresses had debt in both pools. The two USDC reserves had approximately **23.8M USDC in outstanding debt** at that ledger, calculated from the [snapshot](market-fit/snapshot.json) as `d_supply × d_rate / 10^12 / 10^7` for each reserve. This is the screened pools’ outstanding USDC debt, not Unborrow’s addressable market.

**66 USDC loans → 25 single-pair XLM/USDC → 17 healthy and above the collateral minimum → 10 structurally constrained → 7 passing wallet and signing prerequisites.**

The ten could not withdraw enough collateral in one go to cover the debt at oracle prices. **8 of 10** associated wallets held no USDC, one held a partial balance and one could cover repayment. Outside funds were unknown. Seven passed the signing threshold and fee checks with a zero USDC balance. No Mainnet signatures were requested.

| Mainnet pool at the snapshot | Screening candidates | Debt (USDC) | Share of candidate debt |
| --- | ---: | ---: | ---: |
| Fixed V2.1, Admin Active (0) | 4 | 11,075.84 | 45.62% |
| [Fixed V2](https://github.com/blend-capital/blend-contracts-v2/discussions/64), On Ice (3) | 3 | 13,203.04 | 54.38% |
| **Total** | **7** | **24,278.88** | **100%** |

**One V2 position accounted for 54.32% of all seven positions’ debt.** This concentration limits what the total can tell us about repeat demand.

We priced each position separately at the recorded Stellar Classic bids. **None of the seven** could buy enough USDC to repay in full using [free wallet XLM plus the maximum initial withdrawal](market-fit/method.md#wallet-plus-withdrawal), even before fees. Other venues, outside funds and staged repayments remain possible.

Applying the [screen](market-fit/model.mjs) to the privately retained account rows reproduced the [24 December snapshot](market-fit/snapshot.json) byte for byte. The public [offline replay](market-fit/replay.mjs) checks the original aggregates and pricing example. Independent row-by-row verification requires archived state. The ledger time does not independently date the private file.

On [26 December at L66197951](https://horizon.stellar.org/ledgers/66197951), the [same screen](market-fit/method.md#26-december-recheck) found **6 positions with 23,716.34 USDC outstanding**. Three were in Admin Active V2.1 (10,513.14 USDC) and three in On Ice V2 (13,203.20 USDC). One position no longer passed the zero-USDC rule while its debt remained open. Neither snapshot establishes intent to close or willingness to pay.

## What the Fixed V2.1 events show

The [15–20 December scan](market-fit/method.md#historical-check) counted **263 USDC `repay` events** in 263 transactions across 13 addresses over 5.2 days. Eleven events across four addresses had an XLM collateral withdrawal within ±5 minutes. None shared a transaction with the withdrawal. A flash loan can generate a `repay` event even when the position starts and ends with no USDC debt.

| Mainnet sample (UTC) | `repay` events | With USDC flash loan | Reduced prior USDC debt | Full XLM/USDC closes |
| --- | ---: | ---: | ---: | ---: |
| 19–20 Dec, final two windows of the original scan | 52 | 51 | 1 | 0 |
| 21–26 Dec, separate sample | 71 | 67 | 4 | 1 |

Only the last two original windows were still fully available for the [debt-share check](market-fit/method.md#classifying-repay-events). [Repayment & Exit Analytics](https://github.com/momimba/unborrow-blend-v21-repayment-exit-analytics/blob/37556c14a6daa8606d3f07ab5d463c5cf4a77320/REPORT.md#reconciliation-with-the-earlier-study) later classified the other **211 events** as 189 flash returns, 19 partial repayments and 3 full closes, including 2 single-pair XLM/USDC closes. Of the four repayments of prior debt on 21–26 December, three were partial and one cleared the loan. These events cannot establish demand for dealer quotes.

## Alternatives

| Product | Mechanism | Comparison |
| --- | --- | --- |
| [XOXNO](https://xoxno.com/blog/xoxno-vs-blend-v2-comparison) | Atomic migration from approved Blend pools | The migration route opens a replacement loan. |
| [Untangled Loop](https://docs.untangled.finance/docs/Loop/How-it-works/#close--reduce-positions) | Atomic unwind of a leveraged Blend position using a flash loan and an Aquarius swap | An Unborrow dealer supplies USDC for an agreed XLM payout without a pool flash loan. |
| [Credio](https://docs.crediolabs.ai/docs/Credio%20Agents/intro/) | Risk-triggered Blend exit via [TxB flash loans](https://docs.crediolabs.ai/docs/Credio%20Agents/txb/) | Experimental, not actively maintained. Unborrow is voluntary. |
| [Octarine](https://communityfund.stellar.org/project/octarine-vwl) | Competitive RFQ for instant RWA redemptions | Stellar deployment planned. SCF #44 awarded $129.7k. |
| [Keyring Unwind](https://docs.keyring.network/unwind/secondary-sales) | Buyer repays debt and purchases collateral | RFQs and standing offers for permissioned assets on [Euler](https://docs.keyring.network/unwind/smart-contracts/euler-cluster). |
| [DeFi Saver](https://help.defisaver.com/features/leveraged-create-and-close) / [Aave/CoW](https://governance.aave.com/t/velora-cowswap-integration-analysis/23620) | Swaps, solvers and flash liquidity | Our dealers need no Blend flash loan. |
| [Kamino](https://docs.kamino.com/learn/borrow/managing-a-loan) / [Jupiter Lend](https://developers.jup.ag/docs/lend/advanced/repay-with-collateral-max-withdraw) | Swap collateral to repay | Unborrow pays dealers directly in XLM. |

## Economics and pilot

### Bilateral economics and limitations

The [24 December median loan by payoff](market-fit/method.md#same-loan-same-endpoint) was the fourth of seven, in V2.1. It had 566.3476283 USDC debt and 10,034.01 XLM collateral. The borrower could initially withdraw 3,359.84 XLM. Selling enough collateral in one go required 4,751.99 XLM at the recorded Stellar bids, an **initial withdrawal shortfall of 1,392.15 XLM** before counting wallet funds.

| Route | Upfront USDC | Total modeled cost, XLM | XLM left in Blend |
| --- | ---: | ---: | ---: |
| Self-repayment, then sell XLM to replenish USDC | 566.35 | 4,751.9898 | 5,282.0232 |
| Staged exit, two sales across five transactions | 0 | 4,751.9928 | 5,282.0232 |
| Unborrow, one atomic settlement after quote acceptance | 0 | 4,756.0436 | 5,278.0101 |

The borrower’s cost includes collateral spent and an estimated network fee paid separately from the wallet. The **modeled premium over staging was +4.0508 XLM** (about $0.48 or 8.5 bps of debt) before further dealer costs. The model holds prices and reserve indexes fixed.

Selling a 4,756 XLM payout at the recorded 0.1192 USDC bid would leave the dealer **+0.0290 USDC** after repayment and a 9.5 bps trading fee. A bid one tick lower gives **−0.4461 USDC**. Funding, transfers, inventory risk, rebalancing and the dealer’s required margin remain uncovered. At the recorded bid, no whole-lot payout both matched the staged cost and covered repayment after the assumed trading fee. In the [better-price scenario](market-fit/sensitivity.md#dealer-break-even), a new quote at 4,751 XLM and 0.1194 USDC/XLM would save the borrower 0.9492 XLM versus staging and leave the dealer 0.3829 USDC before other costs. This is a hypothetical re-quote, not a simultaneous fill.

The [sensitivity analysis](market-fit/sensitivity.md) varies price, fees, funding, size and depth. Even after a hypothetical 30% XLM price drop, the model permits staging in six repayment tranches. The question is whether borrowers will pay a premium to agree on terms upfront and avoid the intermediate execution risk. No Mainnet trade or avoided liquidation was observed.

### What the Testnet evidence covers

The [15 new Blend V2.1 RFQs](evidence/rfq-v21.json) each had two executable offers from controlled dealers. All 15 settled with zero debt. The [receipts](../DEPLOYMENT.md#receipt-registry) verify the winning transactions. The competing prices are test inputs.

The [public Testnet desk](../DEPLOYMENT.md#authorization-and-settlement) accepts eligible, self-funded wallets on its pinned active pools. Sandbox uses demo offers and sends no transactions. Automatic funding is disabled.

In the [isolated Testnet On Ice proof](../DEPLOYMENT.md#on-ice), one pool changed from Admin Active to On Ice at L6367100. In simulation the same 100.5 USDC flash loan from that pool succeeded before the change and failed afterward (error 1206). A dealer-funded close settled on-chain at **L6367102**. The test used fixed prices and a synthetic backstop. The desk excludes this pool and the test did not cover other liquidity sources.

### Pilot measures

Independent dealer participation, paid demand and sustainable margins remain unvalidated. Initial pilot targets are 10 borrower interviews and 3 independent dealers willing to quote. Interviews and indicative quotes would provide qualitative evidence only. A pilot would measure four outcomes.

1. Share of eligible RFQs with [executable quotes](https://forum.cow.fi/t/consistency-metric-v2/3474) from at least two independent dealers.
2. Quote acceptance rate.
3. Accepted-to-settled rate, counting expiries as failures.
4. Total borrower cost versus the best available alternative at the same time, in comparable units under identical assumptions.

Dealers would need to supply executable payout, size, expiry and actual funding, execution and rebalancing costs to estimate margins. Compare those quotes with same-time staged repayment costs and independently elicited borrower willingness to pay. Settlement records alone cannot establish dealer profit. Unborrow does not collect a protocol fee in the current Testnet settlement. A transparent fee on successful closes is a revenue hypothesis to test only after sustainable dealer margins are demonstrated.

[Methodology and snapshot](market-fit/method.md)
