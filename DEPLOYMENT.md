# Unborrow on Stellar Testnet

[README](README.md) | [Contract IDs](#contract-ids) | [Public Marketplace RFQ](#public-marketplace-rfq) | [On Ice](#on-ice) | [V2.1](#blend-v21) | [Receipt registry](#receipt-registry) | [Verification](#verification) | [Production verification](#production-verification)

[Quote Desk](https://unborrow.vercel.app/#quote-desk) accepts new RFQs on **Blend V2.1 only**. All 20 controlled Stellar Testnet closes cleared debt and debt shares. The [18 historical bundled archives](#receipt-registry) include 16 V2.1 closes, one V2 Legacy and one isolated On Ice. The filmed V2.1 close and the [30 December run](docs/evidence/settlement-6524849.md) are separate.

## Contract IDs

| Role | Stellar Testnet contract |
| --- | --- |
| V2 Legacy Guard | [`CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB`](https://stellar.expert/explorer/testnet/contract/CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB) |
| V2 Legacy pool | [`CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) |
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
- New RFQs require the pinned V2.1 pair in Backstop Active (1). The desk checks eligibility during discovery, RFQ creation and [preflight before dispatch](lib/exit/settlement.ts). **The deployed Guard does not check pool status at execution.** A ledger can close after the last read.
- A guaranteed refusal before dispatch is shown as **Not submitted**. Creating a new RFQ requires fresh eligibility and authorization. An unknown outcome stays **Pending** and can only be reconciled by the original transaction hash. The application never resends it.

## Marketplace test loan

The **Borrower** panel in **Marketplace RFQ** offers **Open Test Loan** to a connected wallet with no V2.1 debt at pool status 1. Public address inspection cannot initiate a loan. Direct quote continues to use the Legacy V2 pool.

The [loan check](lib/exit/loan-service.ts) requires an empty V2.1 position, no auction, a signing account with at least 285.55 spendable Testnet XLM and an authorized Blend USDC trustline at zero. Use a second account you control with capacity for 100 USDC on the same asset. The borrower supplies 285 XLM and borrows 100 USDC directly to that recipient. No account is created or funded. The borrower's opening fee bid is capped at 0.05 XLM. Pool liquidity, prices and fees can change.

With the example environment, the desk stops at the unsigned preview. A submission-enabled Testnet session requires a separate wallet approval. The service rechecks the approved body, records a single attempt for the account sequence and follows its original hash. After confirmation the desk compares the loan receipt with the newly discovered shares before showing the RFQ form.

If a response is lost, reconnect the same wallet in the same browser on the same origin. An encrypted, HttpOnly cookie lasts one hour from preview and activates only for a matching server-side attempt. **Check loan** looks up the original hash without signing or sending again. The cookie contains no signature and clears on confirmation or failure. If cookies are unavailable or have expired, check the original transaction in the Testnet explorer before proceeding. Never resubmit it.

## Public Marketplace RFQ

**30 December 2026 UTC, separate V2.1 run.** [L6524849 receipt](https://unborrow.vercel.app/receipt/80349af5ba0b22cefeba67a66c23b8b31b6f4d38f3ddf4b0b072b118228e2cb9?source=saved_archive) | [Two signed offers and five transactions](public/settlement-6524849.json) | [Verification and exact amounts](docs/evidence/settlement-6524849.md). This run is outside the 15-round sample and its totals below.

**15 Blend V2.1 settlements, 28 December 2026 UTC.** Two controlled dealers signed offers for each loan. Both offers passed enforced simulation at the same comparison ledger. Dealer 1 won eight times and Dealer 2 won seven. Principal ranged from 0.5 to 120 USDC.

The [round index](docs/evidence/rfq-v21.json) lists both quote hashes, prices, comparison ledgers and all 60 transaction hashes. The [offline evidence package](docs/evidence/rfq-2026-12-28/README.md) includes both signed dealer authorizations and both enforced simulations for every round. Only the winner settled. Cancellation of the other quote and withdrawal of the remaining collateral were separate transactions.

**[L6484077](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive)** | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f) | [Verified JSON](docs/evidence/receipt-6484077.json) | [Finalized XDR](records/receipts/blend-v21-rfq-6484077.json)

The borrower supplied 285 XLM and borrowed 100 USDC. At L6484074 Dealer 1 asked for 252.1234567 XLM and Dealer 2 for 250.1234567 XLM. Dealer 2 settled three ledgers later. The borrower retained 34.8776371 XLM in Blend and owed zero USDC.

The 15 closes repaid 1,177.6254899 USDC and paid dealers 2,922.6424171 XLM. Settlement fees totaled 1.0010093 XLM. Including openings, cancellations and withdrawals, the 60 transactions cost 2.0014378 XLM. All amounts are Testnet assets.

## On Ice

**21 December 2026, 13:19:26 UTC, [L6367102](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930)** | [Rehearsal](https://unborrow.vercel.app/proofs/on-ice) | [Finalized XDR](records/receipts/on-ice.json)

The position opened at [L6367099](https://stellar.expert/explorer/testnet/tx/b43e13b99d7942ac464cbc535653c24d212be032867d8b6e9685786df1215f9f). The administrator [changed the pool status](records/on-ice-status.json) from Admin Active (0) to On Ice (3) at [L6367100](https://stellar.expert/explorer/testnet/tx/88fb05ac2a3aaa4c337c39aa9d086e8422a7a7558bdb92a281236ed228718eda). The same 100.5 USDC flash loan from that pool succeeded in simulation while active and failed in simulation while On Ice (`InvalidPoolStatus`, 1206).

A dealer with pre-funded USDC then closed the position on-chain. No new borrowing was required. The [rehearsal record](evidence/on-ice-rehearsal.json) documents fixed oracle prices and a synthetic backstop. External lenders and alternative sources of liquidity were outside the test.

The public desk excludes this isolated pool. The [settlement summary](README.md#on-ice-summary) supports an offline arithmetic check. Use the signed records and [archive verifier](scripts/check-archives.mjs) to check authorizations and settlement.

## Blend V2.1

**24 December 2026, 22:40:14 UTC, [L6425671](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5)** | [Saved receipt](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | [Verified JSON](docs/evidence/receipt-6425671.json) | [Finalized XDR](records/receipts/blend-v21-6425671.json)

The borrower opened this position with 36 XLM collateral and 9 USDC principal. One pre-funded dealer signed the offer for a 15-minute RFQ. The dealer offered to repay up to 9.05 USDC for 22.5 XLM. This close did not compare rival prices. The separate two-dealer result is [L6484077](#public-marketplace-rfq).

- **Before signing.** The offer was recorded at L6425637. The earliest eligible ledger was L6425642 and the first observed ready state was L6425643. Selection followed at L6425658. The enforce simulation ran at L6425661 and the status read at L6425664 returned 1. These are preflight observations. Blend’s shared Testnet mock oracle supplies test inputs only.
- **Signed terms.** The [V2.1 CPU allowance](lib/exit/comparison.ts) adds 10,000 instructions and their cost of 3 stroops before fixing the hash. The [adapter](lib/exit/network.ts) verifies network compute settings. The resource and fee checks retain the 0.5 XLM RFQ ceiling. The signed maximum was 0.0520481 XLM and expiry was L6425732.
- **Settlement.** Dealer `GDANVCWJIOW5FXWGMTZL2TJPJUKZQ4ZMLDF3QNJOSGSZXKIZHJPYXRDZ` funded the repayment. Raw debt shares fell from 87,336,876 to zero. The borrower retained 100,105,060 raw collateral shares. The verified quote hash is `cbd387a0573cac2da63a943b285abefc945aab305b053aa4401de01b4e34be59`.
- **Provenance.** The [original projection](docs/evidence/receipt-6425671.json) reports `saved_archive`. It matches the independently decoded signed record. A separate [Testnet lookup](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) confirmed the same successful transaction and ledger. The [production check](#production-verification) confirmed that every field in the public JSON matched the original projection, including `verificationSource`.

## Settlement amounts

All examples ended with **zero USDC debt and zero debt shares**. Collateral is measured at settlement, before any later withdrawal. Fees are paid separately in XLM.

| Flow | V2.1 RFQ (L6484077) | On Ice (L6367102) | V2.1 (L6425671) |
| --- | ---: | ---: | ---: |
| Dealer repayment cap (USDC) | 100.5000000 | 100.5000000 | 9.0500000 |
| Returned to dealer (USDC) | 0.4999602 | 0.4999991 | 0.0496793 |
| Net repayment (USDC) | 100.0000398 | 100.0000009 | 9.0003207 |
| Payout to dealer (XLM) | 250.1234567 | 250.1234567 | 22.5000000 |
| Borrower collateral left in Blend (XLM) | 34.8776371 | 34.8765433 | 13.5101530 |
| Borrower fee debit (XLM) | 0.0647219 | 0.3116584 | 0.0519581 |
| Fee refund (XLM) | 0.0136146 | 0.0406331 | 0.0108887 |
| Net network fee (XLM) | 0.0511073 | 0.2710253 | 0.0410694 |

## Receipt registry

Each ledger links to a public receipt verified from the signed archive. The hash opens the matching Testnet transaction. Dates are in December 2026 UTC. Each JSON file contains the signed envelope, result and result metadata. All rows use the same [archive verifier](scripts/check-archives.mjs). The historical registry counts only the 18 successful closes in [records/receipts](records/receipts/).

### Blend V2.1 (16 closes)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6484338](https://unborrow.vercel.app/receipt/1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484338.json) | [`1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134`](https://stellar.expert/explorer/testnet/tx/1c7d64c16926b40926ec94e62b0488f967276efa250d7da4f9553c2783828134) |
| [6484316](https://unborrow.vercel.app/receipt/2e65ef2e0d1277c1adc68dce9bf7d2f91bb9cc489c3321ecb81508b7b5d64682?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484316.json) | [`2e65ef2e0d1277c1adc68dce9bf7d2f91bb9cc489c3321ecb81508b7b5d64682`](https://stellar.expert/explorer/testnet/tx/2e65ef2e0d1277c1adc68dce9bf7d2f91bb9cc489c3321ecb81508b7b5d64682) |
| [6484294](https://unborrow.vercel.app/receipt/8198ec0c368c77d4bb32b38a3e086d0cbe4296936260a314ec1e2d5690edbe4d?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484294.json) | [`8198ec0c368c77d4bb32b38a3e086d0cbe4296936260a314ec1e2d5690edbe4d`](https://stellar.expert/explorer/testnet/tx/8198ec0c368c77d4bb32b38a3e086d0cbe4296936260a314ec1e2d5690edbe4d) |
| [6484272](https://unborrow.vercel.app/receipt/35af89504ead67dc8d47d264925a177723ed90975eb8367a9ef8c8ea0abfa31e?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484272.json) | [`35af89504ead67dc8d47d264925a177723ed90975eb8367a9ef8c8ea0abfa31e`](https://stellar.expert/explorer/testnet/tx/35af89504ead67dc8d47d264925a177723ed90975eb8367a9ef8c8ea0abfa31e) |
| [6484249](https://unborrow.vercel.app/receipt/ba7dc3290a77bfaa009c603e7e9061c19d831ce55cc0d4b4e40c8ae53e7e6bc1?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484249.json) | [`ba7dc3290a77bfaa009c603e7e9061c19d831ce55cc0d4b4e40c8ae53e7e6bc1`](https://stellar.expert/explorer/testnet/tx/ba7dc3290a77bfaa009c603e7e9061c19d831ce55cc0d4b4e40c8ae53e7e6bc1) |
| [6484225](https://unborrow.vercel.app/receipt/3f2afe103eb616c0e0f784acbd34ca994739f2db29012069dc29b3a79d520c09?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484225.json) | [`3f2afe103eb616c0e0f784acbd34ca994739f2db29012069dc29b3a79d520c09`](https://stellar.expert/explorer/testnet/tx/3f2afe103eb616c0e0f784acbd34ca994739f2db29012069dc29b3a79d520c09) |
| [6484200](https://unborrow.vercel.app/receipt/fb60fe70ae5e27d9cfb99c180dd0b8fd301615415d3457aa7ce210e28ac488af?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484200.json) | [`fb60fe70ae5e27d9cfb99c180dd0b8fd301615415d3457aa7ce210e28ac488af`](https://stellar.expert/explorer/testnet/tx/fb60fe70ae5e27d9cfb99c180dd0b8fd301615415d3457aa7ce210e28ac488af) |
| [6484177](https://unborrow.vercel.app/receipt/6fa20f18a0404bfb1b6a6561a036c620e804ac2dbde872e1b9d18c6aaee8cc78?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484177.json) | [`6fa20f18a0404bfb1b6a6561a036c620e804ac2dbde872e1b9d18c6aaee8cc78`](https://stellar.expert/explorer/testnet/tx/6fa20f18a0404bfb1b6a6561a036c620e804ac2dbde872e1b9d18c6aaee8cc78) |
| [6484151](https://unborrow.vercel.app/receipt/7335949613d9eb06811044530ba2ec726a6bf687fa7353c9047e01a74b79eb7e?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484151.json) | [`7335949613d9eb06811044530ba2ec726a6bf687fa7353c9047e01a74b79eb7e`](https://stellar.expert/explorer/testnet/tx/7335949613d9eb06811044530ba2ec726a6bf687fa7353c9047e01a74b79eb7e) |
| [6484129](https://unborrow.vercel.app/receipt/4ac6cb85c3c3ed8b256d60e3d50ece7849a2554f036a67dc13ae77ed45a31b03?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484129.json) | [`4ac6cb85c3c3ed8b256d60e3d50ece7849a2554f036a67dc13ae77ed45a31b03`](https://stellar.expert/explorer/testnet/tx/4ac6cb85c3c3ed8b256d60e3d50ece7849a2554f036a67dc13ae77ed45a31b03) |
| [6484103](https://unborrow.vercel.app/receipt/b72b994552c83e9c8ec758288218701bcfb624184c6efd47c347d76dd1f87c5e?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484103.json) | [`b72b994552c83e9c8ec758288218701bcfb624184c6efd47c347d76dd1f87c5e`](https://stellar.expert/explorer/testnet/tx/b72b994552c83e9c8ec758288218701bcfb624184c6efd47c347d76dd1f87c5e) |
| [6484077](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6484077.json) | [`e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f`](https://stellar.expert/explorer/testnet/tx/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f) |
| [6483966](https://unborrow.vercel.app/receipt/07ac4fa6d0d58b5e5c7135ddbcb67ddac52650281dadfc597c41c9618c20cd9d?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6483966.json) | [`07ac4fa6d0d58b5e5c7135ddbcb67ddac52650281dadfc597c41c9618c20cd9d`](https://stellar.expert/explorer/testnet/tx/07ac4fa6d0d58b5e5c7135ddbcb67ddac52650281dadfc597c41c9618c20cd9d) |
| [6483917](https://unborrow.vercel.app/receipt/2f3bcf03fab3ae8cf34effe9587dc20397edbf70ae1cd97c6ca6ad415a42dac0?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6483917.json) | [`2f3bcf03fab3ae8cf34effe9587dc20397edbf70ae1cd97c6ca6ad415a42dac0`](https://stellar.expert/explorer/testnet/tx/2f3bcf03fab3ae8cf34effe9587dc20397edbf70ae1cd97c6ca6ad415a42dac0) |
| [6483877](https://unborrow.vercel.app/receipt/01f24b7657ce7116eb8ba6d5649d88a974057d91212bb0a212c062210ca428b3?source=saved_archive) | 28 Dec | [JSON](records/receipts/blend-v21-rfq-6483877.json) | [`01f24b7657ce7116eb8ba6d5649d88a974057d91212bb0a212c062210ca428b3`](https://stellar.expert/explorer/testnet/tx/01f24b7657ce7116eb8ba6d5649d88a974057d91212bb0a212c062210ca428b3) |
| [6425671](https://unborrow.vercel.app/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) | 24 Dec | [JSON](records/receipts/blend-v21-6425671.json) | [`9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5`](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) |

### Isolated On Ice (1 close)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6367102](https://unborrow.vercel.app/receipt/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930?source=saved_archive) | 21 Dec | [JSON](records/receipts/on-ice.json) | [`94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930`](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) |

### Blend V2 Legacy (1 close)

| Ledger | UTC | XDR | Transaction hash on Stellar Expert |
| ---: | --- | --- | --- |
| [6351607](https://unborrow.vercel.app/receipt/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df?source=saved_archive) | 20 Dec | [JSON](records/receipts/run1-tight.json) | [`cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df`](https://stellar.expert/explorer/testnet/tx/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df) |

The [filmed Blend V2.1 close at L6457170](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive) is stored separately. [Decoded JSON](docs/evidence/receipt-6457170.json) | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae)

## Verification

After [installing dependencies](README.md#how-to-run), run the offline checks from the repository root.

~~~sh
npm run check:archives
npm run check:rfq
npm run check:settlement
npm run check:guard
~~~

1. The [manifest](records/archives.sha256) covers the 18 closes plus four supporting files for [Guard checks](records/guard-checks.json), the [status change](records/on-ice-status.json), a [tight position](records/sandbox/tight.json) and the [On Ice rehearsal](evidence/on-ice-rehearsal.json). The decoder checks hashes, signatures, authorizations, events, transfers, fee accounting and debt clearance.
2. The Guard check compares the included Wasm bytes with the upload, verifies both pinned market constructors and checks [five finalized rejections](evidence/stage2-verification.json) for missing borrower or dealer authorization, an impossible payout, a cancelled quote and a replay. Those failures, deployment transactions and other supporting records are excluded from the count.

The [archive checks](scripts/check-archives.mjs) pin the signed XDR checksums, ledgers, contract pairs, fee bids, transfers and decoded JSON for the 15 V2.1 RFQs and L6425671. Every archived close must have zero debt and zero debt shares. [Negative tests](tests/receipts.test.mjs) reject crossed markets and substituted XDR. The On Ice exception is restricted to its original hash and isolated contracts.

To reproduce the Guard binary, use [Rust 1.100.1](rust-toolchain.toml) with the `wasm32v1-none` target and [Stellar CLI 30.1.0](https://github.com/stellar/stellar-cli/releases/tag/v30.1.0). The optimized build matched the uploaded 8,906-byte Wasm byte for byte.

~~~sh
stellar contract build --locked --out-dir target/guard
cmp target/guard/close_quote_guard.wasm evidence/close_quote_guard.wasm
~~~

Run `npm run check:hosted` to compare production HTML and JSON with all 18 historical receipts, the filmed projection and the separate L6524849 receipt and evidence file. This check uses saved records only.

For a read-only comparison, run `npm run check:receipts`. It reports transactions outside RPC history separately. When Horizon omits full metadata, the check compares the signed envelope, result, ledger and fee.

For L6425671 the archived envelope and result XDR matched RPC byte for byte. The metadata differed in the ordering of ledger changes and the node’s `core_metrics.invoke_time_nsecs` diagnostic. The decoded changes, events, amounts and fee accounting matched. The original signed record and its checksum are preserved. A separate RPC read at L6426249 confirmed the V2.1 instance configuration and both executable hashes. Saved evidence can be checked after history expires, but does not independently establish ledger consensus. Testnet resets can invalidate live links.

## Full Orbit work

Work evidenced during the [14–29 December 2026 competition](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules), through 28 December UTC. Blend, Stellar and wallet software are existing integrations.

| Date in December (UTC) | Unborrow work and evidence |
| --- | --- |
| 20 | Deployed and exercised the [Guard](evidence/stage2-deployment.json), including cancellation and rejection cases. Preserved the [Blend V2 Legacy receipt](records/receipts/run1-tight.json) at L6351607. |
| 21 | Compared active and On Ice behavior and settled the [isolated position](#on-ice). |
| 22–24 | Tested V2 quotes and Sandbox closes. Retired V2 receipts are archived offline. |
| 24 | Bound the same Guard Wasm to the V2.1 pool at [L6424626](evidence/v21-guard-6424626.json). Verified market isolation, the CPU reserve and one [single-dealer close](#blend-v21) at L6425671. |
| 25 | Verified a two-dealer V2 close on the public desk. The signed record is archived offline. |
| 28 | Verified [15 competitive V2.1 RFQs](#public-marketplace-rfq) and retained the [filmed receipt](#comparison-receipts) separately. |

## Mainnet screening

The [Market Fit study](docs/market-fit.md) covers the 24 December 2026 Mainnet snapshot at L66172327. Seven of 66 loans passed the wallet and signing screen, with 24,278.88 USDC in outstanding debt across four active V2.1 and three On Ice V2 positions. No Mainnet signatures were requested. The [methodology and snapshot](docs/market-fit/method.md) support arithmetic checks offline. The [sensitivity analysis](docs/market-fit/sensitivity.md) separates modeled prices from controlled Testnet settlements.

## Candidate checks

### Blend V2.1 receipts, 28 December 2026

All 18 signed archives passed offline verification. Testnet RPC matched all 16 V2.1 closes and the isolated On Ice close. The V2 Legacy close at L6351607 was outside RPC history. Horizon matched the signed envelope, result, ledger and fee for all 18 but supplied no result metadata.

The pinned V2.1 pool and Guard matched at L6484869. The clean build passed typecheck, 188 core tests and 23 Guard tests on macOS 26.6.2 arm64 with Node 22.22.0, npm 10.9.4 and Rust 1.100.1. Playwright 1.66.0 on Chrome 159 passed 262 app tests, nine visual and receipt tests and 50 local review tests after reruns. Two desktop checks were skipped on mobile.

### Earlier Linux CI and recorded macOS results

The [first Linux CI run](https://github.com/momimba/unborrow/actions/runs/52093397628) passed 184 core tests, 18 archived closes verified offline, build, typecheck and 23 Rust tests. Browser and live-network checks remain separate. The 26 December candidate based on `76b4896b` passed with funding and live submission disabled; the deployed release remains [`68468aa`](#rfq-settlement-release).

| Local checks on macOS arm64 | Result |
| --- | --- |
| Node 22.22.0, npm 10.9.4 | Clean locked install, production build, typecheck and **184/184** core tests passed. **18/18** archives and both Guard configurations passed offline. All 18 decoded receipts matched Testnet RPC. |
| Playwright 1.66.0, Chromium | **310 passed** (252 app, 8 visual and receipt, 50 local review), **2 skipped** on mobile (desktop-only), **0 failed**. |
| [Rust 1.100.1](rust-toolchain.toml), Stellar CLI 30.1.0 | `cargo test --locked` passed **23/23**. The rebuilt Guard matched the [uploaded Wasm](#verification) byte for byte. |

### RFQ settlement and Market Fit, 26 December 2026

The candidate based on `76b4896b9e145e3fbabbcb541d8954776abcb4f0` matched the [release](#rfq-settlement-release) file for file. On macOS arm64 with Node 22.22.0 and npm 10.9.4, **184/184 core tests** passed with Testnet submission disabled and all seven funding limits at zero. The build, typecheck, archive, Guard, evidence, [Market Fit replay](docs/market-fit/replay.mjs) and manifest checks passed. Chromium passed **310 Playwright tests** (252 app, 8 visual and receipt, 50 local review). Two desktop layout checks skipped on mobile. No tests failed or needed a retry.

The historical L6438057 archive supplied the finalized XDR for a local replay. The desk saved **Settled** before reading balances. Adding 1 XLM to the borrower or dealer wallet in a simulated L6438058 snapshot flagged a mismatch. A failed read or timeout marked the check unavailable. Reloading preserved the settlement and receipt in each case. Thirteen invalid or inconclusive results stayed **Pending** under the original hash, with no receipt saved and no resend.

### Combined local candidate, 26 December 2026

The local candidate is based on `6fb93faa908042e2b6606c7834b2a64426403b25`. The [release manifest](scripts/release.mjs) identified **199 build inputs** (2,511,482 bytes), with SHA-256 `eed61abe7483fa9e7637e3604c8c315fe55ca72069049d0b0740aad95fa995e4` over the ordered file records. This fingerprint identifies the inputs tested locally. Documentation and the pitch deck stay outside the deployment.

- A fresh source copy on macOS arm64 with Node 22.22.0 and npm 10.9.4 passed the locked install, production build, typecheck, evidence checks and **178/178 core tests**. All seven funding limits were zero and live submission was disabled.
- Playwright 1.66.0 on Chromium passed **308 tests** across the app (250), visual and receipt checks (8) and local review (50). Two desktop layout checks skipped on mobile. No tests failed or needed a retry.
- **18/18** archived closes passed offline. The read-only Testnet comparison matched all 18 decoded records. Horizon again omitted full metadata. Both Guard configurations and five archived rejection cases passed. All **23/23 Rust tests** passed and the rebuilt Wasm matched the archived binary byte for byte.
- A separate local production build from the 199 inputs served the Sandbox demo, Proofs and all 18 receipt pages. Their JSON downloads matched the signed records. The downloaded [On Ice summary](README.md#on-ice-summary) matched the rebuilt bytes and passed its offline checks with and without the saved receipt.

### Earlier candidate checks

On 25 December 2026, **175/175** core tests passed offline at `dc0b6e8` on macOS arm64 with Node 22.22.0 and npm 10.9.4, zero budgets and submission disabled.

A clean macOS arm64 checkout with Node 22.22.0 and npm 10.9.4 passed the locked install, production build, typecheck, 170 core tests, 18 archive checks and both Guard configurations. Chromium passed 306 tests, including all 18 receipt pages and JSON downloads. Two desktop-only cases skipped on mobile. At 1440 and 390 px the first link in Proofs opened L6438057 and the downloaded JSON matched the verified record. The local checks kept funding and live submission disabled. See [commands and environments](README.md#how-to-run).

## Production verification

The checks below describe earlier releases and their original receipt sets.

### RFQ settlement release

Vercel built commit `68468aafd64e86c873bc51eb981f9040dddb1dd3` from source in one Production deployment. [unborrow.vercel.app](https://unborrow.vercel.app/) served `dpl_J7NEP2gzDLZT5se5zj6EctZgF3fX`, ready on **26 December 2026 at 12:43:42 UTC**. No Preview was created. The rollback target is `dpl_CYiQuFFWEiiNsrXtF2W45FYB6bVP`.

The [release manifest](scripts/release.mjs) recorded these SHA-256 values over ordered file records on the clean release commit. All 199 source paths, modes and upload IDs reported by Vercel matched the local inputs. The documentation and tests stayed outside the deployment.

| Release set | Files | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Source at `68468aa` | 331 | 4,660,629 | `abff3b0aa7aa8b79bf01fc56c3bd25a669e95b43a81e2f30d1b8352bafe9d5b7` |
| Build inputs | 199 | 2,513,940 | `9daad403cedfef7a8774909455d3dd8ffcc8089e04b1b8d73db00141cfc27bc5` |

**Production checks passed from 12:43 to 12:46 UTC** in Chromium 160.0.8195.19, in both themes at 1440 and 390 px. The checks requested no signatures and sent no transactions.

- **Sandbox and Proofs.** In four fresh sessions, **Try Sandbox → Get quotes** showed two dealers. Selecting A left 32.8772332 XLM in the demo. B had **Best terms** and left 34.8772331 XLM. Both showed zero USDC debt. There were **0 requests to `/api/sandbox`**. [Proofs](https://unborrow.vercel.app/proofs) listed 18 receipts in descending ledger order. Each session downloaded the matching L6438057 JSON.
- **Receipts.** In each theme, **18/18 HTML pages** returned 200 and showed **Archive verified** at both widths. **18/18 archived JSON responses** returned 200 and matched the decoded XDR field for field, including zero debt and zero debt shares. The JSON bytes matched across themes.
- **Balance status.** Four additional sessions used the deployed UI with a browser-local wallet fixture and a locally supplied request response. All 16 checks passed across legacy, verified, mismatched and unavailable observations. The existing line showed the warning when balances differed and omitted the later ledger when no snapshot was available. All four sessions opened the L6381316 receipt from the settled view. No private request reached the server.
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
- **Proofs.** **View verified proofs** opened [Proofs](https://unborrow.vercel.app/proofs) at both widths. The list showed 18 unique archive links in descending ledger order, starting with L6438057. Guard checks showed all five recorded rejections.
- **Receipts.** **18/18 HTML pages** showed **Archive verified**. Their ledgers, hashes, repayments, refunds, payouts, collateral and fees matched the signed records. **18/18 JSON responses** matched the locally decoded XDR field for field, including zero debt and zero debt shares. Each reported `saved_archive`. At both widths we opened the first receipt and clicked **Download JSON**. The download matched the saved record in both sessions.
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

In [the V2.1 example](https://unborrow.vercel.app/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive), the dealer funded the USDC repayment and received 250.1234567 XLM in the same transaction.

[Modeled costs and assumptions](docs/market-fit/sensitivity.md).

## Architecture and quote eligibility

V2.1 and legacy V2 share adapter and Guard code. Each market has its own pool and Guard instance. New public RFQs use V2.1 only.

| Layer | Responsibility |
| --- | --- |
| [Quote Desk](lib/exit/comparison.ts) (Next.js) | Checks [pool status](lib/exit/position.ts), funding, signatures, simulation and limits before submission. |
| [Soroban Guard](contracts/close_quote_guard/src/lib.rs) (Rust) | Verifies authorizations, market, assets, expiry, cancellation and replay. Enforces spend cap, payout and zero debt shares. |
| [Receipt reader](lib/proof.ts) (Stellar SDK) | Decodes Stellar XDR; checks transfers, signed terms and fees. |

Borrowers set payout and fee limits; dealers cover the repayment cap. Sandbox and Marketplace rank offers by remaining collateral minus the maximum network fee in whole stroops. Ties favor the lower fee, then the lower quote hash. Fees come from the borrower’s wallet, not the collateral.

Dealers can price manually; their potential earnings come from the spread between the collateral received and the USDC and costs they cover. Live Testnet: eligible loan, supported [wallet](lib/wallet.ts), dealer USDC and borrower XLM for fees. Automatic funding disabled. [Receipt decoder](lib/receipts.ts).

## Comparison receipts

**Sandbox preview provenance.** The [fixture code](app/sandbox/preview.ts) decodes the signed [L6351607 record](records/receipts/run1-tight.json) and uses the [recorded review state](records/sandbox/tight.json). Dealer B's 250.1234567 XLM payout is from that settled quote; Dealer A is an illustrative unsigned alternative. The comparison is simulated and broadcasts nothing. [Saved receipt](https://unborrow.vercel.app/receipt/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df?source=saved_archive) | [Stellar Horizon](https://horizon-testnet.stellar.org/transactions/cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df).

The [18 bundled receipts](#receipt-registry) support offline verification. The filmed close at L6457170 has a separate [server archive](https://unborrow.vercel.app/api/receipts/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive) and [saved JSON projection](docs/evidence/receipt-6457170.json). Prices are controlled test inputs.

| Close on Stellar Expert | USDC repaid | XLM to dealer | XLM left in Blend | Net fee (XLM) |
| --- | ---: | ---: | ---: | ---: |
| [V2.1 two-dealer RFQ, filmed (L6457170)](https://stellar.expert/explorer/testnet/tx/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae) | 1.0000035 | 2.4500000 | 11.1780575 | 0.1523635 |
| [V2.1, one dealer (L6425671)](https://stellar.expert/explorer/testnet/tx/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5) | 9.0003207 | 22.5000000 | 13.5101530 | 0.0410694 |
| [V2.1 two-dealer RFQ (L6484077)](https://stellar.expert/explorer/testnet/tx/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f) | 100.0000398 | 250.1234567 | 34.8776371 | 0.0511073 |
| [On Ice (L6367102)](https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930) | 100.0000009 | 250.1234567 | 34.8765433 | 0.2710253 |

In the [V2.1 close](DEPLOYMENT.md#blend-v21), Blend returned 0.0496793 USDC from the 9.05 USDC cap directly to the dealer. Compare the [verified JSON](docs/evidence/receipt-6425671.json) with the explorer transaction above.

The [V2.1 demo video](https://youtu.be/FF4q99o2bSQ) shows the two-dealer RFQ at L6457170. Both dealer wallets were controlled for the demo. [Saved demo receipt](https://unborrow.vercel.app/receipt/69bef9f2790e9b7e06f3f00eae9aaf90273141bf3efea6d371207067a45c15ae?source=saved_archive).

## Restricted-pool summary

The [downloadable summary](public/on-ice-summary-v1.zip) and [offline check](scripts/on-ice/NOTICE.txt) cover integrity, recorded references and arithmetic, not signatures, chain inclusion or simulation replay. The full rehearsal archive remains private because it contains local and third-party artifacts not cleared for redistribution. Rebuild with Node.js 22.18+ from the repository root.

~~~sh
node scripts/on-ice/pack.mjs | cmp - public/on-ice-summary-v1.zip
~~~

`npm run check:archives` compares the summary with the verified status change and close. `npm run release:manifest` checks the rebuilt bytes against the ZIP and page checksum.

## Local verification commands

Install and start using [How to run](README.md#how-to-run). Verify [Proofs](http://127.0.0.1:3000/proofs), [V2.1 at L6425671](http://127.0.0.1:3000/receipt/9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5?source=saved_archive) or [V2.1 RFQ at L6484077](http://127.0.0.1:3000/receipt/e3bab5b96378961a8b9529ac68d58fa4399f344239373909ef9baeb59be0545f?source=saved_archive). Stop with Ctrl+C before optional checks; the release manifest requires a Git checkout.

~~~sh
npm run check:archives
npm run check:rfq
npm run check:settlement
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

Keep ports 3219, 3100 and 3220 free. Run `npm run test:exit` for the Marketplace subset used by CI. It uses fixture wallets, simulated ledger reads and local storage with funding and live submission disabled. Receipt tests may read Testnet transactions. Live Sandbox and settlement scripts require separate approval.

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
