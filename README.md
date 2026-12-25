![UNBORROW — Close your loan on your terms](docs/assets/unborrow.svg)

# Unborrow: Close your loan on your terms

**Close your loan without upfront USDC.** Dealers compete to repay your USDC debt for a fixed XLM payout. You choose the offer and keep the remaining collateral in the pool.

Unborrow supports **Blend V2 and V2.1** on Stellar Testnet. Borrowers and dealers can connect **Varial** through [Stellar Wallets Kit](lib/wallet.ts).

[Open Unborrow](https://unborrow.vercel.app/) | [How to run](#how-to-run) | [Contract IDs](#contract-ids) | [18 receipts](DEPLOYMENT.md#receipt-registry) | [Demo video (1:43)](https://youtu.be/LXmJ-2TH-xA) | [Pitch deck (PDF)](docs/pitch-deck.pdf)

**Public Marketplace RFQ is live on Stellar Testnet.** On 25 December 2026, a borrower compared two signed offers on [Quote Desk](https://unborrow.vercel.app/#quote-desk) and closed a Blend V2 loan at [L6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). The borrower had zero spendable USDC. Dealer 2 repaid 10.0000519 USDC for 10.04 XLM. The borrower kept 29.9626393 XLM in Blend with zero debt in that pool.

To settle a request, connect a Testnet wallet with an eligible loan and invite a dealer who holds enough of the pool’s USDC to cover the full repayment cap. The borrower pays the network fee in XLM. Automatic funding is disabled. [Sandbox](https://unborrow.vercel.app/sandbox) uses demo offers and sends no transactions.

## Verify in 60 seconds

These checks need no account, wallet or signature.

1. [Try the Sandbox](https://unborrow.vercel.app/sandbox). Click **Get quotes** and switch between the two demo dealers to compare how much XLM you’d keep. **View verified proofs** opens the separate Testnet archive.
2. [Open the public RFQ receipt](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Check **Archive verified** and zero debt. Under **Transaction details**, match ledger 6438057 with [Stellar Expert](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) and compare the download with the [verified JSON](docs/evidence/receipt-6438057.json).
3. [Check the On Ice proof](https://unborrow.vercel.app/proofs/on-ice). Compare the pool’s blocked flash loan in **Simulation comparison** with the confirmed close in **Settlement details**.

**V2.1 evidence.** [Open the V2.1 receipt](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) and expand **Transaction details**. One dealer received 22.5 XLM at [L6425671](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5). Compare the download with the [verified JSON](docs/evidence/receipt-6425671.json).

## Problem

How do you repay a loan with collateral you can’t withdraw first?

In the earlier [Testnet example at L6420845](DEPLOYMENT.md#v2-rfq), the borrower’s wallet had **0 spendable USDC**. A [direct withdrawal of 25 XLM](docs/evidence/rfq-6420845.json) failed Blend’s health check in simulation. The test showed how those same 25 XLM could pay a dealer to close the loan. It did not assess the borrower’s access to USDC elsewhere.

## How it works

1. The borrower invites dealers to a request for quotes (RFQ) and sets limits on the collateral payout and the network fee.
2. Each dealer offers to cover the debt up to a USDC cap for a fixed amount of XLM. The desk compares eligible signed offers by collateral retained, then by maximum fee.
3. The borrower selects an offer, reviews the simulation and signs the close. In one atomic Soroban transaction, Blend applies the repayment before releasing the XLM. If a [Guard check fails](contracts/close_quote_guard/src/tests.rs), the transfers roll back. A failed transaction included in a ledger can still incur a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

## How funds move

In the V2 RFQ at L6420845, Dealer 1 asked for 25.2 XLM. The borrower chose **Dealer 2 at 25 XLM**. Only Dealer 2 funded the close and received the unused USDC back from Blend. The borrower paid the network fee separately in XLM.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/funds-mobile.svg">
  <img src="docs/assets/funds.svg" alt="At ledger 6420845 Dealer 2 sent 10.05 USDC and received 0.0499371 USDC back plus 25 XLM. The borrower kept 15.0271960 XLM in Blend and paid a separate 0.0436238 XLM network fee.">
</picture>

## Architecture

This diagram follows V2. V2.1 uses the same adapter and Guard code with a different pool and Guard instance. When both positions exist, the selector changes the position and clears the draft. An offer is valid only for its signed market.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.svg">
  <img src="docs/assets/architecture.svg" alt="Wallets exchange quotes through the desk. After borrower approval, the Soroban Guard calls Blend V2. A reader verifies the finalized transaction and displays a receipt.">
</picture>

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulations and borrower limits off-chain. Checks the selected market again before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Checks both authorizations, pool, assets, expiry, cancellation, replay and debt shares. Enforces the spend cap, exact payout and zero remaining debt shares. Tokens move directly between Blend and the dealer. The Guard takes no custody and does not check pool status at execution. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes transaction data (XDR), checks transfers against the signed terms and separates the network fee from the payout. |

## Verified Testnet results

All [18 controlled Testnet closes](DEPLOYMENT.md#receipt-registry) ended with **zero USDC debt and zero debt shares**. Sixteen used Blend V2, one used the isolated On Ice pool and one used V2.1.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |

The [V2.1 receipt](DEPLOYMENT.md#blend-v21) shows a 9.05 USDC cap. Blend returned 0.0496793 USDC directly to the dealer in the same transaction. The 13.5101530 XLM remained in the borrower’s position at settlement.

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

## How to run

From the root of a fresh clone or extracted source archive, use Node.js 22.18+ and npm in a POSIX shell. The [example settings](.env.example) disable funding and live RFQ submission. No credentials are required.

~~~sh
npm ci --no-audit --no-fund
cp .env.example .env
npm run dev
~~~

Open [Proofs](http://127.0.0.1:3000/proofs), the [V2.1 receipt](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or the [public V2 RFQ receipt at L6438057](http://127.0.0.1:3000/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Stop the server with Ctrl+C before running the checks below in order.

~~~sh
npm run check:archives
npm run check:guard
npm run test:core
npm run build
npm run typecheck
npx playwright install --only-shell chromium
export CLOSE_QUOTE_PUBLIC_URL='' CLOSE_QUOTE_SCREENSHOT_DIR=''
npx playwright test -c playwright.exit.config.ts 'tests/(?!local-review[.]|receipts[.])'
npm run test:visual
npx playwright test -c playwright.review.config.ts
~~~

The browser commands cover each local suite once. Keep ports 3219, 3100 and 3220 free. Fixture wallets handle signing tests. Receipt tests can read existing Testnet transactions. The live Sandbox and settlement scripts require separate approval.

| Acceptance environment | Result |
| --- | --- |
| macOS arm64, Node 22.22.0, npm 10.9.4, 25 December 2026 | Clean locked install, production build and typecheck passed. **170/170** core tests, **18/18** archived closes and both Guard configurations passed offline. All 18 decoded receipts also matched Testnet RPC. |
| macOS arm64, Node 22.22.0, Playwright 1.66.0, Chromium | **248** app tests, **8** visual and receipt tests, **50** local review tests passed. Two desktop-only cases skip on mobile. **306 passed, 2 skipped, 0 failed.** |
| macOS arm64, [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](DEPLOYMENT.md#verification) byte for byte. |

## Market Fit

On 24 December 2026, we screened 66 USDC loans across Blend Fixed V2 and V2.1 on Stellar Mainnet. Ten positions were structurally constrained; eight associated addresses held no USDC in the observed wallet. Seven positions passed our defined wallet and signing prerequisites (screening only, not Mainnet signatures), representing 24,278.88 USDC in outstanding debt. Three of the seven positions (13,203.04 USDC) were in Fixed V2, which was On Ice at the snapshot.

Collateral-funded loan management is already an established category. [DeFi Saver reported $47 million across 1,335 Repay transactions](https://blog.defisaver.com/defi-saver-newsletter-november/) from 1 October through its November 2026 report. Unborrow brings dealer-funded, competitively quoted loan exits to Blend, with a single atomic settlement after quote acceptance and no upfront USDC from the borrower. Our static median-case model showed no shared price savings. Unborrow runs on Testnet and demand and dealer economics remain unvalidated. [Market Fit, alternatives and methodology](docs/market-fit.md).

## Scope

Work for [Full Orbit (14–29 December 2026)](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules) covered the Guard, borrower and dealer flows, and receipt verification. The Blend lending contracts already existed. [Evidence through 25 December UTC](DEPLOYMENT.md#full-orbit-work) includes wallet and historical Sandbox closes, the isolated On Ice rehearsal, a single-dealer V2.1 close and the [public two-dealer V2 RFQ](DEPLOYMENT.md#public-marketplace-rfq).

- **Public Sandbox** compares example offers in the browser. Choosing a dealer sends no transaction and creates no receipt. Testnet prices do not establish market value or dealer availability.
- **On Ice** used an isolated pool with fixed prices and a synthetic backstop. External liquidity was untested.
- **Blend V2.1** settled one single-dealer RFQ on Testnet. The shared Testnet mock oracle does not establish a market price. The [public receipt matched the signed archive](DEPLOYMENT.md#production-verification).

No Mainnet deployment or independent audit is claimed.

### Judging criteria

| [Full Orbit criterion](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail#judging) | Where to check |
| --- | --- |
| Working product (30 points) | [Demo video (1:43)](https://youtu.be/LXmJ-2TH-xA), [public RFQ settlement](DEPLOYMENT.md#public-marketplace-rfq) and [local startup](#how-to-run) |
| Innovation (25 points) | [Dealer-funded close while the pool was On Ice](DEPLOYMENT.md#on-ice) |
| Market fit (25 points) | [Dated Mainnet screen (7 of 66 loans, 24,278.88 USDC), alternatives and economics model](docs/market-fit.md) |
| Code quality (20 points) | [Guard checks](https://unborrow.vercel.app/proofs), [archive verifier](scripts/check-archives.mjs) and [tests](tests/) |

## Next steps

- Test quotes from independently funded dealers and compare payouts, fees and XLM retained by the borrower.
- Arrange an independent review of the Guard and wallet signing flow before considering Mainnet.

## Team

**Leonid Koshelkin** — Founder & Builder. [Portfolio](https://leonidkoshelkin.com/) | [X @Moodpeacker](https://x.com/Moodpeacker)

## Repository map

[App](app/) | [RFQ logic](lib/exit/) | [Guard](contracts/close_quote_guard/) | [Receipt decoder](lib/receipts.ts) | [Signed records](records/receipts/) | [Documentation](docs/)

Unborrow is independent of the Stellar Development Foundation.

## License

The [Apache License 2.0](LICENSE) covers Unborrow’s original application code, tests and Rust Guard contract. Third-party components and fonts retain their own licenses. This grant excludes names, logos, other artwork, documentation and archived evidence. See [Third-party terms and scope](THIRD-PARTY.md) and the [notices](public/third-party-notices.txt).
