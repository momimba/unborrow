![UNBORROW — Close your loan on your terms](docs/assets/unborrow.svg)

# Unborrow: Close your loan on your terms

**Close your loan without upfront USDC.** Dealers compete to repay your debt on **Blend V2 and V2.1** for a fixed XLM payout. You choose the offer and keep the remaining collateral in Blend.

Unborrow runs on **Stellar Testnet**. The evidence comes from controlled runs. Independent dealer participation remains unvalidated.

[Open Unborrow](https://unborrow.vercel.app/) | [How to run](#how-to-run) | [Contract IDs](#contract-ids) | [18 receipts](DEPLOYMENT.md#receipt-registry) | [Demo video (1:43)](https://youtu.be/LXmJ-2TH-xA) | [Pitch deck (PDF)](docs/pitch-deck.pdf)

In a controlled Testnet run on 25 December 2026, a borrower compared two dealer offers on the [public Marketplace RFQ](https://unborrow.vercel.app/#quote-desk) and [settled the winning signed close on Blend V2 at L6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive).

With self-funded Testnet wallets, the dealer repays USDC and the borrower pays the XLM network fee. Auto-funding is off and [Sandbox](https://unborrow.vercel.app/sandbox) sends no transactions.

## Verify in 60 seconds

No account, wallet or signature required.

1. [Try the Sandbox](https://unborrow.vercel.app/sandbox). Select **Get quotes**, then switch dealers to compare retained XLM. **View verified proofs** opens the archive.
2. [Open the public RFQ receipt](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Confirm **Archive verified** and zero debt. Under **Transaction details**, match L6438057 with [Stellar Expert](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) and the download with the [verified JSON](docs/evidence/receipt-6438057.json).
3. [Check the On Ice proof](https://unborrow.vercel.app/proofs/on-ice). Open **Simulation comparison** and **Settlement details**.

For [V2.1](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive), open **Transaction details**, check [L6425671](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) and compare the download with the [verified JSON](docs/evidence/receipt-6425671.json).

## Problem

How do you repay a loan with collateral you can’t withdraw first?

Before [L6420845](DEPLOYMENT.md#v2-rfq), the borrower’s wallet held **0 spendable USDC**. Blend’s health check blocked a [direct withdrawal of 25 XLM](docs/evidence/rfq-6420845.json) in simulation. The test did not assess funds held elsewhere.

## How it works

Borrowers and dealers can connect **Varial** via [Stellar Wallets Kit](lib/wallet.ts).

1. The borrower sends dealers a request for quotes (RFQ) with payout and fee limits for an eligible loan.
2. Dealers must hold the full repayment cap in the pool’s USDC. Sandbox and Marketplace rank eligible offers by remaining collateral minus the maximum XLM network fee, in whole stroops. Ties favor the lower fee, then the lower quote hash. The fee comes from the borrower’s wallet and leaves the Blend balance unchanged.
3. The borrower chooses an offer, reviews the simulation and signs.

## Why a Guard on top of Blend

Blend manages the loan. Unborrow’s non-custodial Guard enforces the terms the borrower and dealer sign. One atomic Soroban transaction repays Blend, then releases the fixed XLM payout. [A failed check](contracts/close_quote_guard/src/tests.rs) rolls back transfers, though ledger inclusion can still incur a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

In the [isolated Testnet On Ice proof](DEPLOYMENT.md#on-ice), the pool rejected a flash loan in simulation, but the dealer-funded close settled on-chain. The Guard does not check pool status at execution.

## How funds move

At L6420845, the borrower chose **Dealer 2 at 25 XLM** over Dealer 1 at 25.2 XLM. Only Dealer 2 paid USDC and received the refund.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6420845 Dealer 2 sent 10.05 USDC and received 0.0499371 USDC back plus 25 XLM. The borrower kept 15.0271960 XLM in Blend and paid a separate 0.0436238 XLM network fee.">
</picture>

## Architecture

V2.1 reuses V2’s adapter and Guard code with separate pool and Guard instances. Switching markets clears the draft. Offers are valid only for their signed market.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2. A reader verifies the finalized transaction and displays a receipt.">
</picture>

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulations and borrower limits off-chain. Rechecks the market before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies both authorizations, pool, assets, expiry, cancellation, replay and debt shares. Enforces the spend cap, exact payout and zero remaining debt shares. Blend and the dealer exchange tokens directly. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes XDR, checks transfers against signed terms and separates fees from payouts. |

## Verified Testnet results

All [18 controlled Testnet closes](DEPLOYMENT.md#receipt-registry) ended with **zero USDC debt and zero debt shares**.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |

At L6438057, the borrower had zero spendable USDC and chose Dealer 2. In the [V2.1 close](DEPLOYMENT.md#blend-v21), Blend returned 0.0496793 USDC from the 9.05 USDC cap directly to the dealer.

### Contract IDs

| Stellar Testnet | Contract on Stellar Expert |
| --- | --- |
| V2 RFQ Guard | [`CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB`](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB) |
| V2 RFQ pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) |
| V2.1 Guard | [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC) |
| V2.1 pool | [`CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q`](https://stellar.expert/explorer/testnet/contract/CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q) |
| On Ice Guard | [`CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL`](https://stellar.expert/explorer/testnet/contract/CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL) |
| On Ice pool | [`CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q`](https://stellar.expert/explorer/testnet/contract/CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q) |
| USDC debt | [`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`](https://stellar.expert/explorer/testnet/contract/CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU) |
| XLM collateral | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

[Deployment records, fee calculations and verification limits](DEPLOYMENT.md)

## Market Fit

- **[Blend Mainnet, 24 December 2026](docs/market-fit.md).** Of 66 loans, 10 faced a withdrawal constraint. **8/10** associated wallets held no USDC. Outside funds were unknown. **7/66** passed the wallet and signing screen. No Mainnet signatures were requested. A local replay of private account rows reproduced the [published snapshot](docs/market-fit/snapshot.json) byte for byte.
- **24,278.88 USDC of candidate debt.** Four active V2.1 loans accounted for 11,075.84 USDC and three On Ice V2 loans for 13,203.04 USDC. One loan represented **54.32%** of the total.
- **[26 December recheck at L66197951](docs/market-fit/method.md#26-december-recheck).** The same screen found **6 positions** with **23,716.34 USDC** outstanding. Borrower demand remains unconfirmed.
- **[Modeled premium](docs/market-fit/sensitivity.md).** For the median loan, an atomic exit without upfront USDC cost **4.0508 XLM more** (about $0.48) than a two-stage exit in the model, before further dealer costs. Borrower demand and sustainable dealer economics remain unvalidated.

[DeFi Saver’s 12 November 2026 report](https://blog.defisaver.com/defi-saver-newsletter-november/) counted **$47M across 1,335 Repay transactions** since 1 October, including partial repayments. This category benchmark cannot establish Unborrow’s addressable market or willingness to pay.

## Scope

For [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), we built the Guard, borrower and dealer flows and receipt verification on existing Blend contracts.

| Scope | Evidence and limits |
| --- | --- |
| Public Sandbox (simulated) | Compare offers in your browser. No receipt is created. |
| Archived Testnet closes (18 total) | [Through 25 December UTC](DEPLOYMENT.md#full-orbit-work), 16 V2 (including [public RFQ L6438057](DEPLOYMENT.md#public-marketplace-rfq)) + 1 isolated On Ice + 1 V2.1. Includes historical Sandbox and wallet closes. |
| On Ice and V2.1 | On Ice used fixed prices and a synthetic backstop. External liquidity was untested. V2.1 used a shared Testnet mock oracle. Its [single-dealer receipt matched the signed archive](DEPLOYMENT.md#production-verification). Testnet results establish neither market prices nor dealer availability. |
| Mainnet / Security | No Mainnet deployment or independent audit. Commercial demand remains unvalidated. |

### Evidence index

| [Full Orbit criterion](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail#judging) | Where to check |
| --- | --- |
| Working product (30 points) | [Demo video (1:43)](https://youtu.be/LXmJ-2TH-xA), [public RFQ settlement](DEPLOYMENT.md#public-marketplace-rfq) and [local startup](#how-to-run) |
| Innovation (25 points) | [Dealer-funded On Ice close](DEPLOYMENT.md#on-ice) |
| Market fit (25 points) | [Mainnet screen, alternatives and economics](docs/market-fit.md) |
| Code quality (20 points) | [Guard checks](https://unborrow.vercel.app/proofs), [archive verifier](scripts/check-archives.mjs) and [tests](tests/) |

### On Ice summary

The [Testnet summary](public/on-ice-summary-v1.zip) contains two transaction references and integer settlement figures. The [offline check](scripts/on-ice/NOTICE.txt) covers file integrity, the recorded references and settlement arithmetic. It can compare the figures with a separately saved receipt JSON. It does not authenticate signatures, prove inclusion in a ledger or replay simulations. The full rehearsal archive stays private.

Reproduce the summary from the reviewed text files with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

## How to run

From the root of a fresh clone or extracted archive, use Node.js 22.18+ and npm in a POSIX shell. [Example settings](.env.example) disable funding and live submission. No credentials required.

~~~sh
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open [Proofs](http://127.0.0.1:3000/proofs), [V2.1 at L6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or [public V2 RFQ at L6438057](http://127.0.0.1:3000/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Stop with Ctrl+C, then run these checks in order.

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

On 26 December 2026 we tested the [combined local candidate](DEPLOYMENT.md#candidate-checks) based on `76b4896b` with all seven funding limits at zero and live submission disabled. It shipped as [`68468aa`](DEPLOYMENT.md#rfq-settlement-release).

| Local checks on macOS arm64 | Result |
| --- | --- |
| Node 22.22.0, npm 10.9.4 | Clean locked install, production build, typecheck and **184/184** core tests passed. **18/18** archives and both Guard configurations passed offline. All 18 decoded receipts matched Testnet RPC. |
| Playwright 1.66.0, Chromium | **310 passed** (252 app, 8 visual and receipt, 50 local review), **2 skipped** on mobile (desktop-only), **0 failed**. |
| [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](DEPLOYMENT.md#verification) byte for byte. |

## Next steps

- Test quotes from independently funded dealers and compare payouts, fees and XLM retained by the borrower.
- Arrange an independent review of the Guard and wallet signing flow before considering Mainnet.

## Team

**Leonid Koshelkin** — Founder & Builder. [Portfolio](https://leonidkoshelkin.com/) | [X @Moodpeacker](https://x.com/Moodpeacker)

## Repository map

[App](app/) | [RFQ logic](lib/exit/) | [Guard](contracts/close_quote_guard/) | [Receipt decoder](lib/receipts.ts) | [Signed records](records/receipts/) | [Documentation](docs/)

Unborrow is independent of the Stellar Development Foundation.

## License

Unborrow’s original source code is licensed under [Apache-2.0](LICENSE). Third-party materials (see [notices](public/third-party-notices.txt)) and archived evidence are subject to separate terms.
