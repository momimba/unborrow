# Unborrow market fit

## Liquidity to exit a loan, not another way to borrow.

Blend can block withdrawals until a borrower repays. On Testnet a borrower sends a request for quotes (RFQ), chooses a dealer and signs. The dealer repays USDC for an agreed XLM payout.

[DeFi Saver reported $47M across 1,335 Repay transactions](https://blog.defisaver.com/defi-saver-newsletter-november/) from 1 October through its 12 November 2026 report. This volume includes partial repayments. Its [25 bps fee](https://help.defisaver.com/general/what-is-defi-saver/defi-saver-fees) applies to the amount swapped between uncorrelated assets.

[Curve’s StableSwap on Stellar](https://stellar.org/press/curve-brings-onchain-liquidity-infrastructure-to-the-stellar-network-in-its-first-native-non-evm-integration) is designed for similarly priced assets and could complement lending exits. We have not verified an XLM/USDC route. [Real-world assets](https://www.redstone.finance/research/next-phase-rwa-stellar-2026/) are a roadmap item subject to issuer permissions.

## Blend Mainnet on 24 December 2026

We screened **64 addresses** at [L66172327, 22:57:47 UTC](https://horizon.stellar.org/ledgers/66172327).

**66 USDC loans → 25 single-pair XLM/USDC → 17 healthy and above the collateral minimum → 10 structurally constrained → 7 passing wallet and signing prerequisites.**

The ten could not withdraw enough XLM in one step. **8 of 10** held no USDC in the observed wallet. Outside funds were unknown. No Mainnet signatures were requested.

Seven positions owed **24,278.88 USDC**. Three in [Fixed V2](https://github.com/blend-capital/blend-contracts-v2/discussions/64) (On Ice) owed **13,203.04 USDC** and four in active Fixed V2.1 owed **11,075.84 USDC**. **One V2 loan** accounted for [about 54.32%](market-fit/snapshot.json) of screened debt, almost the entire **54.38%** legacy share. All four V2.1 loans combined accounted for only 45.62%.

[Over 5.2 days](market-fit/method.md#historical-check), 13 V2.1 addresses made 263 repayments. Eleven repayments across four addresses had an XLM withdrawal within ±5 minutes. None shared a transaction. Timing alone cannot establish a full close.

## Alternatives

| Product | Mechanism | Comparison |
| --- | --- | --- |
| [XOXNO](https://xoxno.com/blog/xoxno-vs-blend-v2-comparison) | Atomic migration from approved Blend pools | The migration route opens a replacement loan, rather than extinguishing the debt. |
| [Credio](https://docs.crediolabs.ai/docs/Credio%20Agents/intro/) | Risk-triggered Blend exit via [TxB flash loans](https://docs.crediolabs.ai/docs/Credio%20Agents/txb/) | Experimental, not actively maintained. Unborrow is voluntary. |
| [Octarine](https://communityfund.stellar.org/project/octarine-vwl) | Competitive RFQ for instant RWA redemptions | Stellar deployment planned. SCF #44 awarded $129.7k. |
| [Keyring Unwind](https://docs.keyring.network/unwind/secondary-sales) | Buyer repays debt and purchases collateral | RFQs and standing offers for permissioned assets on [Euler](https://docs.keyring.network/unwind/smart-contracts/euler-cluster). |
| [DeFi Saver](https://help.defisaver.com/features/leveraged-create-and-close) / [Aave/CoW](https://governance.aave.com/t/velora-cowswap-integration-analysis/23620) | Swaps, solvers and flash liquidity | Our dealers need no Blend flash loan. |
| [Kamino](https://docs.kamino.com/learn/borrow/managing-a-loan) / [Jupiter Lend](https://developers.jup.ag/docs/lend/advanced/repay-with-collateral-max-withdraw) | Swap collateral to repay | Unborrow pays dealers directly in XLM. |

## Economics and pilot

The [median loan](market-fit/method.md#same-loan-same-endpoint) had 566.35 USDC debt and 10,034.01 XLM collateral. Only 3,359.84 XLM was withdrawable. Repayment required 4,751.99 XLM.

| Route | Upfront USDC | Total modeled cost, XLM | XLM left in Blend |
| --- | ---: | ---: | ---: |
| Self-repayment | 566.35 | 4,751.990 | 5,282.023 |
| Staged exit, two sales / five transactions | 0 | 4,751.993 | 5,282.023 |
| Unborrow, one atomic settlement after quote acceptance | 0 | 4,756.044 | 5,278.010 |

**No shared price savings.** With fixed prices and a static order book, assuming a 9.5 bps CEX taker fee, Unborrow cost **4.05 XLM more than staging** (about $0.48 or 8.5 bps of debt) before inventory, funding, rebalancing, risk and dealer margin. This modeled premium is neither a quote nor a tariff.

[18 controlled Testnet closes](../DEPLOYMENT.md#receipt-registry) include 16 V2 (one [two-dealer example](../DEPLOYMENT.md#v2-rfq)), one [isolated On Ice rehearsal](../DEPLOYMENT.md#on-ice) and one [single-dealer V2.1 close](../DEPLOYMENT.md#blend-v21). Demand remains unvalidated.

A pilot would measure four outcomes.

1. Share of eligible RFQs with [executable quotes](https://forum.cow.fi/t/consistency-metric-v2/3474) from at least two independent dealers.
2. Quote acceptance rate.
3. Accepted-to-settled rate, counting expiries as failures.
4. Total borrower cost versus the best available alternative at the same time, in comparable units under identical assumptions.

Dealer margin is self-reported and unobservable on-chain.

[Methodology and snapshot](market-fit/method.md)
