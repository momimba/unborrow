![UNBORROW — Close your loan without upfront USDC](docs/assets/unborrow.svg)

# Unborrow: Close your loan without upfront USDC

Dealers compete to repay a borrower’s USDC debt for an agreed collateral payout. One atomic settlement clears debt; the borrower keeps the rest in the pool.

Built on Stellar Testnet. New RFQs use Blend V2.1.

[![CI](https://github.com/momimba/unborrow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/momimba/unborrow/actions/workflows/ci.yml)

[Open Unborrow](https://unborrow.vercel.app/) | [Demo video (1:43)](https://youtu.be/FF4q99o2bSQ) | [Pitch deck (PDF)](docs/pitch-deck.pdf) | [Evidence](#evidence-index) | [How to run](#how-to-run)

<a name="verify-in-60-seconds"></a>

## Verify in 3 steps

No account, wallet or signature needed.

1. **Sandbox (simulation):** [get quotes and compare offers](https://unborrow.vercel.app/sandbox).
2. **Saved Testnet proof.** [Inspect a two-dealer Blend V2.1 close](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive) with zero debt.
3. **Restricted pool (proof only):** [On Ice experiment](https://unborrow.vercel.app/proofs/on-ice), flash loan failed in simulation; dealer-funded close settled.

### Evidence index

<details>
<summary>Evidence by judging criterion</summary>

| [Full Orbit criterion](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail#judging) | Where to check |
| --- | --- |
| Working product (30 points) | [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ), [15 verified RFQs](DEPLOYMENT.md#public-marketplace-rfq) and [local startup](#how-to-run) |
| Innovation (25 points) | [Dealer-funded On Ice close](DEPLOYMENT.md#on-ice), [atomic Guard enforcing signed terms](contracts/close_quote_guard/src/lib.rs) and [offline receipt verification](scripts/check-archives.mjs) |
| Market fit (25 points) | [Mainnet screen, alternatives and economics](docs/market-fit.md) |
| Code quality (20 points) | [Guard checks](https://unborrow.vercel.app/proofs), [archive verifier](scripts/check-archives.mjs) and [tests](tests/) |

</details>

## Problem

A borrower owes 600 USDC against $1,000 of XLM collateral. Withdrawing $600 first would leave $400 backing a $600 loan. The pool blocks that withdrawal.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/exit-routes-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/exit-routes-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/exit-routes.svg#dark">
  <img src="docs/assets/exit-routes.svg" alt="Four exit routes for a Blend loan. Self-repayment needs upfront USDC and can be atomic. Staged repayment takes five transactions in our model and depends on withdrawal capacity, swap liquidity and prices. A flash loan can be atomic with sufficient liquidity and a compatible swap route. Unborrow requires an executable dealer-funded quote and settles atomically after acceptance.">
</picture>

Staging involves intermediate steps and price exposure; flash loans can be atomic and cheaper with suitable liquidity and swaps. A dealer quote fixes payout upfront without relying on the pool’s flash loan. [Compare exit routes](DEPLOYMENT.md#exit-routes).

## How it works

1. **Request offers.** Dealers sign quotes: USDC repayment for XLM payout.
2. **Compare quotes.** Review collateral retained and fees.
3. **Accept and sign.** The borrower signs one atomic settlement.

![Sandbox comparing two demo dealer offers, with Dealer B selected and zero simulated remaining debt](docs/assets/sandbox-demo.png)

*Simulated comparison of two recorded, signed dealer offers from [Blend V2.1 RFQ 15, L6484338](https://unborrow.vercel.app/receipt/1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134?source=saved_archive). Dealer B's winning offer settled on Testnet; the Sandbox sends no transactions. [Signed transaction on Stellar Horizon](https://horizon-testnet.stellar.org/transactions/1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134).*

Live Testnet requires borrower XLM for fees and dealer USDC; quotes are manual. [Wallet and settlement requirements](DEPLOYMENT.md#authorization-and-settlement). [Dealer economics](docs/market-fit.md#bilateral-economics-and-limitations).

## Why a Guard on top of Blend

**Full settlement or all transfers revert.** The non-custodial [Soroban Guard](contracts/close_quote_guard/src/lib.rs) enforces:

- Authorization from both parties; rejects expired, cancelled or reused quotes.
- USDC spend cap and exact XLM payout.
- Zero debt shares before completion, beyond raw co-signed Blend calls.

[Five finalized rejections](evidence/stage2-verification.json) | [Guard tests](contracts/close_quote_guard/src/tests.rs). Failed transactions may still incur a network fee.

## How funds move

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6484077 Dealer 2 sent 100.5 USDC and received 0.4999602 USDC back plus 250.1234567 XLM. The borrower kept 34.8776371 XLM in Blend and paid a separate 0.0511073 XLM network fee.">
</picture>

[Blend V2.1 at L6484077](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive). Dealer 2 asked for 250.1234567 XLM, 2 XLM less than Dealer 1. [Exact amounts](DEPLOYMENT.md#settlement-amounts).

## Architecture

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2.1. A reader verifies the finalized transaction and displays a receipt.">
</picture>

Next.js Quote Desk; Rust/Soroban Guard; Stellar SDK receipt verification. The desk can go offline, hide or misrank offers, but cannot sign for either party or alter signed terms. [Responsibilities and markets](DEPLOYMENT.md#architecture-and-quote-eligibility).

## Verified Testnet results

**20 controlled Testnet closes** with zero debt and zero debt shares. The [18 historical bundled receipts](DEPLOYMENT.md#receipt-registry) cover 16 Blend V2.1 closes, one Blend V2 Legacy and one On Ice. The filmed V2.1 close and the [30 December test loan at L6524849](docs/evidence/settlement-6524849.md) are separate.

The [15 V2.1 RFQs on 28 December](docs/evidence/rfq-v21.json) each had two executable offers from controlled dealers. Loan sizes ranged from 0.5 to 120 USDC. [Verify both signatures, simulations and the single settlement per RFQ offline](docs/evidence/rfq-2026-12-28/README.md).

| Verified close (receipt) | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 test loan, 30 December (L6524849)](https://unborrow.vercel.app/receipt/80349af5ba0b22cefeba67a66c23b8b31b6f4d38f3ddf4b0b072b118228e2cb9?source=saved_archive) | 100.0000885 | 250.1234567 | 34.8807232 | 0.3871768 |
| [V2.1 two-dealer RFQ, filmed (L6457170)](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive) | 1.00 | 2.45 | 11.18 | 0.152 |
| [V2.1 two-dealer RFQ (L6484077)](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive) | 100.00 | 250.12 | 34.88 | 0.051 |
| [On Ice (L6367102)](https://unborrow.vercel.app/receipt/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930?source=saved_archive) | 100.00 | 250.12 | 34.88 | 0.271 |

[Exact amounts and explorers](DEPLOYMENT.md#comparison-receipts). [Filmed receipt JSON](docs/evidence/receipt-6457170.json); its server archive does not require live RPC. Bundled records support offline verification.

### On Ice summary

[Restricted-pool experiment](DEPLOYMENT.md#on-ice): same-pool flash loan passed simulation before restriction, failed after; dealer-funded close settled on-chain. [Offline settlement summary](DEPLOYMENT.md#restricted-pool-summary).

### Contract IDs

- V2.1: [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC)
- V2 Legacy: [`CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB`](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB)

Same Wasm, separate market instances. [Build and hash verification](DEPLOYMENT.md#verification) | [All Testnet contracts](DEPLOYMENT.md#contract-ids).

## Market Fit

**Exit liquidity for borrowers who lack USDC and cannot free enough collateral upfront.**

The two screened Blend pools held [23.8M USDC in outstanding debt](docs/market-fit.md#blend-mainnet-positions) on 24 December. In adjacent lending markets, [DeFi Saver reported $47M across 1,335 Repay transactions](docs/market-fit.md), including partial repayments.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/market-fit-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/market-fit-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/market-fit.svg#dark">
  <img src="docs/assets/market-fit.svg" alt="Dec 24, 2026 Mainnet screen at L66172327: 66 USDC loans, 10 structurally constrained, 7 passed wallet and signing checks; 24,278.88 USDC candidate debt, 54.32% in one position. Four active V2.1 loans owed 11,075.84 USDC and three On Ice V2 loans owed 13,203.04 USDC. Candidate stock, not validated demand.">
</picture>

[24 December Mainnet screen](docs/market-fit.md), two pools: four active candidates ($11,076 debt), three restricted ($13,203; proof only). None could [raise enough USDC in one initial XLM sale](docs/market-fit/method.md#wallet-plus-withdrawal) at recorded bids. [26 December recheck](docs/market-fit/method.md#26-december-recheck): six candidates, $23,716 debt.

**Five transactions to one:** median screened loan, $566; modeled [$0.48 premium (8.5 bps)](docs/market-fit/sensitivity.md) over staging. Dealers price collateral to cover USDC funding and costs. Expansion: other eligible asset pairs and lending markets. [Dealer break-even model and pilot plan](docs/market-fit.md).

## Research & Evidence

- [Guard Research: Settlement, Compatibility and Recovery](https://github.com/momimba/unborrow-guard-research): Testnet pool-status compatibility, application-level migration, rollback and recovery, backed by 103 verified transaction references. Active `{0,1}` remains a research candidate. [Remaining Marketplace integration steps](docs/guard-active-integration.md).
- [Blend V2.1 Repayment & Exit Analytics](https://github.com/momimba/unborrow-blend-v21-repayment-exit-analytics) | [Interactive dashboard](https://momimba.github.io/unborrow-blend-v21-repayment-exit-analytics/): historical Mainnet repayments, collateral exits and observed funding-gap cases.
- [Dealer Economics & Liquidity Benchmark](https://github.com/momimba/unborrow-dealer-economics): ten Mainnet market snapshots, dealer break-even and route comparisons. Indicative quotes and modeled margins, not executed trades or demand.
- [RWA Exit Feasibility](https://github.com/momimba/unborrow-rwa-exit-feasibility): Blend and Templar market feasibility, collateral liquidity and settlement constraints.

## Scope

Built the Guard, borrower/dealer flows and receipt verification during [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules). [Work log](DEPLOYMENT.md#full-orbit-work).

- **Sandbox:** simulated comparison, no new transactions or receipt.
- **Live desk:** full closes on Blend V2.1 only. Automatic funding is disabled. Deployed Guard does not independently check pool status at execution.
- **Proofs:** controlled Testnet closes; V2.1 mock oracle ([receipt matched archive](DEPLOYMENT.md#production-verification)); isolated On Ice used fixed prices and synthetic backstop, not a live desk feature. External flash liquidity untested.
- **Limits:** no Mainnet deployment, Mainnet signatures or independent audit. Candidate stock is not demand; independent dealer participation, borrower willingness to pay and sustainable margins are unvalidated.

## How to run

Node.js 22.18+, npm, POSIX shell. [Example environment](.env.example) disables funding and live submission. No credentials. For source archives, skip clone and cd.

~~~sh
git clone https://github.com/momimba/unborrow.git
cd unborrow
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open [local Sandbox](http://127.0.0.1:3000/sandbox), click **Get quotes** and choose a dealer. [Local proofs](http://127.0.0.1:3000/proofs) work without a wallet.

For a [Marketplace RFQ](http://127.0.0.1:3000/#quote-desk), connect the borrowing wallet on Stellar Testnet and select **Borrower**. With an empty Blend V2.1 position and pool status 1, select **Open Test Loan**. Enter a second account you control as the USDC recipient. Review the 285 XLM deposit, 100 USDC loan and maximum fee. The example environment allows simulation only. [Account requirements and confirmation](DEPLOYMENT.md#marketplace-test-loan).

The [CI workflow](.github/workflows/ci.yml) runs core and fixture-wallet browser tests, verifies the saved receipts and two-offer evidence offline, checks the app build and types, tests the Rust contract and compares its rebuilt Wasm byte for byte. [All verification commands](DEPLOYMENT.md#local-verification-commands) | [Test records](DEPLOYMENT.md#candidate-checks).

## Next steps

- Interview 10 borrowers; recruit 3 independent dealers. Track executable quotes, acceptance, settlement, borrower cost and dealer net margin.
- Test automated dealer discovery and quoting, additional eligible markets and external flash liquidity.
- Continue validating the next Guard across pool-status transitions, quote cancellation and migration. Obtain independent contract and wallet-signing review before a limited Mainnet pilot.

## Repository map

[App](app/) | [RFQ logic](lib/exit/) | [Guard (Rust)](contracts/close_quote_guard/) | [Tests](tests/)

[Records](records/receipts/) (signed receipts) | [Evidence](evidence/) (supporting proofs and Wasm) | [Review](review/) (local UI fixtures) | [Docs](docs/) (research and pitch)

Unborrow is independent of the Stellar Development Foundation.

## License

Unborrow’s original source code is licensed under [Apache-2.0](LICENSE). Third-party materials (see [notices](public/third-party-notices.txt)) are subject to separate terms.
