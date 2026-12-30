# Blend V2.1 test loan and settlement at L6524849

**30 December 2026 UTC, Stellar Testnet.** One borrower and two dealers under common control completed one close. This run is separate from the [15 RFQs on 28 December](rfq-2026-12-28/README.md), the [18 historical bundled receipts](../../DEPLOYMENT.md#receipt-registry) and the [filmed receipt](receipt-6457170.json).

[Settlement receipt](https://unborrow.vercel.app/receipt/80349af5ba0b22cefeba67a66c23b8b31b6f4d38f3ddf4b0b072b118228e2cb9?source=saved_archive) | [Five transactions and two signed offers](../../public/settlement-6524849.json) | [Offline verifier](../../scripts/check-settlement.mjs)

## Loan and comparison

The borrower posted 285 XLM and sent all 100 borrowed USDC to a separate account. At L6524782 Marketplace observed zero spendable USDC and estimated 6.5242241 XLM of withdrawal capacity. A simulated withdrawal of 238.0952905 XLM was blocked. These are operator observations. No withdrawal transaction was submitted at this stage.

Both dealer authorizations covered 967,813,323 debt share units, a 100.5 USDC repayment cap and the same original V2.1 Guard. An initial resource estimate of 0.5396566 XLM exceeded the signed fee ceiling of 0.5 XLM. A separately approved transaction extended only the existing Guard code lifetime through L9606845. The code, instance and policy stayed unchanged.

At **L6524846** both signed offers passed enforced simulation. Each projected a repayment of 100.0000855 USDC and a gross fee bid of 0.4899314 XLM.

| Dealer | Recorded ledger | Last eligible ledger | Asked XLM | Projected XLM left | Final result |
| --- | ---: | ---: | ---: | ---: | --- |
| 1 | 6524785 | 6524965 | 252.1234567 | 32.8805822 | Cancelled at L6524853 |
| 2 | 6524788 | 6524967 | 250.1234567 | 34.8805823 | Settled at L6524849 |

## Finalized transactions

| Operation on Testnet Horizon | Ledger | Bid XLM | Charged XLM | Transaction hash |
| --- | ---: | ---: | ---: | --- |
| [Open V2.1 loan](https://horizon-testnet.stellar.org/transactions/5553d177d482a03a3e63c0bb87005734f0a5e3c35c53d8768292eea450e64d42) | 6524760 | 0.0235424 | 0.0193749 | `5553d177d482a03a3e63c0bb87005734f0a5e3c35c53d8768292eea450e64d42` |
| [Extend Guard Wasm lifetime](https://horizon-testnet.stellar.org/transactions/b44f74c448336a4bf50548d6c869864dc497b3ee21ae0ce5de93ac71e9b1f8d7) | 6524845 | 0.0981086 | 0.0827790 | `b44f74c448336a4bf50548d6c869864dc497b3ee21ae0ce5de93ac71e9b1f8d7` |
| [Settle Dealer 2](https://horizon-testnet.stellar.org/transactions/80349af5ba0b22cefeba67a66c23b8b31b6f4d38f3ddf4b0b072b118228e2cb9) | 6524849 | 0.4899314 | 0.3871768 | `80349af5ba0b22cefeba67a66c23b8b31b6f4d38f3ddf4b0b072b118228e2cb9` |
| [Cancel Dealer 1](https://horizon-testnet.stellar.org/transactions/db7c279be8dd96d16fd834562f51972e71e52de2a2edbf29e49164b9e7185759) | 6524853 | 0.0713134 | 0.0607526 | `db7c279be8dd96d16fd834562f51972e71e52de2a2edbf29e49164b9e7185759` |
| [Withdraw remaining XLM](https://horizon-testnet.stellar.org/transactions/5bed9a2ef87a27017dfe678c80607841deaa9abe60c95f0b4dd5315faeeb5993) | 6524857 | 0.0028717 | 0.0012827 | `5bed9a2ef87a27017dfe678c80607841deaa9abe60c95f0b4dd5315faeeb5993` |
| **Total** | | **0.6857675** | **0.5513660** | |

Only Dealer 2 settled. Blend took **100.0000885 USDC** and refunded **0.4999115 USDC** from the cap. The dealer received **250.1234567 XLM**. The close burned all debt shares and left 252,158,612 collateral share units worth **34.8807232 XLM**. The same shares returned **34.8807692 XLM** at withdrawal. The supply index rose from 1.383285027211 to 1.383286851802 over those eight ledgers, a difference of 0.0000460 XLM on the remaining shares. The final position had zero debt, collateral and supply shares.

## Verification

Run `npm run check:settlement` from the repository root with the locked dependencies installed. No keys, account funding or network access are required. The file uses integer strings at seven decimal places for amounts and fees, and twelve decimal places for reserve indices. The summary uses display units.

The verifier checks the five signed envelopes against their result sets and the 209 linked Testnet headers from L6524760 through L6524968, one ledger past the last authorization deadline. It checks both dealer signatures, terms, simulation ledger, ranking, Guard events and states, repayment, refund and withdrawal. The historical Guard relies on the application to require status 1. This run does not establish independent pricing or contract-level status enforcement.

- Evidence SHA-256 is `32dcdbff60485391897c262f91a8952ebd015747c3579426135c812acece0d2a`.
- The [L6524968 checkpoint](https://horizon-testnet.stellar.org/ledgers/6524968) is `c05f7ee6a00ca41fcfce903ac0db3a951f54329d713a0659b5e24bcafbc38141`. Horizon headers were cross-checked against Testnet RPC for all five transaction ledgers and the checkpoint.
- The package contains public transaction XDR and the two issued, terminal, expired dealer authorizations. It excludes private request messages, wallet sessions and unused approvals. The result commitments cover contract events and return values. The recorded simulations, observations and metadata are checked for consistency. The verifier cannot independently prove consensus or rerun the historical VM.
