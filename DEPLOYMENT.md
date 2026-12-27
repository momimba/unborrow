# Unborrow on Stellar Testnet

[README](README.md) | [Contract IDs](#contract-ids) | [Public Marketplace RFQ](#public-marketplace-rfq) | [V2 RFQ](#v2-rfq) | [On Ice](#on-ice) | [V2.1](#blend-v21) | [Receipt registry](#receipt-registry) | [Verification](#verification) | [Production verification](#production-verification)

**Public Marketplace RFQ is enabled on Stellar Testnet.** A borrower used [Quote Desk](https://unborrow.vercel.app/#quote-desk) to close a Blend V2 loan at [L6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive) on 25 December 2026. The [archive](#receipt-registry) contains **18 controlled closes** through that date, including 16 Blend V2 closes, one isolated On Ice close and one Blend V2.1 close. The count measures transactions. The same wallets can participate more than once.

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
- The desk accepts Admin Active (0) for V2 and Backstop Active (1) only for the pinned V2.1 pair. It checks eligibility off-chain during discovery and RFQ creation and repeats the V2.1 [preflight before dispatch](lib/exit/settlement.ts). **The Guard does not check pool status at execution.** A ledger can close after the last read. A future execution-time check remains a separate local experiment.
- A guaranteed refusal before dispatch is shown as **Not submitted**. Creating a new RFQ requires fresh eligibility and authorization. An unknown outcome stays **Pending** and can only be reconciled by the original transaction hash. The application never resends it.

## Public Marketplace RFQ

**25 December 2026, 15:52:24 UTC, [L6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive)** | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | [Verified JSON](docs/evidence/receipt-6438057.json) | [Finalized XDR](records/receipts/rfq-6438057.json)

The borrower [added 24.9 XLM to an existing V2 position and borrowed 10 USDC](https://stellar.expert/explorer/testnet/tx/4330b4f02474c10a6912ecb3d51f3922b001ec911990ad2f85a817c2a9351772) at L6437958. The proceeds went to a separate Testnet account. The borrowing wallet held zero USDC. Both dealers held 10.05 USDC of the pool’s reserve asset.

In this controlled run the borrower compared two offers on the public desk. Dealer 1 requested 10.05 XLM and Dealer 2 requested 10.04 XLM. The borrower selected Dealer 2. The finalized transaction verifies the winning authorization, with quote hash `f30dbfb0d70ff1c85519fd6d2af6c31f5e73178fa43d73d323f6800af5236e87`. The archive contains no separate signed copy of the losing offer. These Testnet prices do not establish market rates.

- Blend took 10.05 USDC from Dealer 2, refunded 0.0499481 USDC and released 10.04 XLM to the same dealer. Net repayment was **10.0000519 USDC**. The borrower’s signed fee limit was 0.1407052 XLM. The initial debit of 0.1406152 XLM less the 0.0294926 XLM fee refund yielded a **0.1111226 XLM** net fee.
- The close cleared all 90,400,733 raw debt shares. The remaining 84,706,353 collateral shares were worth **29.9626393 XLM** at settlement. A separate read at L6438094 confirmed zero debt and the same collateral shares. Dealer 1 retained 10.05 USDC. Dealer 2 held 0.0499481 USDC.
- [Testnet RPC](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction) returned `SUCCESS`. [Horizon](https://horizon-testnet.stellar.org/transactions/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) independently matched the envelope, result and fee. The [public archive JSON](https://unborrow.vercel.app/api/receipts/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive) matched every field decoded from the signed record.

## V2 RFQ

**24 December 2026, 15:58:04 UTC, [L6420845](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a)** | [Saved receipt](https://unborrow.vercel.app/receipt/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a?source=saved_archive) | [Finalized XDR](records/receipts/full-orbit-6420845.json)

- **Before settlement.** At L6420775 the borrower had 0 spendable USDC. Direct withdrawals of 25 and 25.2 XLM both failed the pool health check in simulation (`InvalidHf`, 1205). The two unsigned close simulations passed. The [observations](docs/evidence/rfq-6420845.json) preserve the distinction between those simulations and the signed transaction.
- **Selected terms.** Dealer 1 requested 25.2 XLM. The borrower chose Dealer 2 at 25 XLM. The selected quote identifier (`quoteHash`) is `2ccd7c64b4cd3f80155532cec6b351ebb4f59d87ee87d3472c7d0aaa3974c0ad`. Contract addresses are listed [above](#contract-ids).
- **Settlement.** The signed envelope includes only the selected dealer alongside the borrower. No signed copy of the losing offer was found. The follow-up balance check at L6421019 found no change to Dealer 1’s USDC or XLM. The earlier close at [L6419429](https://stellar.expert/explorer/testnet/tx/b4bb119d7fc7681bf579f89b7ee11861f5aeea9bcf7e30e2cedd6f993a0663ab) is a separate transaction.
- **Provenance.** The [original JSON](docs/evidence/receipt-6420845.json) records `live_rpc`. The [public JSON](https://unborrow.vercel.app/api/receipts/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a?source=saved_archive) comes from saved XDR. Only `verificationSource` differs. Both describe the same close.

## On Ice

**21 December 2026, 13:19:26 UTC, [L6367102](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930)** | [Rehearsal](https://unborrow.vercel.app/proofs/on-ice) | [Finalized XDR](records/receipts/on-ice.json)

The position opened at [L6367099](https://stellar.expert/explorer/testnet/tx/b43e13b99d7942ac464cbc535653c24d212be032867d8b6e9685786df1215f9f). The administrator [changed the pool status](records/on-ice-status.json) from Admin Active (0) to On Ice (3) at [L6367100](https://stellar.expert/explorer/testnet/tx/88fb05ac2a3aaa4c337c39aa9d086e8422a7a7558bdb92a281236ed228718eda). The same 100.5 USDC flash loan from that pool succeeded in simulation while active and failed in simulation while On Ice (`InvalidPoolStatus`, 1206).

A dealer with pre-funded USDC then closed the position on-chain. No new borrowing was required. The [rehearsal record](evidence/on-ice-rehearsal.json) documents fixed oracle prices and a synthetic backstop. External lenders and alternative sources of liquidity were outside the test.

The public desk excludes this isolated pool. The [settlement summary](README.md#on-ice-summary) supports an offline arithmetic check. Use the signed records and [archive verifier](scripts/check-archives.mjs) to check authorizations and settlement.

## Blend V2.1

**24 December 2026, 22:40:14 UTC, [L6425671](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5)** | [Saved receipt](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | [Verified JSON](docs/evidence/receipt-6425671.json) | [Finalized XDR](records/receipts/blend-v21-6425671.json)

The borrower opened this position with 36 XLM collateral and 9 USDC principal. One pre-funded dealer signed the offer for a 15-minute RFQ. The dealer offered to repay up to 9.05 USDC for 22.5 XLM. This close did not compare rival prices. The separate two-dealer result is [L6420845](#v2-rfq).

- **Before signing.** The offer was recorded at L6425637. The earliest eligible ledger was L6425642 and the first observed ready state was L6425643. Selection followed at L6425658. The enforce simulation ran at L6425661 and the status read at L6425664 returned 1. These are preflight observations. Blend’s shared Testnet mock oracle supplies test inputs only.
- **Signed terms.** The [V2.1 CPU allowance](lib/exit/comparison.ts) adds 10,000 instructions and their cost of 3 stroops before fixing the hash. The [adapter](lib/exit/network.ts) verifies network compute settings. The resource and fee checks retain the 0.5 XLM RFQ ceiling. The signed maximum was 0.0520481 XLM and expiry was L6425732.
- **Settlement.** Dealer `GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ` funded the repayment. Raw debt shares fell from 87,336,876 to zero. The borrower retained 100,105,060 raw collateral shares. The verified quote hash is `cbd387a0573cac2da63a943b285abefc945aab305b053aa4401de01b4e34be59`.
- **Provenance.** The [original projection](docs/evidence/receipt-6425671.json) reports `saved_archive`. It matches the independently decoded signed record. A separate [Testnet lookup](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) confirmed the same successful transaction and ledger. The [production check](#production-verification) confirmed that every field in the public JSON matched the original projection, including `verificationSource`.

## Settlement amounts

All four examples ended with **0.0000000 USDC outstanding and 0 raw debt shares**. Collateral is the value of the remaining Blend shares at the closing ledger.

| Flow | Public V2 RFQ (L6438057) | V2 RFQ (L6420845) | On Ice (L6367102) | V2.1 (L6425671) |
| --- | ---: | ---: | ---: | ---: |
| Dealer repayment cap (USDC) | 10.0500000 | 10.0500000 | 100.5000000 | 9.0500000 |
| Returned to dealer (USDC) | 0.0499481 | 0.0499371 | 0.4999991 | 0.0496793 |
| Net repayment (USDC) | 10.0000519 | 10.0000629 | 100.0000009 | 9.0003207 |
| Payout to dealer (XLM) | 10.0400000 | 25.0000000 | 250.1234567 | 22.5000000 |
| Borrower collateral left in Blend (XLM) | 29.9626393 | 15.0271960 | 34.8765433 | 13.5101530 |
| Borrower fee debit (XLM) | 0.1406152 | 0.0552216 | 0.3116584 | 0.0519581 |
| Fee refund (XLM) | 0.0294926 | 0.0115978 | 0.0406331 | 0.0108887 |
| Net network fee (XLM) | 0.1111226 | 0.0436238 | 0.2710253 | 0.0410694 |

For the earlier V2 RFQ at L6420845, `10.0500000 − 0.0499371 = 10.0000629 USDC` paid the accrued debt. The borrower paid Stellar `0.0552216 − 0.0115978 = 0.0436238 XLM`. This network expense includes rent and is separate from the 25 XLM dealer payout. The RFQ envelope’s maximum fee bid was 0.0553116 XLM.

For V2.1, the dealer spent `9.0500000 − 0.0496793 = 9.0003207 USDC`. The borrower paid `0.0519581 − 0.0108887 = 0.0410694 XLM` after the fee refund, including 0.0379278 XLM of rent. The signed maximum, initial debit and final fee are distinct amounts.

## Receipt registry

Each ledger links to a public receipt verified from the signed archive. The hash opens the matching Testnet transaction. Dates are in December 2026 UTC. Each JSON file contains the signed envelope, result and result metadata. All rows use the same [archive verifier](scripts/check-archives.mjs). Only successful closes in [records/receipts](records/receipts/) count toward the total.

### Blend V2 (16 closes)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive) | 25 Dec | [JSON](records/receipts/rfq-6438057.json) | [`4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708`](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) |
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
| [6425671](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | 24 Dec | [JSON](records/receipts/blend-v21-6425671.json) | [`9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5`](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) |

## Verification

After [installing dependencies](README.md#how-to-run), run the offline checks from the repository root.

~~~sh
npm run check:archives
npm run check:guard
~~~

1. The [manifest](records/archives.sha256) covers the 18 closes plus four supporting files for [Guard checks](records/guard-checks.json), the [status change](records/on-ice-status.json), a [tight position](records/sandbox/tight.json) and the [On Ice rehearsal](evidence/on-ice-rehearsal.json). The decoder checks hashes, signatures, authorizations, events, transfers, fee accounting and debt clearance.
2. The Guard check compares the included Wasm bytes with the upload, verifies both pinned market constructors and checks [five finalized rejections](evidence/stage2-verification.json) for missing borrower or dealer authorization, an impossible payout, a cancelled quote and a replay. Those failures, deployment transactions and other supporting records are excluded from the count.

The [archive checks](scripts/check-archives.mjs) pin the signed XDR checksums, ledgers, contract pairs, fee bids, transfers and decoded JSON for the public V2 RFQ at L6438057 and V2.1 at L6425671. Every archived close must have zero debt and zero debt shares. [Negative tests](tests/receipts.test.mjs) reject crossed markets and substituted XDR. The On Ice exception is restricted to its original hash and isolated contracts.

To reproduce the Guard binary, use [Rust 1.100.1](rust-toolchain.toml) with the `wasm32v1-none` target and [Stellar CLI 30.1.0](https://github.com/stellar/stellar-cli/releases/tag/v30.1.0). The optimized build matched the uploaded 8,906-byte Wasm byte for byte.

~~~sh
stellar contract build --locked --out-dir target/guard
cmp target/guard/close_quote_guard.wasm evidence/close_quote_guard.wasm
~~~

For a **read-only network comparison**, run `npm run check:receipts` while Testnet history is available. All 18 decoded records matched RPC on 25 December 2026 UTC. Horizon confirmed the signed envelopes, results and fees but omitted `result_meta_xdr`. It could not verify full metadata independently.

For L6425671 the archived envelope and result XDR matched RPC byte for byte. The metadata differed in the ordering of ledger changes and the node’s `core_metrics.invoke_time_nsecs` diagnostic. The decoded changes, events, amounts and fee accounting matched. The original signed record and its checksum are preserved. A separate RPC read at L6426249 confirmed the V2.1 instance configuration and both executable hashes. Saved evidence can be checked after history expires, but does not independently establish ledger consensus. Testnet resets can invalidate live links.

## Full Orbit work

Work evidenced during the [14–29 December 2026 competition](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), through 25 December UTC. Blend V2, Stellar and wallet software are existing integrations.

| Date in December (UTC) | Unborrow work and evidence |
| --- | --- |
| 20 | Deployed and exercised the [Guard](evidence/stage2-deployment.json), including cancellation and rejection cases. Recorded wallet, browser, Sandbox and tight-position closes at L6349173–L6351607. |
| 21 | Compared active and On Ice behavior and settled the [isolated position](#on-ice). |
| 22 | Recorded the [two-dealer close](records/receipts/rfq.json) at L6381316, followed by seven Sandbox closes using prepared and freshly opened positions. |
| 24 | Recorded V2 closes at [L6419429](records/receipts/full-orbit.json) and [L6420845](records/receipts/full-orbit-6420845.json). Checked the [borrower’s selection](#v2-rfq) against the final receipt. |
| 24 | Bound the same Guard Wasm to the V2.1 pool at [L6424626](evidence/v21-guard-6424626.json). Verified market isolation, the CPU reserve and one [single-dealer close](#blend-v21) at L6425671. |
| 25 | Compared two dealer offers in the [public Marketplace RFQ](#public-marketplace-rfq), verified the winning signed Blend V2 close at L6438057 and saved the 18th receipt. |

## Mainnet screening

The [Market Fit study](docs/market-fit.md) covers the 24 December 2026 Mainnet snapshot at L66172327. Seven of 66 loans passed the wallet and signing screen, with 24,278.88 USDC in outstanding debt across four active V2.1 and three On Ice V2 positions. No Mainnet signatures were requested. The [methodology and snapshot](docs/market-fit/method.md) support arithmetic checks offline. The [sensitivity analysis](docs/market-fit/sensitivity.md) separates modeled prices from controlled Testnet settlements.

## Candidate checks

### Linux CI and recorded macOS results

The [first Linux CI run](https://github.com/momimba/unborrow/actions/runs/52093397628) passed 184 core tests, 18 archived closes verified offline, build, typecheck and 23 Rust tests. Browser and live-network checks remain separate. The 26 December candidate based on `76b4896b` passed with funding and live submission disabled; the deployed release remains [`68468aa`](#rfq-settlement-release).

| Local checks on macOS arm64 | Result |
| --- | --- |
| Node 22.22.0, npm 10.9.4 | Clean locked install, production build, typecheck and **184/184** core tests passed. **18/18** archives and both Guard configurations passed offline. All 18 decoded receipts matched Testnet RPC. |
| Playwright 1.66.0, Chromium | **310 passed** (252 app, 8 visual and receipt, 50 local review), **2 skipped** on mobile (desktop-only), **0 failed**. |
| [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](#verification) byte for byte. |

### RFQ settlement and Market Fit, 26 December 2026

The candidate based on `76b4896b9e145e3fbabbcb541d8954776abcb4f0` matched the [release](#rfq-settlement-release) file for file. On macOS arm64 with Node 22.22.0 and npm 10.9.4, **184/184 core tests** passed with Testnet submission disabled and all seven funding limits at zero. The build, typecheck, archive, Guard, evidence, [Market Fit replay](docs/market-fit/replay.mjs) and manifest checks passed. Chromium passed **310 Playwright tests** (252 app, 8 visual and receipt, 50 local review). Two desktop layout checks skipped on mobile. No tests failed or needed a retry.

The [L6438057 archive](records/receipts/rfq-6438057.json) supplied the finalized XDR for a local replay. The desk saved **Settled** before reading balances. Adding 1 XLM to the borrower or dealer wallet in a simulated L6438058 snapshot flagged a mismatch. A failed read or timeout marked the check unavailable. Reloading preserved the settlement and receipt in each case. Thirteen invalid or inconclusive results stayed **Pending** under the original hash, with no receipt saved and no resend.

### Combined local candidate, 26 December 2026

The local candidate is based on `6fb93faa908042e2b6606c7834b2a64426403b25`. The [release manifest](scripts/release.mjs) identified **199 build inputs** (2,511,482 bytes), with SHA-256 `eed61abe7483fa9e7637e3604c8c315fe55ca72069049d0b0740aad95fa995e4` over the ordered file records. This fingerprint identifies the inputs tested locally. Documentation and the pitch deck stay outside the deployment.

- A fresh source copy on macOS arm64 with Node 22.22.0 and npm 10.9.4 passed the locked install, production build, typecheck, evidence checks and **178/178 core tests**. All seven funding limits were zero and live submission was disabled.
- Playwright 1.66.0 on Chromium passed **308 tests** across the app (250), visual and receipt checks (8) and local review (50). Two desktop layout checks skipped on mobile. No tests failed or needed a retry.
- **18/18** archived closes passed offline. The read-only Testnet comparison matched all 18 decoded records. Horizon again omitted full metadata. Both Guard configurations and five archived rejection cases passed. All **23/23 Rust tests** passed and the rebuilt Wasm matched the archived binary byte for byte.
- A separate local production build from the 199 inputs served the Sandbox demo, Proofs and all 18 receipt pages. Their JSON downloads matched the signed records. The downloaded [On Ice summary](README.md#on-ice-summary) matched the rebuilt bytes and passed its offline checks with and without the saved receipt.

### Earlier candidate checks

On 25 December 2026, **175/175** core tests passed offline at `dc0b6e8` on macOS arm64 with Node 22.22.0 and npm 10.9.4, zero budgets and submission disabled.

A clean macOS arm64 checkout with Node 22.22.0 and npm 10.9.4 passed the locked install, production build, typecheck, 170 core tests, 18 archive checks and both Guard configurations. Chromium passed 306 tests, including all 18 receipt pages and JSON downloads. Two desktop-only cases skipped on mobile. At 1440 and 390 px the first link in Proofs opened L6438057 and the downloaded JSON matched the [verified record](docs/evidence/receipt-6438057.json). The local checks kept funding and live submission disabled. See [commands and environments](README.md#how-to-run).

## Production verification

### RFQ settlement release

Vercel built commit `68468aafd64e86c873bc51eb981f9040dddb1dd3` from source in one Production deployment. [unborrow.vercel.app](https://unborrow.vercel.app/) served `dpl_J7NEP2gzDLZT5se5zj6EctZgF3fX`, ready on **26 December 2026 at 12:43:42 UTC**. No Preview was created. The rollback target is `dpl_CYiQuFFWEiiNsrXtF2W45FYB6bVP`.

The [release manifest](scripts/release.mjs) recorded these SHA-256 values over ordered file records on the clean release commit. All 199 source paths, modes and upload IDs reported by Vercel matched the local inputs. The documentation and tests stayed outside the deployment.

| Release set | Files | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Source at `68468aa` | 331 | 4,660,629 | `abff3b0aa7aa8b79bf01fc56c3bd25a669e95b43a81e2f30d1b8352bafe9d5b7` |
| Build inputs | 199 | 2,513,940 | `9daad403cedfef7a8774909455d3dd8ffcc8089e04b1b8d73db00141cfc27bc5` |

**Production checks passed from 12:43 to 12:46 UTC** in Chromium 160.0.8195.19, in both themes at 1440 and 390 px. The checks requested no signatures and sent no transactions.

- **Sandbox and Proofs.** In four fresh sessions, **Try Sandbox → Get quotes** showed two dealers. Selecting A left 32.8772332 XLM in the demo. B had **Best terms** and left 34.8772331 XLM. Both showed zero USDC debt. There were **0 requests to `/api/sandbox`**. [Proofs](https://unborrow.vercel.app/proofs) listed 18 receipts in descending ledger order. Each session downloaded the matching [L6438057 JSON](docs/evidence/receipt-6438057.json).
- **Receipts.** In each theme, **18/18 HTML pages** returned 200 and showed **Archive verified** at both widths. **18/18 archived JSON responses** returned 200 and matched the decoded XDR field for field, including zero debt and zero debt shares. The JSON bytes matched across themes.
- **Balance status.** Four additional sessions used the deployed UI with a browser-local wallet fixture and a locally supplied request response. All 16 checks passed across legacy, verified, mismatched and unavailable observations. The existing line showed the warning when balances differed and omitted the later ledger when no snapshot was available. All four sessions opened the [L6381316 receipt](https://unborrow.vercel.app/receipt/ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914) from the settled view. No private request reached the server.
- **On Ice.** The [summary ZIP](https://unborrow.vercel.app/on-ice-summary-v1.zip) returned 200. All four downloads matched the 18,295-byte file with SHA-256 `13a73d30122b351365a776a12cfca57a05cef72e91453165c73a0ade33892ab8`. The original `/on-ice-evidence.zip` returned 404.
- **Settings.** Production retained `EXIT_TESTNET_SUBMISSION=enabled`, `EXIT_REQUEST_BACKEND=blob`, private Blob access and all seven funding limits at `0`. The deployment's runtime logs showed no errors or fatal entries from readiness through 12:46:53 UTC.

### 26 December 2026

Vercel built commit `c93f87cf7aeeae1e1d999b3f3f2ee231137b1699` from source in one Production deployment. [unborrow.vercel.app](https://unborrow.vercel.app/) served `dpl_CYiQuFFWEiiNsrXtF2W45FYB6bVP`, ready at 09:17:27 UTC. The previous deployment, `dpl_5dQpJAzFvuLCa6hoiifoVy3sgKiN`, was the rollback target for that release. No Preview was created.

The [release manifest](scripts/release.mjs) on the clean release commit gave the following SHA-256 values over ordered file records. All 199 source paths, modes and upload IDs listed by Vercel matched the staged build inputs.

| Release set | Files | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Source at `c93f87c` | 332 | 4,653,075 | `2c7d302a6bac21361872681495d274f49d7dc8939edd10de23d91fb07b95bb55` |
| Build inputs | 199 | 2,511,482 | `eed61abe7483fa9e7637e3604c8c315fe55ca72069049d0b0740aad95fa995e4` |

**Production checks passed from 09:17 to 09:20 UTC.** Four fresh Chromium sessions covered the Sandbox flow in both themes at 1440 and 390 px. Two additional sessions checked the complete archive, one per theme. The checks used read-only requests and submitted no transactions.

- **Sandbox and Proofs.** **Try Sandbox → Get quotes** showed two offers. Dealer B had **Best terms**. Selecting A left 32.8772332 XLM and selecting B left 34.8772331 XLM in the demo. Both showed zero USDC debt. There were **0 requests to `/api/sandbox`**. **View verified proofs** opened [Proofs](https://unborrow.vercel.app/proofs) with 18 archive links in descending ledger order. Each session downloaded the matching L6438057 JSON.
- **Receipts.** In each theme, **18/18 HTML pages** returned 200 and showed **Archive verified** at both widths. Transaction and quote hashes, ledgers, amounts, fees and remaining collateral matched the saved records. **18/18 JSON responses** returned 200 and matched the locally decoded XDR field for field, including `saved_archive`, zero debt and zero debt shares.
- **On Ice.** The [summary ZIP](https://unborrow.vercel.app/on-ice-summary-v1.zip) returned 200. All four downloads matched the 18,295-byte file with SHA-256 `13a73d30122b351365a776a12cfca57a05cef72e91453165c73a0ade33892ab8`. The [offline instructions](https://unborrow.vercel.app/proofs/on-ice#offline) matched the summary commands. The original archive path `/on-ice-evidence.zip` returned 404.
- **Assets and footer.** The [third-party notices](https://unborrow.vercel.app/third-party-notices.txt), USDC icon and XLM icon each returned 200 and matched the release files byte for byte. Both icons rendered in the demo. The home footer showed **Built on Stellar** followed by the **Proofs** and **GitHub** links.
- **Settings.** Production retained `EXIT_TESTNET_SUBMISSION=enabled`, `EXIT_REQUEST_BACKEND=blob` and all seven automatic funding limits at `0` before and after deployment.

### Earlier Production checks

The previous Production source was `dc0b6e8ac221b8659936b5ea75177790a68911bb`. The subsequent commit `6fb93faa` changed only the README. The measurements below apply to the earlier deployment of `158dccee9de4`.

**25 December 2026, 17:09–17:10 UTC.** We checked [unborrow.vercel.app](https://unborrow.vercel.app/) after Vercel built commit `158dccee9de4` directly on Production. All 193 source files matched the [release manifest](scripts/release.mjs). No Preview was created. The [public Marketplace RFQ](#public-marketplace-rfq) had already settled at 15:52:24 UTC. These checks submitted no transactions.

- **Sandbox.** In fresh Chromium sessions at 1440 px (light) and 390 px (dark), **Try Sandbox → Get quotes** showed two demo offers. Selecting Dealer A left 32.8772332 XLM in the example and selecting Dealer B left 34.8772331 XLM. Both showed zero remaining debt. The demo made no API requests and required no wallet.
- **Proofs.** **View verified proofs** opened [Proofs](https://unborrow.vercel.app/proofs) at both widths. The list showed 18 unique archive links in descending ledger order, starting with [L6438057](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Guard checks showed all five recorded rejections.
- **Receipts.** **18/18 HTML pages** showed **Archive verified**. Their ledgers, hashes, repayments, refunds, payouts, collateral and fees matched the signed records. **18/18 JSON responses** matched the locally decoded XDR field for field, including zero debt and zero debt shares. Each reported `saved_archive`. At both widths we opened the first receipt and clicked **Download JSON**. The [download](https://unborrow.vercel.app/api/receipts/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive) matched the [saved record](docs/evidence/receipt-6438057.json) in both sessions.
- **Live requests.** Production retained `EXIT_TESTNET_SUBMISSION=enabled` and `EXIT_REQUEST_BACKEND=blob`. The sensitive `EXIT_REQUEST_KEY` retained its type and last update time. The borrower needs an eligible Blend position, an authorized USDC trustline with zero balance and enough XLM for fees. Each dealer must already hold the full repayment cap in the selected pool’s USDC.
- **Automatic funding.** All seven settings remained at `0` before and after deployment — `SANDBOX_GLOBAL_DAILY_LIMIT`, `SANDBOX_WARM_DAILY_LIMIT`, `SANDBOX_POOL_AFTER`, `SANDBOX_GATE_TOTAL_LIMIT`, `SANDBOX_GATE_WARM_LIMIT`, `SANDBOX_GATE_COLD_LIMIT` and `SANDBOX_GATE_DIRECT_LIMIT`. The [local template](.env.example) also disables live submission.
- **Observed Blob usage.** Between 15:45 and 15:54 UTC the Production store went from 4 to 12 advanced operations (+8) and from 4 to 42 simple operations (+38). Transfer rose from 262 B to 348.81 kB (about 348.55 kB more). The window included one two-dealer RFQ, six HTTP 409 responses during verification, settlement and the first receipt view. Separate checks of the public pages and JSON followed the measurement. Other sessions can cost more or less.

To check the source list, run `npm run --silent release:manifest -- --files` in a clean checkout and compare `buildInputs` with the [allowlist](.vercelignore). To check a receipt, open its ledger in the registry, expand **Transaction details** and select **Download JSON**. Use `?source=saved_archive` on both `/receipt/<hash>` and `/api/receipts/<hash>`. Compare the market, ledger, amounts, net fee and balances with the [offline checks](#verification). The archive identifies the verification source separately from any earlier RPC response.

## Exit routes

| Exit route | Upfront USDC | Execution | Depends on |
| --- | --- | --- | --- |
| Self-repayment | Yes | Repay and withdraw (can be atomic) | Borrower's USDC |
| Staged repayment | No | Multiple steps (five transactions in our model) | Withdrawal capacity, swap liquidity and prices |
| Flash-loan exit | No | Atomic when supported | Flash liquidity and compatible swap route |
| **Unborrow** | **No** | **One atomic settlement after quote acceptance** | Executable dealer-funded quote |

In [one Testnet example (L6420845)](DEPLOYMENT.md#v2-rfq), the borrower had 0 spendable USDC. Blend rejected a [25 XLM withdrawal](docs/evidence/rfq-6420845.json) in simulation at L6420775; a dealer-funded close then paid 25 XLM to the dealer on-chain.

[Modeled costs and assumptions](docs/market-fit/sensitivity.md).

## Architecture and quote eligibility

V2.1 and V2 share adapter and Guard code, but use separate pool and Guard instances. Offers bind to the signed market.

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulation and limits before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies authorizations, market, assets, expiry, cancellation and replay. Enforces spend cap, payout and zero debt shares. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes Stellar XDR; checks transfers, signed terms and fees. |

Borrowers set payout and fee limits; dealers cover the repayment cap. Sandbox and Marketplace rank offers by remaining collateral minus the maximum network fee in whole stroops. Ties favor the lower fee, then the lower quote hash. Fees come from the borrower’s wallet, not the collateral.

Dealers can price manually; their potential earnings come from the spread between the collateral received and the USDC and costs they cover. Live Testnet: eligible loan, supported [wallet](lib/wallet.ts), dealer USDC and borrower XLM for fees. Automatic funding disabled. [Receipt decoder](lib/receipts.ts).

## Comparison receipts

**Sandbox preview provenance.** The [fixture code](app/sandbox/preview.ts) decodes the signed [L6351607 record](records/receipts/run1-tight.json) and uses the [recorded review state](records/sandbox/tight.json). Dealer B's 250.1234567 XLM payout is from that settled quote; Dealer A is an illustrative unsigned alternative. The comparison is simulated and broadcasts nothing. [Saved receipt](https://unborrow.vercel.app/receipt/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df?source=saved_archive) | [Stellar Horizon](https://horizon-testnet.stellar.org/transactions/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df).

The 18 bundled receipts support offline verification independent of explorer retention. The filmed close at L6457170 is archived separately on the server. On 27 December 2026 its [archive-only API](https://unborrow.vercel.app/api/receipts/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive) returned `saved_archive` with zero debt and debt shares; Horizon matched the hash, ledger, success and net fee. The [saved JSON projection](docs/evidence/receipt-6457170.json) preserves the decoded amounts, but is not a nineteenth bundled signed-XDR record. Horizon links: [V2.1 film](https://horizon-testnet.stellar.org/transactions/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae), [V2 RFQ](https://horizon-testnet.stellar.org/transactions/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708), [On Ice](https://horizon-testnet.stellar.org/transactions/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930), [funds-flow close](https://horizon-testnet.stellar.org/transactions/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a). All four and L6351607 returned successful on 27 December 2026.

10.05 USDC cap; 10.0000629 USDC repaid; 0.0499371 USDC returned to Dealer 2; 25 XLM paid to Dealer 2; 15.0271960 XLM kept in Blend; 0.0436238 XLM separate network fee. [Verify the receipt](docs/evidence/receipt-6420845.json).

The different controlled quote inputs explain the ~1 and ~2.5 XLM/USDC ratios. These are not market rates. Fees are separate.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 two-dealer RFQ, filmed (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.0000035 | 2.4500000 | 11.1780575 | 0.1523635 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |
| [V2, public Marketplace RFQ (L6438057)](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) | 10.0000519 | 10.0400000 | 29.9626393 | 0.1111226 |
| [V2, two dealers (L6420845)](https://stellar.expert/explorer/testnet/tx/022ab575032916cadafae47a9ec2c9525a9480a3814f3a3fb60ba150e6223f1a) | 10.0000629 | 25.0000000 | 15.0271960 | 0.0436238 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |

In the [V2.1 close](DEPLOYMENT.md#blend-v21), Blend returned 0.0496793 USDC from the 9.05 USDC cap directly to the dealer. Compare the [verified JSON](docs/evidence/receipt-6425671.json) with the explorer transaction above.

The [V2.1 demo video](https://youtu.be/FF4q99o2bSQ) shows the two-dealer RFQ at L6457170. Both dealer wallets were controlled for the demo. [Saved demo receipt](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive).

A separate controlled Blend V2 Testnet run on 25 December 2026 compared two dealer offers on the [public Marketplace](https://unborrow.vercel.app/#quote-desk) and [settled the winning signed quote](https://unborrow.vercel.app/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Check its [Stellar Expert transaction](https://stellar.expert/explorer/testnet/tx/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708) and [archived JSON](docs/evidence/receipt-6438057.json). The borrower had zero spendable USDC and chose Dealer 2.

## Restricted-pool summary

The [downloadable summary](public/on-ice-summary-v1.zip) and [offline check](scripts/on-ice/NOTICE.txt) cover integrity, recorded references and arithmetic, not signatures, chain inclusion or simulation replay. The full rehearsal archive remains private because it contains local and third-party artifacts not cleared for redistribution. Rebuild with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

## Local verification commands

Install and start using [How to run](README.md#how-to-run). Verify [Proofs](http://127.0.0.1:3000/proofs), [V2.1 at L6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or [public V2 RFQ at L6438057](http://127.0.0.1:3000/receipt/4fe3cdfe48c69f4cc6a49cd0a527a847e46e543f0328955b41faba0221899708?source=saved_archive). Stop with Ctrl+C before optional checks; the release manifest requires a Git checkout.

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

[CI workflow](.github/workflows/ci.yml); [detailed test records](#candidate-checks).

## Market screening context

Our starting segment: [Blend Mainnet, 24 December 2026](docs/market-fit.md). Of 66 loans screened, 10 could not initially withdraw enough collateral to repay at oracle prices. Eight associated wallets held zero USDC; seven passed wallet and signing checks.

- **[26 December recheck at L66197951](docs/market-fit/method.md#26-december-recheck):** six positions, 23,716.34 USDC outstanding. Local replay from private account rows reproduced the [published snapshot](docs/market-fit/snapshot.json) byte for byte.

At captured prices the modeled median loan (566.35 USDC) costs 4,751.99 XLM via staging and 4,756.04 XLM via Unborrow, a premium of 4.0508 XLM (~$0.48). The dealer retains 0.0290 USDC before funding and other costs. No whole-lot payout both matches staging and covers repayment after trading fees; a better price could create room for both sides.

Outside funds and staged exits remain possible. A fee on successful closes is a hypothesis, conditional on sustainable dealer margins. [Market study](docs/market-fit.md): alternatives, sensitivities and expansion.

## Repository navigation

- [App](app/): Next.js borrower, dealer, Sandbox and proof views.
- [RFQ logic](lib/exit/) and [receipt decoder](lib/receipts.ts): quote comparison and verification.
- [Guard](contracts/close_quote_guard/): Soroban contract and tests.
- [Signed records](records/receipts/): bundled settlement receipts; [evidence](evidence/): contract artifact and controlled-run observations.
- [Tests](tests/) and [review](review/): browser, core and local review coverage.
- [Scripts](scripts/): archive verification and release checks.
- [Documentation](docs/): market study, detailed proofs and presentation.
