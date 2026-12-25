import { type Transaction, xdr } from "@stellar/stellar-sdk";
import { verifyAddressSignature } from "./auth.ts";
import { closeTree, quoteHash } from "./codec.ts";
import { check, NETWORK, type Terms, USDC, XLM } from "./terms.ts";

// Read-only exception for exactly one finalized close in the isolated
// rehearsal. Never used to build, sign or authorize a new transaction.
export const ice = {
  hash: "94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930",
  ledger: 6367102,
  quote: "36670e2863c1fff089ececa8d93bf30da8329f4e535d9525edacd49f57808d9d",
  guard: "CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL",
  pool: "CAVKCSGLV5YTVOMCNDO5Q2LUXIVG62UJUKBTNNOU35QVQ74OOXQAXS4Q",
  debtIndex: 1,
} as const;

export function verifyRehearsal(tx: Transaction, terms: Terms) {
  const op = tx.operations[0];
  const tree = closeTree(terms, "borrower");
  check(tx.networkPassphrase === NETWORK && xdr.encodeBytes(tx.hash(), "hex") === ice.hash &&
    terms.pool === ice.pool && terms.guard === ice.guard && terms.debtAsset === USDC &&
    terms.collateralAsset === XLM && quoteHash(terms) === ice.quote &&
    tx.source === terms.borrower && tx.memo.type === "none" && tx.ledgerBounds?.maxLedger === terms.expiryLedger + 1 &&
    tx.operations.length === 1 && !op.source && op.type === "invokeHostFunction" &&
    op.func.type === "hostFunctionTypeInvokeContract" && tree.function.type === "sorobanAuthorizedFunctionTypeContractFn" &&
    op.func.invokeContract.equals(tree.function.contractFn), "Wrong rehearsal transaction or market.");
  const [borrower, dealer] = op.auth ?? [];
  check(op.auth?.length === 2 && borrower.credentials.type === "sorobanCredentialsSourceAccount" &&
    borrower.rootInvocation.equals(tree) && dealer.rootInvocation.equals(closeTree(terms, "dealer")),
    "Unexpected rehearsal authorization tree.");
  verifyAddressSignature(dealer, terms);
}
