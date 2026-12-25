import { Address, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { check, positive, type Terms } from "./terms.ts";

export const addr = (id: string) => new Address(id).toScVal();
export const randomNonce = () => String(crypto.getRandomValues(new BigUint64Array(1))[0]);

// The ten fields are encoded as a canonical symbol-keyed Soroban struct.
// contract_address is included separately in the Rust tuple for domain separation.
export function quoteValue(t: Terms) {
  check(/^(0|[1-9][0-9]{0,19})$/.test(t.nonce) && BigInt(t.nonce) < 1n << 64n, "Invalid quote nonce.");
  return nativeToScVal({
    pool: t.pool, borrower: t.borrower, dealer: t.dealer,
    debt_asset: t.debtAsset, collateral_asset: t.collateralAsset,
    expected_debt_shares: positive(t.debtShares), max_repay_amount: positive(t.cap),
    agreed_collateral_payout: positive(t.payout), expiry_ledger: t.expiryLedger, nonce: BigInt(t.nonce),
  }, { type: {
    pool: ["symbol", "address"], borrower: ["symbol", "address"], dealer: ["symbol", "address"],
    debt_asset: ["symbol", "address"], collateral_asset: ["symbol", "address"],
    expected_debt_shares: ["symbol", "i128"], max_repay_amount: ["symbol", "i128"],
    agreed_collateral_payout: ["symbol", "i128"], expiry_ledger: ["symbol", "u32"], nonce: ["symbol", "u64"],
  } });
}

export function quoteHash(t: Terms) {
  return xdr.encodeBytes(hash(xdr.ScVal.scvVec([addr(t.guard), quoteValue(t)]).toXdr()), "hex");
}

export function invocation(contract: string, fn: string, args: xdr.ScVal[],
  subInvocations: xdr.SorobanAuthorizedInvocation[] = []) {
  const call = new xdr.InvokeContractArgs({
    contractAddress: new Address(contract).toScAddress(), functionName: fn, args,
  });
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
    subInvocations,
  });
}

export function request(request_type: number, address: string, amount: bigint) {
  return nativeToScVal({ address, amount, request_type }, {
    type: {
      address: ["symbol", "address"], amount: ["symbol", "i128"], request_type: ["symbol", "u32"],
    },
  });
}

export function closeTree(t: Terms, role: "borrower" | "dealer") {
  const cap = positive(t.cap);
  const transfers = role === "dealer" ? [invocation(t.debtAsset, "transfer", [
    addr(t.dealer), addr(t.pool), nativeToScVal(cap, { type: "i128" }),
  ])] : [];
  const submit = invocation(t.pool, "submit", [
    addr(t.borrower), addr(t.dealer), addr(t.dealer),
    xdr.ScVal.scvVec([request(5, t.debtAsset, cap), request(3, t.collateralAsset, positive(t.payout))]),
  ], transfers);
  return invocation(t.guard, "execute_close", [quoteValue(t)], [submit]);
}

export const cancelTree = (t: Terms) => invocation(t.guard, "cancel_quote", [quoteValue(t)]);
