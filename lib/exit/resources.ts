import { Address, nativeToScVal, xdr, type Transaction } from "@stellar/stellar-sdk";
import { accountKeys, quoteKey } from "../chain.ts";
import { check, checkTerms, NETWORK, type Terms } from "../terms.ts";
import { discoveryKeys } from "./discovery.ts";
import { marketFor, v2, type BlendMarket } from "./market.ts";

// Stellar Testnet ContractComputeV0. One full fee increment costs exactly
// the same at every starting instruction count, including rounding.
export const V21_CPU = Object.freeze({ increment: 10_000, cost: 3n, limit: 400_000_000 });

const symbol = xdr.ScVal.scvSymbol;
const code = (hash: string) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
const poolData = (m: BlendMarket, key: xdr.ScVal[]) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
  contract: new Address(m.pool).toScAddress(), durability: xdr.ContractDataDurability.persistent,
  key: xdr.ScVal.scvVec(key),
}));

export function nonceKey(dealer: string, nonce: bigint) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(dealer).toScAddress(), durability: xdr.ContractDataDurability.temporary,
    key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce })),
  }));
}

export function additionalKeys(borrower: string, m: BlendMarket = v2) {
  check(marketFor(m.network, m.guard) === m, "Unverified market.");
  // Blend reserve IDs distinguish supplied collateral (2*i+1) and debt (2*i).
  const emissions = [2 * m.collateralIndex + 1, 2 * m.debtIndex].flatMap(reserve_id => [
    poolData(m, [symbol("EmisData"), xdr.ScVal.scvU32(reserve_id)]),
    poolData(m, [symbol("UserEmis"), nativeToScVal({ reserve_id, user: borrower },
      { type: { reserve_id: ["symbol", "u32"], user: ["symbol", "address"] } })]),
  ]);
  return { wasm: [code(m.guardHash), code(m.poolHash), code(m.oracleHash)], emissions };
}

// Reject any unexpected write, signer account, contract or nonce. Simulation
// determines the resource amounts and the subset of optional emission rows.
export function checkFootprint(tx: Transaction, terms: Terms, nonce: bigint) {
  checkTerms(terms);
  const market = marketFor(NETWORK, terms.guard);
  const wire = tx.toEnvelope();
  check(wire.type === "envelopeTypeTx" && wire.value.tx.ext.type === "sorobanData", "Missing footprint.");
  const { readOnly, readWrite } = wire.value.tx.ext.value.resources.footprint;
  const k = discoveryKeys(terms.borrower, market);
  const { wasm, emissions } = additionalKeys(terms.borrower, market);
  const writes = [...accountKeys(terms.dealer), nonceKey(terms.dealer, nonce), quoteKey(terms),
    k.usdcBalance, k.position, k.reserves[0], k.reserves[2], k.xlmBalance];
  const required = [k.guard, k.pool, k.usdc, k.xlm, k.reserves[1], k.reserves[3], wasm[0], wasm[1]];
  const optional = [k.auction, ...emissions];
  const contains = (list: xdr.LedgerKey[], key: xdr.LedgerKey) => list.some(k => k.equals(key));
  const all = [...readOnly, ...readWrite];
  check(new Set(all.map(key => key.toXdr("base64"))).size === all.length &&
    writes.every(key => contains(readWrite, key)) && required.every(key => contains(readOnly, key)) &&
    readWrite.every(key => contains(writes, key) || contains(emissions, key)) &&
    readOnly.every(key => contains(required, key) || contains(optional, key)), "Unexpected close footprint.");
}
