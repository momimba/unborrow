![UNBORROW — Close your loan on your terms](docs/assets/unborrow.svg)

# Unborrow: Close your loan without upfront USDC

Borrowers request competing offers from dealers who repay the loan in USDC for an agreed part of the collateral. One atomic settlement clears the debt; the borrower keeps the rest in the lending pool.

Built on Stellar. Supports Blend V2.1 and V2 (Testnet).

[![CI](https://github.com/momimba/unborrow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/momimba/unborrow/actions/workflows/ci.yml)

[Open Unborrow](https://unborrow.vercel.app/) | [Demo video (1:43)](https://youtu.be/FF4q99o2bSQ) | [Pitch deck (PDF)](docs/pitch-deck.pdf) | [Evidence](#evidence-index) | [How to run](#how-to-run)

## Verify in 60 seconds

No account, wallet or signature required.

1. [Try the Sandbox](https://unborrow.vercel.app/sandbox): select **Get quotes**, compare collateral retained and choose a dealer. Simulated.
2. [Verify a Blend V2.1 close](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive): check **Archive verified** and zero remaining debt.
3. [Explore an isolated restricted-pool proof](https://unborrow.vercel.app/proofs/on-ice): see why the pool's flash loan failed while a dealer-funded exit succeeded.

Optional: [watch the controlled V2.1 Testnet demo (1:43)](https://youtu.be/FF4q99o2bSQ).

### Evidence index

<details>
<summary>Evidence by judging criterion</summary>

| [Full Orbit criterion](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail#judging) | Where to check |
| --- | --- |
| Working product (30 points) | [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ), [public RFQ settlement](DEPLOYMENT.md#public-marketplace-rfq) and [local startup](#how-to-run) |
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

Flash liquidity with a compatible swap can also be atomic and may be cheaper. Unborrow instead lets borrowers agree on the dealer's collateral payout before signing, without requiring the lending pool's flash loan. [Compare exit routes](DEPLOYMENT.md#exit-routes).

## How it works

1. **Request offers.** Dealers quote an XLM payout for repaying the loan with their USDC.
2. **Compare quotes.** Choose how much collateral to keep and review fees.
3. **Accept and sign.** One atomic settlement repays the debt and pays the dealer.

![Sandbox comparing two demo dealer offers, with Dealer B selected and zero simulated remaining debt](docs/assets/sandbox-demo.png)

*Sandbox preview: Dealer B requires less collateral.*

Live Testnet: [eligible self-funded wallets](DEPLOYMENT.md#authorization-and-settlement), manual dealer quotes; automatic funding disabled. Dealers may earn a spread after repayment and costs. [Dealer economics](docs/market-fit.md#bilateral-economics-and-limitations).

## Why a Guard on top of Blend

**Either the full settlement succeeds or all transfers revert.** Blend manages the loan; the [Soroban Guard](contracts/close_quote_guard/src/lib.rs) requires both parties' authorization, rejects expired, cancelled or reused quotes, caps USDC spend, verifies exact XLM payout and requires zero debt shares. Unlike raw co-signed Blend calls, the Guard checks these outcomes before completion. A [failed check](contracts/close_quote_guard/src/tests.rs) may still incur a network fee.

## How funds move

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6420845 Dealer 2 sent 10.05 USDC and received 0.0499371 USDC back plus 25 XLM. The borrower kept 15.0271960 XLM in Blend and paid a separate 0.0436238 XLM network fee.">
</picture>

In this two-dealer V2 close, the winning offer was 25 XLM vs 25.2. The cap bounds repayment; unused USDC returns to the dealer. [Exact amounts](DEPLOYMENT.md#settlement-amounts).

## Architecture

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2 or V2.1. A reader verifies the finalized transaction and displays a receipt.">
</picture>

**Trust model:** the desk can go offline, hide or misrank offers, but cannot sign for either party or alter signed terms. [Responsibilities and markets](DEPLOYMENT.md#architecture-and-quote-eligibility).

## Verified Testnet results

**19 controlled Testnet closes** (18 [bundled](DEPLOYMENT.md#receipt-registry) + one standalone V2.1 demo), all with zero debt and zero debt shares. Rounded amounts; controlled quote inputs, not market prices. [Detailed deployment records](DEPLOYMENT.md).

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 video demo, standalone (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.00 | 2.45 | 11.18 | 0.152 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.00 | 10.04 | 29.96 | 0.111 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.00 | 250.12 | 34.88 | 0.271 |

[Exact amounts and receipts](DEPLOYMENT.md#comparison-receipts).

### On Ice summary

[Restricted-pool experiment](DEPLOYMENT.md#on-ice): the pool's flash loan failed in simulation while restricted; the dealer-funded close succeeded on-chain. Proof only, not a live desk feature. [Offline settlement summary](DEPLOYMENT.md#restricted-pool-summary).

### Contract IDs

V2.1 Guard: [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC) | [V2 RFQ Guard](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB)

[All Testnet contracts](DEPLOYMENT.md#contract-ids).

## Market Fit

**Exit liquidity for collateral-constrained borrowers.** When borrowers cannot withdraw enough collateral to repay in one step and lack USDC, a dealer can fund the close. Agree the payout upfront, settle atomically and keep the remaining collateral, without relying on the lending pool's flash loan.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/market-fit-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/market-fit-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/market-fit.svg#dark">
  <img src="docs/assets/market-fit.svg" alt="Dec 24, 2026 Mainnet screen at L66172327: 66 USDC loans, 10 structurally constrained, 7 passed wallet and signing checks; 24,278.88 USDC candidate debt, 54.32% in one position. Four active V2.1 loans owed 11,075.84 USDC and three On Ice V2 loans owed 13,203.04 USDC. Candidate stock, not validated demand.">
</picture>

Our [24 December Mainnet screen](docs/market-fit.md) identified four active-pool candidates ($11,076 debt) and three restricted-pool candidates ($13,203 debt; separate proof, not live desk). None could [raise enough USDC in one initial XLM sale](docs/market-fit/method.md#wallet-plus-withdrawal) at recorded bids. The screen covers two pools at one ledger.

**Five transactions to one:** the median $566 loan had a modeled [$0.48 premium (8.5 bps)](docs/market-fit/sensitivity.md) over staging for an atomic close, avoiding intermediate execution states. Dealers price the collateral payout to cover USDC funding and costs. The architecture can be extended to other eligible markets. [Dealer break-even model and pilot plan](docs/market-fit.md).

## Scope

Built the Guard, borrower/dealer flows and receipt verification during [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules). [Work log](DEPLOYMENT.md#full-orbit-work).

- **Sandbox:** simulated offers, no transactions or receipt.
- **Live desk:** active pools only; deployed Guard does not independently check pool status at execution.
- **Proofs:** controlled Testnet closes; V2.1 mock oracle ([receipt matched archive](DEPLOYMENT.md#production-verification)); isolated On Ice used fixed prices and synthetic backstop. External flash liquidity untested.
- **Limits:** no Mainnet deployment, Mainnet signatures or independent audit. Candidate stock is not demand; independent dealer participation, borrower willingness to pay and sustainable margins are unvalidated.

## How to run

Node.js 22.18+, npm, POSIX shell. Clone and run the commands below (skip the first two if using the source archive). [Example environment](.env.example) disables funding and live submission. No credentials.

~~~sh
git clone https://github.com/momimba/unborrow.git
cd unborrow
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open [local Sandbox](http://127.0.0.1:3000/sandbox), click **Get quotes** and choose a dealer. [Local proofs](http://127.0.0.1:3000/proofs) work without a wallet.

[CI workflow](.github/workflows/ci.yml): 184 core tests, 23 Rust tests, 18 bundled closes verified offline, build and typecheck passed. [All verification commands](DEPLOYMENT.md#local-verification-commands) | [Test records](DEPLOYMENT.md#candidate-checks).

## Next steps

- Interview 10 borrowers and recruit 3 independent dealers willing to quote. Track acceptance, settlement rate, borrower cost and dealer net margin.
- Test automated quoting, additional eligible markets and external flash liquidity.
- Continue validating the next Guard across pool-status transitions, quote cancellation and migration. Obtain independent contract and wallet-signing review before a limited Mainnet pilot.

## Repository map

[App](app/) | [RFQ logic](lib/exit/) | [Guard](contracts/close_quote_guard/) | [Receipts](records/receipts/) | [Tests](tests/) | [Docs](docs/)

Unborrow is independent of the Stellar Development Foundation.

## License

Unborrow’s original source code is licensed under [Apache-2.0](LICENSE). Third-party materials (see [notices](public/third-party-notices.txt)) are subject to separate terms.
