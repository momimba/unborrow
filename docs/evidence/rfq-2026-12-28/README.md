# Two signed offers per RFQ

**Stellar Testnet, Blend V2.1, 28 December 2026 UTC**

Fifteen controlled RFQs produced 30 signed dealer offers, 15 settlements and 15 cancellations. Each loan had a separate opening and residual withdrawal. The same operator controlled the four accounts and set both prices. These runs test settlement mechanics. They do not measure independent dealer competition, demand or realized savings against the alternative.

## Verify offline

From the repository root with its locked dependencies installed, run `npm run check:rfq` on Node 22.22.0. This verifies the package and runs tamper tests. Run `npm run check:archives` for the separate signed receipt registry. Neither command needs a wallet, RPC connection or signing key.

The standalone ZIP includes a bundled verifier. Extract it, change into its top-level directory and run the following command. No package installation is needed.

```sh
node --permission --allow-fs-read=. verify.cjs
```

The [round index](../rfq-v21.json) lists both quote hashes, settlement amounts and all 60 transaction hashes. Round [04](04/comparison.json) shows a 100 USDC loan. The signed offers requested 252.1234567 and 250.1234567 XLM. Both passed enforced simulation at ledger 6484074. Only the second offer settled, at 6484077. The first was cancelled at 6484080. The remaining collateral was withdrawn at 6484085.

## Contents

Each numbered directory contains three files. Token amounts and fees use integer strings in units of 10⁻⁷. The reserve indices use 10⁻¹². The public index uses decimal display amounts.

| File | Material preserved |
| --- | --- |
| [comparison.json](04/comparison.json) | Comparison time, ledger, limits, debt, both ranked offers, both signed dealer entry XDRs, exact terms, observation ledgers and authorization digests |
| [enforced-simulations.json](04/enforced-simulations.json) | Both original unsigned outer envelopes containing the signed dealer authorizations, enforce flags, result XDR, resources, contract events and the relevant simulated Guard and Blend updates |
| [transactions.json](04/transactions.json) | Signed opening, settlement, cancellation and withdrawal envelopes, transaction results, ledger result sets, committed success preimages, selected pool updates and the two terminal Guard rows |

[manifest.json](manifest.json) pins the public files and identifies the original inputs by SHA-256. The [exporter](../../../scripts/export-rfq.mjs) reads only the known source collection and refuses to overwrite an existing output directory. All 15 source directories contained both signed entries, comparison files, simulation pairs and transaction XDR. All 15 original close archives matched the existing bundled receipts byte for byte. There were no missing artifacts in those categories.

These files are field selections from the original records. Private account observations, session material, RFQ request messages and their signatures, funding records, diagnostic traces, unrelated state and unused signing attempts are excluded. Public Testnet addresses remain in the signed data. Only the 30 issued, terminal and expired authorizations are included. The export checks the original borrower's signature over the recorded message digest locally. Readers can verify the dealer signatures and signed transaction envelopes here. They cannot reconstruct or independently authenticate the private RFQ message from this package.

## What the verifier establishes

1. The [replay](../../../scripts/rfq-proof.mjs) checks the published round index, payload digests, pinned Testnet network, Guard, pool and asset pair. It rebuilds the exact quote hashes and authorization trees. It verifies both Ed25519 signatures, nonces, deadlines, debt shares, caps, payouts and the nested Blend and USDC calls. The binary entry digest and the digest of its base64 text are distinct checks.
2. Both simulations must use upgraded authorization in enforce mode, agree with the comparison ledger and close time, return the correct quote hash and show consistent debt, reserve rates, events and position updates. The verifier recalculates both gross fee bids, rounded share burns, retained collateral and the ranking after wallet fees. A simulated `Settled` row records what would happen if that offer ran.
3. The verifier checks each actual envelope signature and transaction hash against the ledger result set. It checks each result set against the header and the event and return-value commitment against the successful operation. It matches one winner to the original signed entry and the other quote to a signed cancellation, checks both persistent terminal rows, then checks the withdrawal and empty final position.
4. [headers.json](headers.json) contains 658 consecutive Testnet ledger headers from 6483853 through 6484510. These supplemental headers were retrieved from Horizon Testnet on 30 December. The original final snapshot at 6484424 preceded the last expiry at 6484509. The chain ends one ledger later. The final hash was cross-checked with Stellar Testnet RPC `getLedgers` and pinned as `22c64ec60b15b98ada4e4e8e79c2175c629f92427b428a482e1fed88d961dc27`.

The header chain is checked against that specific checkpoint. It does not independently prove consensus. Simulation responses, observed storage rows and comparison timestamps are records from the operator and RPC. The verifier checks their consistency with signed terms and committed events. It does not rerun historical Soroban state or prove that both offers could have settled together. Only the selected offer executed in each round.
