![UNBORROW — Close your loan on your terms](docs/assets/unborrow.svg)

# Unborrow: Close your loan without upfront USDC

Unborrow lets borrowers close a loan without sourcing USDC first. Liquidity providers (dealers) compete to repay the debt in exchange for an agreed part of the collateral. The borrower keeps the rest in the lending pool.

Built on Stellar. Supports Blend V2.1 and V2 (Testnet).

[![CI](https://github.com/momimba/unborrow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/momimba/unborrow/actions/workflows/ci.yml)

[Open Unborrow](https://unborrow.vercel.app/) | [Demo video (1:43)](https://youtu.be/FF4q99o2bSQ) | [Pitch deck (PDF)](docs/pitch-deck.pdf) | [Evidence](#evidence-index) | [How to run](#how-to-run)

## Verify in 60 seconds

No account, wallet or signature required.

1. [Try the Sandbox](https://unborrow.vercel.app/sandbox). Select **Get quotes**, compare how much collateral you keep, and choose a dealer. No transactions are sent.
2. Open the **[verified Blend V2.1 loan close](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive)**. Check **Archive verified** and the zero remaining debt.
3. [Check the On Ice proof](https://unborrow.vercel.app/proofs/on-ice). On Ice is a restricted Blend pool status: see why its flash loan failed and the dealer-funded exit succeeded.

Optional: watch the [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ) for a controlled on-chain Testnet settlement.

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

A borrower owes 600 USDC against $1,000 of XLM collateral. Withdrawing $600 first would leave $400 backing a $600 loan. The lending pool blocks that withdrawal.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/exit-routes-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/exit-routes-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/exit-routes.svg#dark">
  <img src="docs/assets/exit-routes.svg" alt="Four exit routes for a Blend loan. Self-repayment needs upfront USDC and can be atomic. Staged repayment takes five transactions in our model and depends on withdrawal capacity, swap liquidity and prices. A flash loan can be atomic with sufficient liquidity and a compatible swap route. Unborrow requires an executable dealer-funded quote and settles atomically after acceptance.">
</picture>

An external flash loan with a DEX swap can also support an atomic exit. Unborrow instead uses dealer liquidity and agreed collateral payouts, without requiring the lending pool to provide a flash loan. Compare [modeled costs](docs/market-fit/sensitivity.md).

<details>
<summary>Compare all four exit routes</summary>

| Exit route | Upfront USDC | Execution | Depends on |
| --- | --- | --- | --- |
| Self-repayment | Yes | Repay and withdraw (can be atomic) | Borrower's USDC |
| Staged repayment | No | Multiple steps (five transactions in our model) | Withdrawal capacity, swap liquidity and prices |
| Flash-loan exit | No | Atomic when supported | Flash liquidity and compatible swap route |
| **Unborrow** | **No** | **One atomic settlement after quote acceptance** | Executable dealer-funded quote |

</details>

<details>
<summary>Verified withdrawal constraint</summary>

In [one Testnet example (L6420845)](DEPLOYMENT.md#v2-rfq), the borrower had 0 spendable USDC. Blend rejected a [25 XLM withdrawal](docs/evidence/rfq-6420845.json) in simulation at L6420775; a dealer-funded close then paid 25 XLM to the dealer on-chain.

</details>

## How it works

1. **Request offers.** The borrower requests quotes for their loan. Dealers use their own USDC and set an XLM payout.
2. **Compare quotes.** Each dealer signs an offer with an expiry. The borrower compares the collateral they would keep and network fees.
3. **Accept and sign.** Settlement clears the debt, pays the dealer and leaves the rest in Blend.

![Sandbox comparing two demo dealer offers, with Dealer B selected and zero simulated remaining debt](docs/assets/sandbox-demo.png)

*Sandbox preview: Dealer B requires less collateral. No live transaction.*

Dealers can price manually; their potential earnings come from the spread between the collateral received and the USDC and costs they cover. Live Testnet: eligible loan, supported [wallet](lib/wallet.ts), dealer USDC and borrower XLM for fees. Automatic funding disabled.

<details>
<summary>Quote eligibility and ranking</summary>

Borrowers set payout and fee limits; dealers cover the repayment cap. Sandbox and Marketplace rank offers by remaining collateral minus the maximum network fee in whole stroops. Ties favor the lower fee, then the lower quote hash. Fees come from the borrower’s wallet, not the collateral.

</details>

## Why a Guard on top of Blend

**Either the full settlement succeeds or all transfers revert.** Blend manages the loan; Unborrow’s non-custodial Guard enforces signed exit terms, caps USDC spend, checks the exact XLM payout and requires zero debt shares. A [failed check](contracts/close_quote_guard/src/tests.rs) reverts settlement, though ledger inclusion can still incur a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

### On Ice summary

[On-chain close at L6367102](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930): in an [isolated Testnet proof](DEPLOYMENT.md#on-ice), a flash loan from the restricted pool failed in simulation; a dealer-funded exit settled.

<details>
<summary>Reproduce the restricted-pool summary</summary>

The [downloadable summary](public/on-ice-summary-v1.zip) and [offline check](scripts/on-ice/NOTICE.txt) cover integrity, recorded references and arithmetic, not signatures, chain inclusion or simulation replay. The full rehearsal archive remains private because it contains local and third-party artifacts not cleared for redistribution. Rebuild with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

</details>

## How funds move

V2 Testnet, L6420845: Dealer 2 won at **25 XLM** versus 25.2 XLM. Only the winner funded the close.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6420845 Dealer 2 sent 10.05 USDC and received 0.0499371 USDC back plus 25 XLM. The borrower kept 15.0271960 XLM in Blend and paid a separate 0.0436238 XLM network fee.">
</picture>

<details>
<summary>Exact settlement amounts</summary>

10.05 USDC cap; 10.0000629 USDC repaid; 0.0499371 USDC returned to Dealer 2; 25 XLM paid to Dealer 2; 15.0271960 XLM kept in Blend; 0.0436238 XLM separate network fee. [Verify the receipt](docs/evidence/receipt-6420845.json).

</details>

## Architecture

Off-chain quote comparison. On-chain settlement.

V2.1 and V2 share adapter and Guard code, but use separate pool and Guard instances. Offers bind to the signed market.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2 or V2.1. A reader verifies the finalized transaction and displays a receipt.">
</picture>

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulation and limits before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies authorizations, market, assets, expiry, cancellation and replay. Enforces spend cap, payout and zero debt shares. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes Stellar XDR; checks transfers, signed terms and fees. |

**Trust model:** the non-custodial desk can go offline, hide or misrank offers, but cannot sign for either party or alter signed terms.

## Verified Testnet results

**19 controlled Testnet closes:** [18 bundled receipts](DEPLOYMENT.md#receipt-registry) plus the standalone V2.1 demo. All cleared USDC debt and debt shares. Three examples (rounded; exact amounts below; [contract IDs](#contract-ids)):

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 video demo, standalone (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.00 | 2.45 | 11.18 | 0.152 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.00 | 10.04 | 29.96 | 0.111 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.00 | 250.12 | 34.88 | 0.271 |

Different controlled quote inputs explain the ~1 and ~2.5 XLM/USDC ratios. These are not market rates. Fees are separate.

<details>
<summary>Exact amounts, all five examples and receipt details</summary>

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 video demo, standalone (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.0000035 | 2.4500000 | 11.1780575 | 0.1523635 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |

In the [V2.1 close](DEPLOYMENT.md#blend-v21), Blend returned 0.0496793 USDC from the 9.05 USDC cap directly to the dealer. Compare the [verified JSON](docs/evidence/receipt-6425671.json) with the explorer transaction above.

The [V2.1 demo video](https://youtu.be/FF4q99o2bSQ) shows the two-dealer RFQ at L6457170. Both dealer wallets were controlled for the demo. [Demo receipt](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae).

A separate controlled Blend V2 Testnet run on 25 December 2026 compared two dealer offers on the [public Marketplace](https://unborrow.vercel.app/#quote-desk) and [settled the winning signed quote](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Check its [Stellar Expert transaction](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) and [archived JSON](docs/evidence/receipt-6438057.json). The borrower had zero spendable USDC and chose Dealer 2.

</details>

### Contract IDs

V2.1 Guard: [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC) | [V2 RFQ Guard](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB)

<details>
<summary>View all Testnet contract addresses</summary>

| Stellar Testnet | Contract on Stellar Expert |
| --- | --- |
| V2.1 Guard | [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC) |
| V2.1 pool | [`CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q`](https://stellar.expert/explorer/testnet/contract/CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q) |
| V2 RFQ Guard | [`CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB`](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB) |
| V2 RFQ pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) |
| On Ice Guard | [`CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL`](https://stellar.expert/explorer/testnet/contract/CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL) |
| On Ice pool | [`CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q`](https://stellar.expert/explorer/testnet/contract/CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q) |
| USDC debt | [`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`](https://stellar.expert/explorer/testnet/contract/CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU) |
| XLM collateral | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

</details>

[Deployment records, fee calculations and verification limits](DEPLOYMENT.md)

## Market Fit

**Repaying debt with collateral is an established DeFi use case.** [DeFi Saver reported $47M across 1,335 Repay transactions](https://blog.defisaver.com/defi-saver-newsletter-november/) since 1 October through its 12 November 2026 report, including partial repayments. This is category usage, not Unborrow’s TAM.

Our starting segment: [Blend Mainnet, 24 December 2026](docs/market-fit.md). Of 66 loans screened, 10 could not initially withdraw enough collateral to repay at oracle prices. Eight associated wallets held zero USDC; seven passed wallet and signing checks.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/market-fit-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/market-fit-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/market-fit.svg#dark">
  <img src="docs/assets/market-fit.svg" alt="Dec 24, 2026 Mainnet screen at L66172327: 66 USDC loans, 10 structurally constrained, 7 passed wallet and signing checks; 24,278.88 USDC candidate debt, 54.32% in one position. Four active V2.1 loans owed 11,075.84 USDC and three On Ice V2 loans owed 13,203.04 USDC. Candidate stock, not validated demand.">
</picture>

- **[0/7](docs/market-fit/method.md#wallet-plus-withdrawal)** could source enough USDC in one initial sale of free wallet XLM plus their maximum initial withdrawal at recorded bids.
- **[26 December recheck at L66197951](docs/market-fit/method.md#26-december-recheck):** six positions, 23,716.34 USDC outstanding. Local replay from private account rows reproduced the [published snapshot](docs/market-fit/snapshot.json) byte for byte.

**Economics.** On the modeled median 566.35 USDC loan, staging costs 4,751.99 XLM; Unborrow costs 4,756.04 XLM. The [~$0.48 premium (4.0508 XLM)](docs/market-fit/sensitivity.md) buys agreed terms and one settlement rather than five staged transactions. At the captured price the dealer retains 0.0290 USDC before funding and other costs. No whole-lot payout both matches staging and covers repayment after trading fees; a better price could create room for both sides.

No protocol fee today. A fee on successful closes is a hypothesis, conditional on sustainable dealer margins. [Market study](docs/market-fit.md): alternatives, sensitivities and expansion.

## Scope

For [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), we built the Guard, borrower/dealer flows and receipt verification on existing Blend contracts.

| Scope | Evidence and limits |
| --- | --- |
| Sandbox | Simulated offers, no transactions or receipt. |
| Bundled Testnet closes (18) | [Through 25 December UTC](DEPLOYMENT.md#full-orbit-work): 1 V2.1, 16 V2 (including [public RFQ L6438057](DEPLOYMENT.md#public-marketplace-rfq)), 1 isolated On Ice. |
| Standalone V2.1 demo | Controlled two-dealer RFQ, outside the 18 bundled closes. |
| V2.1 and On Ice | Mock oracle; [V2.1 receipt matched its archive](DEPLOYMENT.md#production-verification). On Ice used fixed prices and synthetic backstop. Other flash liquidity sources not tested. |
| Live Testnet desk | Active pools only; On Ice excluded. Blend enforces its own rules; the deployed Guard does not independently enforce pool status at execution. |
| Market | Candidate stock, not demand or turnover. Outside funds and staged exits remain possible. Independent dealer participation, borrower willingness to pay and sustainable margins remain unvalidated. |
| Security | No Mainnet deployment, signatures requested or independent audit. |

## How to run

Node.js 22.18+, npm and a POSIX shell. Clone (`git clone https://github.com/momimba/unborrow.git` then `cd unborrow`) or extract the archive. [Example settings](.env.example) disable funding and live submission. No credentials.

~~~sh
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open the [local Sandbox](http://127.0.0.1:3000/sandbox), click **Get quotes** and choose a dealer. No wallet or transactions.

Verify [Proofs](http://127.0.0.1:3000/proofs), [V2.1 at L6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or [public V2 RFQ at L6438057](http://127.0.0.1:3000/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Stop with Ctrl+C before optional checks; the release manifest requires a Git checkout.

<details>
<summary>Full verification and test commands</summary>

~~~sh
npm run check:archives
npm run check:guard
npm run check:evidence
npm run test:core
npm run build
npm run typecheck
npm run release:manifest
node docs/market-fit/replay.mjs
npx playwright install --only-shell chromium
export CLOSE_QUOTE_PUBLIC_URL='' CLOSE_QUOTE_SCREENSHOT_DIR=''
npx playwright test -c playwright.exit.config.ts 'tests/(?!local-review[.]|receipts[.])'
npm run test:visual
npx playwright test -c playwright.review.config.ts
~~~

Keep ports 3219, 3100 and 3220 free. Browser tests use fixture wallets. Receipt tests may read Testnet transactions. Live Sandbox and settlement scripts require separate approval.

</details>

[CI workflow](.github/workflows/ci.yml): 184 core tests, 18 bundled closes verified offline, build, typecheck and 23 Rust tests passed on Linux. [Detailed test and deployment records](DEPLOYMENT.md#candidate-checks).

## Next steps

- Interview 10 borrowers and recruit 3 independent dealers willing to quote. Track acceptance, settlement rate, borrower cost and dealer net margin.
- Test automated quoting, additional eligible markets and external flash liquidity.
- Continue validating the next Guard across pool-status transitions, quote cancellation and migration. Obtain independent contract and wallet-signing review before a limited Mainnet pilot.

## Repository map

- [App](app/): Next.js borrower, dealer, Sandbox and proof views.
- [RFQ logic](lib/exit/) and [receipt decoder](lib/receipts.ts): quote comparison and verification.
- [Guard](contracts/close_quote_guard/): Soroban contract and tests.
- [Signed records](records/receipts/): bundled settlement receipts; [evidence](evidence/): contract artifact and controlled-run observations.
- [Tests](tests/) and [review](review/): browser, core and local review coverage.
- [Scripts](scripts/): archive verification and release checks.
- [Documentation](docs/): market study, detailed proofs and presentation.

Unborrow is independent of the Stellar Development Foundation.

## License

Unborrow’s original source code is licensed under [Apache-2.0](LICENSE). Third-party materials (see [notices](public/third-party-notices.txt)) are subject to separate terms.
