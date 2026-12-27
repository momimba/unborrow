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

A borrower owes 600 USDC against $1,000 of XLM collateral. Withdrawing $600 of XLM first would leave just $400 backing a $600 loan. The lending pool's health check blocks that withdrawal.

In [one Testnet example (L6420845)](DEPLOYMENT.md#v2-rfq), the borrower had 0 spendable USDC. Blend rejected a [25 XLM withdrawal](docs/evidence/rfq-6420845.json) in simulation at L6420775. The dealer-funded close at L6420845 settled and paid 25 XLM to the dealer. Funds held elsewhere were not assessed.

| Exit route | Upfront USDC | Execution | Depends on |
| --- | --- | --- | --- |
| Self-repayment | Yes | Repay and withdraw (can be atomic) | Borrower's USDC |
| Staged repayment | No | Multiple steps (five transactions in our model) | Withdrawal capacity, swap liquidity and prices |
| Flash-loan exit | No | One atomic transaction when supported | Flash liquidity and compatible swap route |
| **Unborrow** | **No** | **One atomic settlement after quote acceptance** | Executable dealer offer |

Unborrow does not need a flash loan from the pool being closed. It is not necessarily cheaper than staging; compare the [modeled costs](docs/market-fit/sensitivity.md).

## How it works

1. **Request offers.** Send a request for quotes (RFQ) for the loan you want to close. Dealers quote using their own USDC.
2. **Compare quotes.** See how much collateral you keep after each offer and the estimated network fee.
3. **Accept and sign.** Review the simulation and authorize the agreed terms. Settlement clears the debt, pays the dealer and leaves the remaining collateral in Blend.

![Sandbox comparing two demo dealer offers, with Dealer B selected and zero simulated remaining debt](docs/assets/sandbox-demo.png)

*Sandbox preview: Dealer B requires less collateral. No live transaction.*

The live Testnet Quote Desk requires an eligible loan, a compatible Varial wallet via [Stellar Wallets Kit](lib/wallet.ts), dealer USDC and borrower XLM for fees. Automatic funding is disabled.

<details>
<summary>Quote eligibility and ranking</summary>

Borrowers set payout and fee limits; dealers cover the repayment cap. Sandbox and Marketplace rank offers by remaining collateral minus the maximum network fee in whole stroops. Ties favor the lower fee, then the lower quote hash. Fees come from the borrower’s wallet, not the collateral.

</details>

## Why a Guard on top of Blend

Blend manages the loan. Unborrow’s non-custodial Guard enforces the dealer-funded exit. **Either the full settlement succeeds or all transfers revert.** Ledger inclusion can still incur a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

The Guard binds both parties to signed terms, caps the USDC spend, enforces the exact XLM payout and requires zero debt shares. A [failed check](contracts/close_quote_guard/src/tests.rs) rolls back the settlement.

In an [isolated Testnet On Ice proof](DEPLOYMENT.md#on-ice), a flash loan from the restricted pool failed in simulation; the dealer-funded close settled on-chain. Other flash liquidity sources were not tested.

## How funds move

In the V2 Testnet close at L6420845, Dealer 2 won at **25 XLM** versus 25.2 XLM. Only the winner funded the close. Arrows show token movements within one settlement.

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

Blend V2.1 and V2 use the same adapter and Guard code with separate pool and contract instances. Offers bind to their signed market; switching markets clears the draft.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2 or V2.1. A reader verifies the finalized transaction and displays a receipt.">
</picture>

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulations and borrower limits off-chain. Rechecks the market before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies both authorizations, pool, assets, expiry, cancellation, replay and debt shares. Enforces the spend cap, exact payout and zero remaining debt shares (the pool’s internal units of outstanding debt). Blend and the dealer exchange tokens directly. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes Stellar transaction data (XDR), verifies transfers against signed terms and separates fees from payouts. |

**Trust model:** the Quote Desk does not custody funds. An offline or dishonest desk can interrupt availability, hide or misrank offers, but cannot authorize on behalf of either party or alter signed terms. Blend applies its own rules; the deployed Guard does not independently enforce pool status at execution.

## Verified Testnet results

**19 controlled Testnet closes:** [18 bundled receipts](DEPLOYMENT.md#receipt-registry) and one standalone V2.1 demo (L6457170), all with **zero USDC debt and zero debt shares**. Five examples below ([contract IDs](#contract-ids)). The ~1 and ~2.5 XLM/USDC ratios reflect different controlled quote scenarios, not live market rates. Collateral stays in Blend; fees are separate.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 video demo, standalone (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.0000035 | 2.4500000 | 11.1780575 | 0.1523635 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |

<details>
<summary>Receipt details and public Marketplace run</summary>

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

### On Ice summary

[On-chain close at L6367102](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930): the dealer funded repayment after the pool’s flash loan failed in simulation. The [downloadable summary](public/on-ice-summary-v1.zip) provides a reproducible arithmetic check, not an independent proof of chain inclusion.

<details>
<summary>Reproduce the restricted-pool summary</summary>

The [offline check](scripts/on-ice/NOTICE.txt) covers integrity, recorded references and arithmetic, not signatures, chain inclusion or simulation replay. The full rehearsal archive remains private because it contains local and third-party artifacts not cleared for redistribution. Rebuild with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

</details>

## Market Fit

**A measurable starting segment.** [Blend Mainnet, 24 December 2026](docs/market-fit.md): 66 USDC loans screened across two pools; 10 could not initially withdraw enough collateral to cover the debt at oracle prices. Eight of the ten held zero USDC; seven passed wallet and signing checks. No signatures were requested.

<picture>
  <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="docs/assets/market-fit-mobile.svg#dark">
  <source media="(max-width: 700px)" srcset="docs/assets/market-fit-mobile.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/market-fit.svg#dark">
  <img src="docs/assets/market-fit.svg" alt="Dec 24, 2026 Mainnet screen at L66172327: 66 USDC loans, 10 structurally constrained, 7 passed wallet and signing checks; 24,278.88 USDC candidate debt, 54.32% in one position. Four active V2.1 loans owed 11,075.84 USDC and three On Ice V2 loans owed 13,203.04 USDC. Candidate stock, not validated demand.">
</picture>

- **[0/7](docs/market-fit/method.md#wallet-plus-withdrawal)** could source enough USDC in one initial sale of free wallet XLM plus their maximum initial withdrawal at the recorded bids. Outside funds and staged repayments remain possible. On Ice is excluded from the live desk.
- **[26 December recheck at L66197951](docs/market-fit/method.md#26-december-recheck):** six positions, 23,716.34 USDC outstanding. These snapshots measure outstanding stock, not annual turnover.
- A local replay reproduced the [published snapshot](docs/market-fit/snapshot.json) byte for byte from private account rows.

**Economics.** For the median 566.35 USDC loan, staging costs 4,751.99 XLM; Unborrow costs 4,756.04 XLM in our model. The [4.0508 XLM premium](docs/market-fit/sensitivity.md) (about $0.48) buys agreed terms and fewer intermediate steps under these assumptions. Dealer proceeds leave only 0.0290 USDC after repayment and assumed trading fees, before funding, transfers and inventory costs; one adverse price tick makes that negative. Revenue hypothesis: a transparent fee on successful closes, conditional on viable dealer margins. No protocol fee is collected today.

[DeFi Saver’s 12 November 2026 report](https://blog.defisaver.com/defi-saver-newsletter-november/) counted $47M across 1,335 Repay transactions since 1 October, including partial repayments. This illustrates usage of repayment tools, not Unborrow's TAM. See [market study](docs/market-fit.md) for alternatives, assumptions and expansion paths.

## Scope

For [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), we built the Guard, borrower and dealer flows and receipt verification on existing Blend contracts.

| Scope | Evidence and limits |
| --- | --- |
| Public Sandbox (simulated) | Compare offers in your browser. No receipt is created. |
| Bundled Testnet closes (18) | [Through 25 December UTC](DEPLOYMENT.md#full-orbit-work), 1 V2.1 + 16 V2 (including [public RFQ L6438057](DEPLOYMENT.md#public-marketplace-rfq)) + 1 isolated On Ice. Includes historical Sandbox and wallet closes. |
| V2.1 and On Ice | Shared Testnet mock oracle; [V2.1 receipt matched its archive](DEPLOYMENT.md#production-verification). On Ice: fixed prices, synthetic backstop; external liquidity untested. |
| Standalone V2.1 demo | Controlled two-dealer quote comparison and finalized Testnet settlement, separate from the 18 bundled closes. |
| Mainnet / Security | No Mainnet deployment or independent audit. Independent dealer participation, borrower willingness to pay and sustainable dealer margins remain unvalidated. |

## How to run

Use Node.js 22.18+ and npm in a POSIX shell. From a fresh clone (`git clone https://github.com/momimba/unborrow.git` then `cd unborrow`) or extracted archive, run the three commands below. [Example settings](.env.example) disable funding and live submission. No credentials required.

~~~sh
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open the [local Sandbox](http://127.0.0.1:3000/sandbox). Click **Get quotes** and select a dealer to see how much collateral you would keep. No wallet or credentials required; no transactions are sent.

Open [Proofs](http://127.0.0.1:3000/proofs), [V2.1 at L6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or [public V2 RFQ at L6438057](http://127.0.0.1:3000/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Stop with Ctrl+C before running the optional checks below. The release manifest check (`npm run release:manifest`) requires a Git checkout rather than an extracted archive.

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

[CI workflow](.github/workflows/ci.yml): [first Linux run passed](https://github.com/momimba/unborrow/actions/runs/52093397628) (184 core tests, 18 archived closes verified offline, build, typecheck and 23 Rust tests). Browser and live-network checks remain separate.

On 26 December 2026, the [combined local candidate](DEPLOYMENT.md#candidate-checks) based on `76b4896b` passed with funding and live submission disabled. The deployed release is [`68468aa`](DEPLOYMENT.md#rfq-settlement-release); subsequent documentation does not change it.

<details>
<summary>Recorded macOS test results</summary>

| Local checks on macOS arm64 | Result |
| --- | --- |
| Node 22.22.0, npm 10.9.4 | Clean locked install, production build, typecheck and **184/184** core tests passed. **18/18** archives and both Guard configurations passed offline. All 18 decoded receipts matched Testnet RPC. |
| Playwright 1.66.0, Chromium | **310 passed** (252 app, 8 visual and receipt, 50 local review), **2 skipped** on mobile (desktop-only), **0 failed**. |
| [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](DEPLOYMENT.md#verification) byte for byte. |

</details>

## Next steps

- First pilot targets: interview 10 borrowers and recruit 3 independent dealers willing to quote. Track the share of eligible requests with two executable offers, acceptance, accepted-to-settled rate (including expiries), borrower cost and dealer net margin.
- Test additional eligible pools and asset pairs after an independent review of the Guard and wallet signing flow, before considering Mainnet.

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
