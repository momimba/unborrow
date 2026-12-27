![UNBORROW — Close your loan on your terms](docs/assets/unborrow.svg)

# Unborrow: Close your loan without upfront USDC

Unborrow connects borrowers who want to close loans without sourcing USDC first with dealers who can fund repayments. Dealers compete for an agreed collateral payout; the borrower keeps the rest.

Built on Stellar. Supports Blend V2.1 and V2 (Testnet).

[Open Unborrow](https://unborrow.vercel.app/) | [How to run](#how-to-run) | [Contract IDs](#contract-ids) | [18 receipts](DEPLOYMENT.md#receipt-registry) | [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ) | [Pitch deck (PDF)](docs/pitch-deck.pdf) | [Judge evidence](#evidence-index)

## Verify in 60 seconds

No account, wallet or signature required.

1. [Try the Sandbox](https://unborrow.vercel.app/sandbox). Select **Get quotes**, compare how much collateral you keep, and choose a dealer. No transactions are sent.
2. Open the **[verified Blend V2.1 loan close](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive)**. Check **Archive verified** and the zero remaining debt.
3. [Check the On Ice proof](https://unborrow.vercel.app/proofs/on-ice). On Ice is a restricted Blend pool status: see why its flash loan failed and the dealer-funded exit succeeded.

Watch the [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ) for a controlled on-chain Testnet settlement.

## Problem

Imagine a borrower owes 600 USDC against $1,000 of XLM collateral. Withdrawing enough XLM to buy the full amount may breach the loan’s health requirements. Sourcing USDC elsewhere or repaying in stages adds steps; a flash loan depends on available liquidity and the lender's rules.

In [one Testnet example (L6420845)](DEPLOYMENT.md#v2-rfq), the borrower held **0 spendable USDC**, and Blend rejected a [direct withdrawal of 25 XLM](docs/evidence/rfq-6420845.json) in simulation because of its health requirements. Funds held elsewhere were not assessed.

## How it works

1. **Request offers.** Tell dealers which loan you want to close.
2. **Compare quotes.** See how much collateral you keep after each offer and the estimated network fee.
3. **Accept and sign.** Review the simulation and authorize the close. The dealer's signed quote and the borrower's authorization bind both parties to one atomic settlement. The borrower keeps the remaining collateral.

![Sandbox comparing two demo dealer offers, with Dealer B selected and zero simulated remaining debt](docs/assets/sandbox-demo.png)

*Simulated dealer comparison: Dealer B requires less collateral, and the borrower can preview zero remaining debt and collateral kept. No transactions are sent.*

The current Testnet wallet flow supports Varial via [Stellar Wallets Kit](lib/wallet.ts). Eligible self-funded wallets can use the live Quote Desk. The dealer funds USDC; the borrower pays the XLM network fee. Automatic funding is disabled.

<details>
<summary>Quote eligibility and ranking</summary>

Borrowers set payout and fee limits for an eligible loan. Dealers must hold enough of the pool’s USDC to cover the repayment cap. Sandbox and Marketplace rank eligible offers by remaining collateral minus the maximum network fee, calculated in whole stroops. Ties favor the lower fee, then the lower quote hash. The borrower pays the network fee from their wallet, separately from the collateral. This leaves the Blend balance unchanged.

</details>

## Why a Guard on top of Blend

Blend manages the loan. Unborrow’s Guard is a non-custodial smart contract that enforces the signed terms. One atomic Soroban transaction repays Blend, then releases the fixed XLM payout. [A failed check](contracts/close_quote_guard/src/tests.rs) rolls back transfers, though ledger inclusion can still incur a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

In the [isolated Testnet On Ice proof](DEPLOYMENT.md#on-ice), the pool rejected a flash loan in simulation, but the dealer-funded close settled on-chain. The Quote Desk checks pool status off-chain, and Blend enforces its own operation rules. The deployed Guard does not independently enforce a pool-status policy at execution.

## How funds move

In a separate V2 Testnet example at L6420845, the borrower chose **Dealer 2 at 25 XLM** over Dealer 1 at 25.2 XLM. Only Dealer 2 funded the close. The Guard enforces all agreed terms in one atomic settlement; the arrows show direct token movements, not separate transactions.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6420845 Dealer 2 sent 10.05 USDC and received 0.0499371 USDC back plus 25 XLM. The borrower kept 15.0271960 XLM in Blend and paid a separate 0.0436238 XLM network fee.">
</picture>

Rounded amounts are for readability. Exact settlement: 10.05 USDC cap, 10.0000629 USDC repaid, 0.0499371 USDC returned to Dealer 2, 25 XLM paid to Dealer 2, 15.0271960 XLM kept in Blend, and 0.0436238 XLM paid separately in network fees.

## Architecture

Off-chain quote comparison. On-chain settlement.

The Quote Desk matches borrower requests with signed dealer offers. The Guard enforces the agreed terms on Stellar, and the receipt reader verifies the finalized transaction.

Blend V2.1 and V2 use the same adapter and Guard code with separate pool and contract instances. Each offer is valid only for its signed market. Switching markets clears the draft.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2 or V2.1. A reader verifies the finalized transaction and displays a receipt.">
</picture>

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulations and borrower limits off-chain. Rechecks the market before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies both authorizations, pool, assets, expiry, cancellation, replay and debt shares. Enforces the spend cap, exact payout and zero remaining debt shares (the pool’s internal units of outstanding debt). Blend and the dealer exchange tokens directly. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes Stellar transaction data (XDR), checks transfers against signed terms and separates fees from payouts. |

## Verified Testnet results

All [18 bundled controlled Testnet closes](DEPLOYMENT.md#receipt-registry) ended with **zero USDC debt and zero debt shares**. A separate V2.1 video-demo settlement at L6457170 also ended debt-free.

USDC repaid is the debt cleared. XLM to dealer is the agreed payout. The remaining collateral stays in the pool, and the borrower pays the network fee separately. These controlled Testnet quotes do not establish live market prices.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1, two-dealer video demo (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.0000035 | 2.4500000 | 11.1780575 | 0.1523635 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |

In the [V2.1 close](DEPLOYMENT.md#blend-v21), Blend returned 0.0496793 USDC from the 9.05 USDC cap directly to the dealer. Compare the [verified JSON](docs/evidence/receipt-6425671.json) with the explorer transaction above.

The [V2.1 demo video](https://youtu.be/FF4q99o2bSQ) shows the two-dealer RFQ at L6457170. Both dealer wallets were controlled for the demo. [Demo receipt](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae).

A separate controlled Blend V2 Testnet run on 25 December 2026 compared two dealer offers on the [public Marketplace](https://unborrow.vercel.app/#quote-desk) and [settled the winning signed quote](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Check its [Stellar Expert transaction](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) and [archived JSON](docs/evidence/receipt-6438057.json). The borrower had zero spendable USDC and chose Dealer 2.

### Contract IDs

<details>
<summary>View Testnet contract addresses</summary>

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

The [Testnet summary](public/on-ice-summary-v1.zip) contains two transaction references and integer settlement figures. The [offline check](scripts/on-ice/NOTICE.txt) covers file integrity, the recorded references and settlement arithmetic. It can compare the figures with a separately saved receipt JSON. It does not authenticate signatures, prove inclusion in a ledger or replay simulations. The full rehearsal archive stays private because it includes local and third-party artifacts not cleared for redistribution.

<details>
<summary>Reproduce the restricted-pool summary</summary>

Reproduce the summary from the reviewed text files with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

</details>

## Market Fit

**A measurable starting segment.** [Blend Mainnet, 24 December 2026](docs/market-fit.md): 66 USDC loans → 10 withdrawal-constrained → 7 passing wallet and signing checks (zero USDC, sufficient fee balance and signing threshold). **8/10** constrained wallets held no USDC. No Mainnet signatures were requested. A local replay of private account rows reproduced the [published snapshot](docs/market-fit/snapshot.json) byte for byte.

- **24,278.88 USDC of screened debt.** Four active V2.1 loans accounted for 11,075.84 USDC and three On Ice V2 loans for 13,203.04 USDC. One loan represented **54.32%** of the total.
- **[0/7](docs/market-fit/method.md#wallet-plus-withdrawal)** could source enough USDC in one initial sale even after combining free wallet XLM with their maximum initial withdrawal at the recorded bids. Outside funds and staged repayments remain possible.
- **[26 December recheck at L66197951](docs/market-fit/method.md#26-december-recheck).** The same screen found **6 positions** with **23,716.34 USDC** outstanding.
- **[Modeled premium](docs/market-fit/sensitivity.md).** For the median loan, an atomic exit without upfront USDC cost **4.0508 XLM more** (about $0.48) than a staged exit in the model, before further dealer costs.

[DeFi Saver’s 12 November 2026 report](https://blog.defisaver.com/defi-saver-newsletter-november/) counted **$47M across 1,335 Repay transactions** since 1 October, including partial repayments. This illustrates usage of repayment tools, not Unborrow's TAM. A ledger snapshot measures outstanding positions, not their turnover over time. Additional pools and asset pairs are a possible expansion path, not current coverage.

## Scope

For [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), we built the Guard, borrower and dealer flows and receipt verification on existing Blend contracts.

| Scope | Evidence and limits |
| --- | --- |
| Public Sandbox (simulated) | Compare offers in your browser. No receipt is created. |
| Bundled Testnet closes (18) | [Through 25 December UTC](DEPLOYMENT.md#full-orbit-work), 1 V2.1 + 16 V2 (including [public RFQ L6438057](DEPLOYMENT.md#public-marketplace-rfq)) + 1 isolated On Ice. Includes historical Sandbox and wallet closes. |
| V2.1 and On Ice | V2.1 used a shared Testnet mock oracle. Its [single-dealer receipt matched the signed archive](DEPLOYMENT.md#production-verification). On Ice used fixed prices and a synthetic backstop. External liquidity was untested. Testnet results establish neither market prices nor dealer availability. |
| Standalone V2.1 demo | Controlled two-dealer quote comparison and finalized Testnet settlement, separate from the 18 bundled closes. |
| Mainnet / Security | No Mainnet deployment or independent audit. Independent dealer participation, borrower willingness to pay and sustainable dealer margins remain unvalidated. |

### Evidence index

| [Full Orbit criterion](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail#judging) | Where to check |
| --- | --- |
| Working product (30 points) | [V2.1 demo video (1:43)](https://youtu.be/FF4q99o2bSQ), [public RFQ settlement](DEPLOYMENT.md#public-marketplace-rfq) and [local startup](#how-to-run) |
| Innovation (25 points) | [Dealer-funded On Ice close](DEPLOYMENT.md#on-ice), [atomic Guard enforcing signed terms](contracts/close_quote_guard/src/lib.rs) and [offline receipt verification](scripts/check-archives.mjs) |
| Market fit (25 points) | [Mainnet screen, alternatives and economics](docs/market-fit.md) |
| Code quality (20 points) | [Guard checks](https://unborrow.vercel.app/proofs), [archive verifier](scripts/check-archives.mjs) and [tests](tests/) |

## How to run

From the root of a fresh clone or extracted archive, use Node.js 22.18+ and npm in a POSIX shell. [Example settings](.env.example) disable funding and live submission. No credentials required.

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

On 26 December 2026 we tested the [combined local candidate](DEPLOYMENT.md#candidate-checks) based on `76b4896b` with all seven funding limits at zero and live submission disabled. It shipped as [`68468aa`](DEPLOYMENT.md#rfq-settlement-release). Subsequent README and documentation edits do not change that deployed release.

| Local checks on macOS arm64 | Result |
| --- | --- |
| Node 22.22.0, npm 10.9.4 | Clean locked install, production build, typecheck and **184/184** core tests passed. **18/18** archives and both Guard configurations passed offline. All 18 decoded receipts matched Testnet RPC. |
| Playwright 1.66.0, Chromium | **310 passed** (252 app, 8 visual and receipt, 50 local review), **2 skipped** on mobile (desktop-only), **0 failed**. |
| [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](DEPLOYMENT.md#verification) byte for byte. |

## Next steps

- Validate borrower demand and test quotes from independent dealers.
- Measure actual settlement costs, dealer margins and quote acceptance against available alternatives.
- Arrange an independent review of the Guard and wallet signing flow before considering Mainnet.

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
