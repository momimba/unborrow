import { Keypair, Operation, Transaction } from "@stellar/stellar-sdk";
import { builder, checkDeployment, setupState, server } from "../../lib/chain.ts";
import { fundAccount, openLoan, prepareTrustlines, type Provision } from "../../lib/client.ts";
import { verifyEnvelope } from "../../lib/proof.ts";
import { delay } from "../../lib/retry.ts";
import { submit } from "../../lib/submit.ts";
import { CAP, check, ISSUER, NETWORK, usd } from "../../lib/terms.ts";
import type { Progress } from "./settlement.ts";

const silent = () => {};

// Keep the first failure for diagnostics. Cancellation prevents new work,
// but an in-flight provider call or journaled send still has to settle.
export async function drainPreparation<T>(jobs: (() => Promise<T>)[], cancel?: () => void) {
  let failure: { reason: unknown } | undefined;
  const results = await Promise.allSettled(jobs.map(async job => {
    try { return await job(); }
    catch (reason) {
      if (!failure) {
        failure = { reason };
        cancel?.();
      }
      throw reason;
    }
  }));
  if (failure) throw failure.reason;
  return results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

function signer(key: Keypair, faucet = false) {
  return async (tx: Transaction, who: string) => {
    check(who === key.publicKey() && tx.networkPassphrase === NETWORK &&
      tx.source === (faucet ? ISSUER : who), "Unexpected Testnet signer.");
    const signed = new Transaction(tx.toXdr(), NETWORK);
    signed.sign(key);
    verifyEnvelope(signed, who);
    return signed;
  };
}

async function prepareDealer(key: Keypair, state: Awaited<ReturnType<typeof fundAccount>>, provision?: Provision) {
  const who = key.publicKey();
  for (let attempt = 0; ; attempt++) {
    try {
      // The client validates the original issuer signature and all eight operations.
      return await prepareTrustlines(who, "dealer", silent, signer(key, true), state, provision);
    } catch (error) {
      // The public faucet can race another visitor using the issuer sequence.
      // Only a definitive bad-sequence rejection permits a new faucet request.
      const hash = error instanceof Error && error.message.match(/^Testnet rejected ([a-f0-9]{64}): ERROR txBadSeq$/)?.[1];
      if (!hash || attempt >= 2) throw error;
      await delay(attempt ? 2000 : 750);
      const [record, now] = await Promise.all([server.getTransaction(hash), setupState(who)]);
      if (now.trust && now.usdc >= CAP) return;
      check(record.status === "NOT_FOUND" && record.txHash === hash && now.usdc === 0n,
        "Faucet confirmation is uncertain.");
      state = now;
    }
  }
}

export async function openSandbox(report: (data: Progress) => void, provision?: Provision,
  borrowerKey = Keypair.random(), dealerKeys = [Keypair.random(), Keypair.random()]) {
  report({ step: "fund" });
  await checkDeployment();
  const recipientKey = Keypair.random();
  const dealers = dealerKeys.map(key => key.publicKey());
  const borrower = borrowerKey.publicKey();
  const recipient = recipientKey.publicKey();
  const signBorrower = signer(borrowerKey);
  const [b, first, second] = await drainPreparation(
    [borrower, ...dealers].map(who => () => fundAccount(who, silent, provision)), provision?.cancel);
  check(b.source && !b.trust && !b.hasDebt && !first.trust && !second.trust, "Expected fresh Sandbox accounts.");

  report({ step: "trust" });
  // Batch compatible operations with the borrower as source. Neither dealer
  // receives the loan proceeds or pays the other dealer's setup fees.
  const setup = builder(b.source)
    .addOperation(Operation.changeTrust({ asset: usd }))
    .addOperation(Operation.createAccount({ destination: recipient, startingBalance: "3" }))
    .addOperation(Operation.changeTrust({ asset: usd, source: recipient }))
    .setTimeout(300).build();
  setup.sign(borrowerKey, recipientKey);
  await drainPreparation<unknown>([
    () => (provision?.send ?? submit)(setup, silent),
    // Both issuer-signed faucet transactions share the *same* source. Fetch
    // the second only after the first has finalized and its trustlines exist.
    () => prepareDealer(dealerKeys[0], first, provision).then(() => prepareDealer(dealerKeys[1], second, provision)),
  ], provision?.cancel);
  report({ step: "loan" });
  const sandboxLoan = await openLoan(borrower, dealers[0], silent, signBorrower,
    { recipient, secondDealer: dealers[1] }, provision);
  return { run: { borrower, dealers, recipient, sandboxLoan }, dealerKeys, signBorrower };
}
