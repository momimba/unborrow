# Unborrow on Stellar Testnet

[README](README.md) | [Contract IDs](#contract-ids) | [V2 RFQ](#v2-rfq) | [On Ice](#on-ice) | [V2.1](#blend-v21) | [Receipt registry](#receipt-registry) | [Verification](#verification) | [Release checklist](#release-checklist)

**17 controlled Testnet closes through 24 December 2026 UTC.** Fifteen used Blend V2. One used an isolated On Ice pool. One used Blend V2.1 with a single dealer. The count covers transactions. A participant could take part in several closes. Public live submission is disabled. This record makes no Mainnet deployment or independent audit claim.

## Contract IDs

| Role | Stellar Testnet contract |
| --- | --- |
| V2 RFQ Guard | [`CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB`](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB) |
| V2 RFQ pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) |
| V2.1 Guard | [`CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC`](https://stellar.expert/explorer/testnet/contract/CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC) |
| V2.1 pool | [`CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q`](https://stellar.expert/explorer/testnet/contract/CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q) |
| On Ice Guard | [`CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL`](https://stellar.expert/explorer/testnet/contract/CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL) |
| On Ice pool | [`CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q`](https://stellar.expert/explorer/testnet/contract/CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q) |
| USDC debt | [`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`](https://stellar.expert/explorer/testnet/contract/CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU) |
| XLM collateral | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

All three pools use the same Testnet assets. The [market registry](lib/exit/market.ts) binds each supported Guard and pool to the reserve order, asset IDs, oracle and status policy. V2 and V2.1 use XLM at index 0 and USDC at index 3. The [On Ice reader](lib/on-ice.ts) accepts only the isolated historical proof. The network passphrase is `Test SDF Network ; September 2015`.

| Executable | SHA-256 |
| --- | --- |
| [Close Quote Guard](evidence/close_quote_guard.wasm) | `c58ae7692016e22625e4f250304f939efe382d482ede0bbaa1a3bcf3fd84dd1b` |
| [Blend pool V2.0.0](evidence/on-ice-rehearsal.json) | `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` |

The [V2 deployment record](evidence/stage2-deployment.json) contains the Guard upload at [L6349017](https://stellar.expert/explorer/testnet/tx/7d2e62ed01b9eed6e289b3ef04e52efa4081ab74dab013d98a5f4c692440eb9b) and instance creation at [L6349018](https://stellar.expert/explorer/testnet/tx/c59ddffd1587c71022f40c4696dd03a2e4ac834ea055915011daae69f96cd3cf). The constructor binds the pool, USDC and XLM. The stored debt reserve index is 3. The separate [V2.1 instance](evidence/v21-guard-6424626.json) was created at [L6424626](https://stellar.expert/explorer/testnet/tx/fff4cb2ebef483650b6371062a4688a669dce2becd7394672587115f2ee919ae) using the existing Guard executable. It binds the V2.1 pool to the same assets and debt index.

### Authorization and settlement

- The [borrower](lib/auth.ts) signs the transaction envelope as source account. Its source-account authorization covers `execute_close(quote)` and the specific nested Blend `submit` call.
- The [dealer](lib/codec.ts) signs a Soroban address V2 authorization for that quote and the same nested call, including the USDC transfer from the dealer to the pool for the full cap. The quote binds the market, parties, assets, raw debt shares, cap, XLM payout, expiry ledger and nonce. The borrower signs the final transaction fee bid.
- The [Guard](contracts/close_quote_guard/src/lib.rs) calls `submit(borrower, dealer, dealer, requests)` once. The requests repay USDC, then withdraw collateral. Blend returns excess USDC directly to the dealer and sends the agreed XLM to that same dealer. The Guard takes no custody. It checks both authorizations, replay and cancellation state, shares, net spend and exact payout. Failure rolls back the transfers. A failed transaction included in a ledger may still pay a [network fee](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).
- The desk accepts Admin Active (0) for V2 and Backstop Active (1) only for the pinned V2.1 pair. It checks eligibility during discovery and RFQ creation and repeats the V2.1 [preflight before dispatch](lib/exit/settlement.ts). **The Guard does not check pool status at execution.** A ledger can close after the last read.
- A guaranteed refusal before dispatch is shown as **Not submitted**. Creating a new RFQ requires fresh eligibility and authorization. An unknown outcome stays **Pending** and can only be reconciled by the original transaction hash. The application never resends it.

## V2 RFQ

**24 December 2026, 15:58:04 UTC, [L6420845](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a)** | [Saved receipt](https://unborrow.vercel.app/receipt/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a?source=saved_archive) | [Finalized XDR](records/receipts/full-orbit-6420845.json)

- **Before settlement.** At L6420775 the borrower had 0 spendable USDC. Direct withdrawals of 25 and 25.2 XLM both failed the pool health check in simulation (`InvalidHf`, 1205). The two unsigned close simulations passed. The [observations](docs/evidence/rfq-6420845.json) preserve the distinction between those simulations and the signed transaction.
- **Selected terms.** Dealer 1 requested 25.2 XLM. The borrower chose Dealer 2 at 25 XLM. The selected quote identifier (`quoteHash`) is `2ccd7c64b4cd3f80155532cec6b351ebb4f59d87ee87d3472c7d0aaa3974c0ad`. Contract addresses are listed [above](#contract-ids).
- **Settlement.** The signed envelope includes only the selected dealer alongside the borrower. The follow-up balance check at L6421019 found no change to Dealer 1’s USDC or XLM. The earlier close at [L6419429](https://stellar.expert/explorer/testnet/tx/b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab) is a separate transaction.
- **Provenance.** The [original JSON](docs/evidence/receipt-6420845.json) records `live_rpc`. The [public JSON](https://unborrow.vercel.app/api/receipts/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a?source=saved_archive) comes from saved XDR. Only `verificationSource` differs. Both describe the same close.

## On Ice

**21 December 2026, 13:19:26 UTC, [L6367102](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930)** | [Rehearsal](https://unborrow.vercel.app/proofs/on-ice) | [Finalized XDR](records/receipts/on-ice.json)

The position opened at [L6367099](https://stellar.expert/explorer/testnet/tx/b43e13b99d7942ac464cbc535653c24d212be032867d8b6e9685786df1215f9f). The administrator [changed the pool status](records/on-ice-status.json) from Admin Active (0) to On Ice (3) at [L6367100](https://stellar.expert/explorer/testnet/tx/88fb05ac2a3aaa4c337c39aa9d086e8422a7a7558bdb92a281236ed228718eda). The same 100.5 USDC flash loan from that pool succeeded in simulation while active and failed in simulation while On Ice (`InvalidPoolStatus`, 1206).

A dealer with pre-funded USDC then closed the position on-chain. No new borrowing was required. The [rehearsal record](evidence/on-ice-rehearsal.json) documents fixed oracle prices and a synthetic backstop. External lenders and alternative sources of liquidity were outside the test.

## Blend V2.1

**24 December 2026, 22:40:14 UTC, [L6425671](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5)** | [Local saved receipt](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | [Verified JSON](docs/evidence/receipt-6425671.json) | [Finalized XDR](records/receipts/blend-v21-6425671.json)

The borrower opened this position with 36 XLM collateral and 9 USDC principal. One pre-funded dealer signed the offer for a 15-minute RFQ. The dealer offered to repay up to 9.05 USDC for 22.5 XLM. This close did not compare rival prices. The separate two-dealer result is [L6420845](#v2-rfq).

- **Before signing.** The offer was recorded at L6425637. The earliest eligible ledger was L6425642 and the first observed ready state was L6425643. Selection followed at L6425658. The enforce simulation ran at L6425661 and the status read at L6425664 returned 1. These are preflight observations. Blend’s shared Testnet mock oracle supplies test inputs only.
- **Signed terms.** The [V2.1 CPU allowance](lib/exit/comparison.ts) adds 10,000 instructions and their cost of 3 stroops before fixing the hash. The [adapter](lib/exit/network.ts) verifies network compute settings. The resource and fee checks retain the 0.5 XLM RFQ ceiling. The signed maximum was 0.0520481 XLM and expiry was L6425732.
- **Settlement.** Dealer `GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ` funded the repayment. Raw debt shares fell from 87,336,876 to zero. The borrower retained 100,105,060 raw collateral shares. The verified quote hash is `cbd387a0573cac2da63a943b285abefc945aab305b053aa4401de01b4e34be59`.
- **Provenance.** The [original projection](docs/evidence/receipt-6425671.json) reports `saved_archive`. It matches the independently decoded signed record. A separate [Testnet lookup](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) confirmed the same successful transaction and ledger. This candidate includes the receipt locally. The public route remains on the [post-deployment checklist](#post-deployment-checks).

## Settlement amounts

All three examples ended with **0.0000000 USDC outstanding and 0 raw debt shares**. Collateral is the value of the remaining Blend shares at the closing ledger.

| Flow | V2 RFQ (L6420845) | On Ice (L6367102) | V2.1 (L6425671) |
| --- | ---: | ---: | ---: |
| Dealer repayment cap (USDC) | 10.0500000 | 100.5000000 | 9.0500000 |
| Returned to dealer (USDC) | 0.0499371 | 0.4999991 | 0.0496793 |
| Net repayment (USDC) | 10.0000629 | 100.0000009 | 9.0003207 |
| Payout to dealer (XLM) | 25.0000000 | 250.1234567 | 22.5000000 |
| Borrower collateral left in Blend (XLM) | 15.0271960 | 34.8765433 | 13.5101530 |
| Borrower fee debit (XLM) | 0.0552216 | 0.3116584 | 0.0519581 |
| Fee refund (XLM) | 0.0115978 | 0.0406331 | 0.0108887 |
| Net network fee (XLM) | 0.0436238 | 0.2710253 | 0.0410694 |

For the two-dealer V2 RFQ, `10.0500000 − 0.0499371 = 10.0000629 USDC` paid the accrued debt. The borrower paid Stellar `0.0552216 − 0.0115978 = 0.0436238 XLM`. This network expense includes rent and is separate from the 25 XLM dealer payout. The RFQ envelope’s maximum fee bid was 0.0553116 XLM.

For V2.1, the dealer spent `9.0500000 − 0.0496793 = 9.0003207 USDC`. The borrower paid `0.0519581 − 0.0108887 = 0.0410694 XLM` after the fee refund, including 0.0379278 XLM of rent. The signed maximum, initial debit and final fee are distinct amounts.

## Receipt registry

Each ledger opens an archive-only receipt. For V2.1, [start the local app](README.md#how-to-run) first. The hash opens the matching Testnet transaction. Dates are in December 2026 UTC. Each JSON file contains the signed envelope, result and result metadata. All rows use the same [archive verifier](scripts/check-archives.mjs). Only successful closes in [records/receipts](records/receipts/) count toward the total.

### Blend V2 (15 closes)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6420845](https://unborrow.vercel.app/receipt/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a?source=saved_archive) | 24 Dec | [JSON](records/receipts/full-orbit-6420845.json) | [`022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a`](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) |
| [6419429](https://unborrow.vercel.app/receipt/b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab?source=saved_archive) | 24 Dec | [JSON](records/receipts/full-orbit.json) | [`b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab`](https://stellar.expert/explorer/testnet/tx/b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab) |
| [6382475](https://unborrow.vercel.app/receipt/2bfd37cc81cac581acc589a07bc77c4bcdbe41e854598b5564cb081ce9990bca?source=saved_archive) | 22 Dec | [JSON](records/receipts/cold-final.json) | [`2bfd37cc81cac581acc589a07bc77c4bcdbe41e854598b5564cb081ce9990bca`](https://stellar.expert/explorer/testnet/tx/2bfd37cc81cac581acc589a07bc77c4bcdbe41e854598b5564cb081ce9990bca) |
| [6382455](https://unborrow.vercel.app/receipt/afa82fe2f3b7c8069e57801ed27dd7c5d53bdc4e20ad616cc38ed29dcd2b70ae?source=saved_archive) | 22 Dec | [JSON](records/receipts/warm-final.json) | [`afa82fe2f3b7c8069e57801ed27dd7c5d53bdc4e20ad616cc38ed29dcd2b70ae`](https://stellar.expert/explorer/testnet/tx/afa82fe2f3b7c8069e57801ed27dd7c5d53bdc4e20ad616cc38ed29dcd2b70ae) |
| [6382398](https://unborrow.vercel.app/receipt/ddcb3a9838ffcb2b8895da4047d2e778b5277dffd81a6ac722086b806d424184?source=saved_archive) | 22 Dec | [JSON](records/receipts/cold-b2.json) | [`ddcb3a9838ffcb2b8895da4047d2e778b5277dffd81a6ac722086b806d424184`](https://stellar.expert/explorer/testnet/tx/ddcb3a9838ffcb2b8895da4047d2e778b5277dffd81a6ac722086b806d424184) |
| [6382349](https://unborrow.vercel.app/receipt/c62067f2581e09b93a00f2c244592f56781e94c816f138d8f4b55c508842030e?source=saved_archive) | 22 Dec | [JSON](records/receipts/cold-b.json) | [`c62067f2581e09b93a00f2c244592f56781e94c816f138d8f4b55c508842030e`](https://stellar.expert/explorer/testnet/tx/c62067f2581e09b93a00f2c244592f56781e94c816f138d8f4b55c508842030e) |
| [6382315](https://unborrow.vercel.app/receipt/3c33e90479060cee4a68d2f149760029b9c2ce207aa12851a7e4f873e4ed029f?source=saved_archive) | 22 Dec | [JSON](records/receipts/warm-a.json) | [`3c33e90479060cee4a68d2f149760029b9c2ce207aa12851a7e4f873e4ed029f`](https://stellar.expert/explorer/testnet/tx/3c33e90479060cee4a68d2f149760029b9c2ce207aa12851a7e4f873e4ed029f) |
| [6382279](https://unborrow.vercel.app/receipt/847417b8a598c7cfdce947735f277b2d139f3a07eefc84ddc027ad44f6b16139?source=saved_archive) | 22 Dec | [JSON](records/receipts/cold-a.json) | [`847417b8a598c7cfdce947735f277b2d139f3a07eefc84ddc027ad44f6b16139`](https://stellar.expert/explorer/testnet/tx/847417b8a598c7cfdce947735f277b2d139f3a07eefc84ddc027ad44f6b16139) |
| [6382243](https://unborrow.vercel.app/receipt/b5288c4de50d75aa9e2b4a17273d6f0442537b1b66bcd4fe0f7a0dc7b347eaa5?source=saved_archive) | 22 Dec | [JSON](records/receipts/warm-b.json) | [`b5288c4de50d75aa9e2b4a17273d6f0442537b1b66bcd4fe0f7a0dc7b347eaa5`](https://stellar.expert/explorer/testnet/tx/b5288c4de50d75aa9e2b4a17273d6f0442537b1b66bcd4fe0f7a0dc7b347eaa5) |
| [6381316](https://unborrow.vercel.app/receipt/ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914?source=saved_archive) | 22 Dec | [JSON](records/receipts/rfq.json) | [`ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914`](https://stellar.expert/explorer/testnet/tx/ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914) |
| [6351607](https://unborrow.vercel.app/receipt/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df?source=saved_archive) | 20 Dec | [JSON](records/receipts/run1-tight.json) | [`cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df`](https://stellar.expert/explorer/testnet/tx/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df) |
| [6350851](https://unborrow.vercel.app/receipt/82ca09b8ba1f465d7b60eaba0ee46fdc48cf79155e4649bf8d3e3b9f062eae71?source=saved_archive) | 20 Dec | [JSON](records/receipts/gate2-sandbox.json) | [`82ca09b8ba1f465d7b60eaba0ee46fdc48cf79155e4649bf8d3e3b9f062eae71`](https://stellar.expert/explorer/testnet/tx/82ca09b8ba1f465d7b60eaba0ee46fdc48cf79155e4649bf8d3e3b9f062eae71) |
| [6350749](https://unborrow.vercel.app/receipt/ca3d18d4cbc72d78e85265a6f27dd9fa64d782a5b91615ded0368532d9d55a0f?source=saved_archive) | 20 Dec | [JSON](records/receipts/gate2-wallet.json) | [`ca3d18d4cbc72d78e85265a6f27dd9fa64d782a5b91615ded0368532d9d55a0f`](https://stellar.expert/explorer/testnet/tx/ca3d18d4cbc72d78e85265a6f27dd9fa64d782a5b91615ded0368532d9d55a0f) |
| [6349239](https://unborrow.vercel.app/receipt/556b8f84adffa1240566dcb862542ec2cedf096b25d2eced6810d0f918313212?source=saved_archive) | 20 Dec | [JSON](records/receipts/stage3-playwright.json) | [`556b8f84adffa1240566dcb862542ec2cedf096b25d2eced6810d0f918313212`](https://stellar.expert/explorer/testnet/tx/556b8f84adffa1240566dcb862542ec2cedf096b25d2eced6810d0f918313212) |
| [6349173](https://unborrow.vercel.app/receipt/03f59e78e2e0d2eb71a72dd8f60dd016de95e5c539d4dbcef2fc9bb0a14fb150?source=saved_archive) | 20 Dec | [JSON](records/receipts/stage3-wallet.json) | [`03f59e78e2e0d2eb71a72dd8f60dd016de95e5c539d4dbcef2fc9bb0a14fb150`](https://stellar.expert/explorer/testnet/tx/03f59e78e2e0d2eb71a72dd8f60dd016de95e5c539d4dbcef2fc9bb0a14fb150) |

### Isolated On Ice (1 close)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6367102](https://unborrow.vercel.app/receipt/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930?source=saved_archive) | 21 Dec | [JSON](records/receipts/on-ice.json) | [`94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930`](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) |

### Blend V2.1 (1 close)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | 24 Dec | [JSON](records/receipts/blend-v21-6425671.json) | [`9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5`](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) |

## Verification

After [installing dependencies](README.md#how-to-run), run the offline checks from the repository root.

~~~sh
npm run check:archives
npm run check:guard
~~~

1. The [manifest](records/archives.sha256) covers the 17 closes plus four supporting files for [Guard checks](records/guard-checks.json), the [status change](records/on-ice-status.json), a [tight position](records/sandbox/tight.json) and the [On Ice rehearsal](evidence/on-ice-rehearsal.json). The decoder checks hashes, signatures, authorizations, events, transfers, fee accounting and debt clearance.
2. The Guard check compares the included Wasm bytes with the upload, verifies both pinned market constructors and checks [five finalized rejections](evidence/stage2-verification.json) for missing borrower or dealer authorization, an impossible payout, a cancelled quote and a replay. Those failures, deployment transactions and other supporting records are excluded from the count.

The [archive checks](scripts/check-archives.mjs) require the exact V2.1 hash, ledger, pair, asset and transfer path, signed fee, amount breakdown, zero debt and zero debt shares. [Negative tests](tests/receipts.test.mjs) reject crossed markets and substituted XDR. The On Ice exception is restricted to its original hash and isolated contracts.

To reproduce the Guard binary, use [Rust 1.100.1](rust-toolchain.toml) with the `wasm32v1-none` target and [Stellar CLI 30.1.0](https://github.com/stellar/stellar-cli/releases/tag/v30.1.0). The optimized build matched the uploaded 8,906-byte Wasm byte for byte.

~~~sh
stellar contract build --locked --out-dir target/guard
cmp target/guard/close_quote_guard.wasm evidence/close_quote_guard.wasm
~~~

For a **read-only network comparison**, run `npm run check:receipts` while Testnet history is available. All 17 decoded records matched RPC on 24 December 2026 UTC. Horizon confirmed the signed envelopes, results and fees but omitted `result_meta_xdr`. It could not verify full metadata independently.

For L6425671 the archived envelope and result XDR matched RPC byte for byte. The metadata differed in the ordering of ledger changes and the node’s `core_metrics.invoke_time_nsecs` diagnostic. The decoded changes, events, amounts and fee accounting matched. The original signed record and its checksum are preserved. A separate RPC read at L6426249 confirmed the V2.1 instance configuration and both executable hashes. Saved evidence can be checked after history expires, but does not independently establish ledger consensus. Testnet resets can invalidate live links.

## Full Orbit work

Work evidenced during the [14–29 December 2026 competition](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), through 24 December UTC. Blend V2, Stellar and wallet software are existing integrations.

| Date in December (UTC) | Unborrow work and evidence |
| --- | --- |
| 20 | Deployed and exercised the [Guard](evidence/stage2-deployment.json), including cancellation and rejection cases. Recorded wallet, browser, Sandbox and tight-position closes at L6349173–L6351607. |
| 21 | Compared active and On Ice behavior and settled the [isolated position](#on-ice). |
| 22 | Recorded the [two-dealer close](records/receipts/rfq.json) at L6381316, followed by seven Sandbox closes using prepared and freshly opened positions. |
| 24 | Recorded V2 closes at [L6419429](records/receipts/full-orbit.json) and [L6420845](records/receipts/full-orbit-6420845.json). Checked the [borrower’s selection](#v2-rfq) against the final receipt. |
| 24 | Bound the same Guard Wasm to the V2.1 pool at [L6424626](evidence/v21-guard-6424626.json). Verified market isolation, the CPU reserve and one [single-dealer close](#blend-v21) at L6425671. |

## Mainnet screening

The [Market Fit study](docs/market-fit.md) covers the 24 December 2026 Mainnet snapshot at L66172327. Seven of 66 loans passed the wallet and signing screen, with 24,278.88 USDC in outstanding debt. No Mainnet signatures were requested. The [methodology and snapshot](docs/market-fit/method.md) support arithmetic checks offline. The Testnet receipts count controlled transactions separately.

## Candidate checks

Docker Linux amd64 passed a clean locked install, build, typecheck, 161 core tests, 17 archive checks and both Guard configurations. Native macOS arm64 passed 23 Guard tests and 304 Playwright cases, with two desktop-only cases skipped on mobile. [Commands and environments](README.md#how-to-run) describe the checks. The browser suites use fixtures for signing and exclude the two network-writing scenarios. These are local results. No Vercel deployment was performed.

## Release checklist

A separate authorization is required before committing, pushing, deploying or submitting the project. The existing public site runs the previous release.

- [ ] Match the staged paths, modes and SHA-256 digests to the reviewed source archive. Include [LICENSE](LICENSE), [notices](public/third-party-notices.txt), the [market study](docs/market-fit.md), its [methodology and snapshot](docs/market-fit/method.md), tests and signed records. Preserve the local [review directory](public/review/index.html) for the [browser suite](tests/local-review.spec.ts).
- [ ] Confirm the offline checks above and a clean source tree. After commit approval, record the commit ID and check its tree against the reviewed files. Check automatic deployment settings before any push.
- [ ] In that checkout, run `npm run --silent release:manifest -- --files`. Compare its 191 deployment inputs with the approved path list and digests. Verify the source upload against [the allowlist](.vercelignore). Exclude the local review page, dependencies, all local configuration and generated builds.
- [ ] Confirm the existing project and domain `unborrow.vercel.app`. Require `EXIT_TESTNET_SUBMISSION=disabled`, `SANDBOX_GLOBAL_DAILY_LIMIT=0`, `SANDBOX_WARM_DAILY_LIMIT=0` and `SANDBOX_POOL_AFTER=0`. Remove any temporary override from the proposed deployment configuration. Record the previous deployment ID for rollback. Deploy from source only after deployment approval.

## Post-deployment checks

These checks remain open. Use a signed-out browser and read-only requests. Stop on any mismatch. Do not start a funded session, create a quote or sign a transaction.

- [ ] Check the actual deployment ID, domain, runtime submission flag and both zero funding budgets. Verify there is no live override or reference to a private Preview host in public links, redirects or served assets.
- [ ] Open [Unborrow](https://unborrow.vercel.app/), [Sandbox](https://unborrow.vercel.app/sandbox), [Proofs](https://unborrow.vercel.app/proofs) and [On Ice](https://unborrow.vercel.app/proofs/on-ice) in both themes on desktop and mobile. Expand Guard checks and verify five on-chain rejections. Confirm the [served notices](https://unborrow.vercel.app/third-party-notices.txt) match the [source](public/third-party-notices.txt).
- [ ] Verify all [17 receipts](#receipt-registry) and all 17 JSON downloads anonymously. For each hash, use `/receipt/<hash>?source=saved_archive` and `/api/receipts/<hash>?source=saved_archive`. Match the signed record, market, ledger, amounts, net fee, zero debt and zero debt shares. Check archive provenance separately from any earlier RPC read.
- [ ] Open the [V2.1 receipt](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive). Require **Archive verified** and compare the entire downloaded JSON with the [local verified receipt](docs/evidence/receipt-6425671.json). Match L6425671, the [V2.1 hash and contracts](#blend-v21), one dealer, 9.05 USDC cap, 9.0003207 USDC repaid, 0.0496793 USDC returned, 22.5 XLM payout, 13.5101530 XLM remaining and 0.0410694 XLM net fee.
- [ ] Play the unlisted [Demo video (1:43)](https://youtu.be/LXmJ-2TH-xA) without signing in. Check playback manually if automation encounters a bot challenge.
- [ ] Save the public URLs, deployment ID, UTC check time, downloaded JSON and checksums alongside the local verification report, outside the source tree. Keep the local originals. If RPC history expires, record the limit and use the signed archives. Never create a replacement transaction.
