import { Asset, Keypair, Transaction } from "@stellar/stellar-sdk";
import { account, check, ISSUER, NETWORK, UNIT } from "./terms.ts";

const bundle = [
  ["USDC", 1_000n * UNIT], ["BLND", 5_000n * UNIT],
  ["wETH", UNIT / 2n], ["wBTC", UNIT / 20n],
] as const;

export function classicUnits(text: string) {
  check(/^\d+(\.\d{1,7})?$/.test(text), "Invalid classic asset amount.");
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * UNIT + BigInt(fraction.padEnd(7, "0"));
}

// A remote faucet provides a partially signed envelope. Authorize only the
// eight expected operations and require the issuer's original signature.
export function validateFaucet(encoded: string, who: string) {
  account(who);
  const tx = new Transaction(encoded, NETWORK);
  const issuer = Keypair.fromPublicKey(ISSUER);
  check(tx.source === ISSUER && tx.memo.type === "none" && tx.operations.length === bundle.length * 2 &&
    tx.signatures.length === 1 && issuer.verify(tx.hash(), tx.signatures[0].signature.toBytes()),
    "Invalid Blend faucet source, signature or operation count.");
  for (const [i, [code, amount]] of bundle.entries()) {
    const trust = tx.operations[i * 2];
    const payment = tx.operations[i * 2 + 1];
    check(trust.type === "changeTrust" && trust.source === who && trust.line instanceof Asset &&
      trust.line.code === code && trust.line.issuer === ISSUER && trust.limit === "922337203685.4775807",
      "Unexpected Blend faucet trustline.");
    check(payment.type === "payment" && (payment.source ?? tx.source) === ISSUER &&
      payment.destination === who && payment.asset.code === code && payment.asset.issuer === ISSUER &&
      classicUnits(payment.amount) === amount, "Unexpected Blend faucet payment.");
  }
  return tx;
}
