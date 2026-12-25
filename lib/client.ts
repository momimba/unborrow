import { Contract, Operation, rpc, Transaction } from "@stellar/stellar-sdk";
import { checkCancellation, checkCloseTx, decodeEntry, openLoanArgs, verifySigned } from "./auth.ts";
import { ensureBlendEmissionFootprint } from "./blend-footprint.ts";
import { assertTestnet, builder, checkDeployment, checkOpenForSigning, server, setupState, simulate, snapshot } from "./chain.ts";
import { validateFaucet } from "./faucet.ts";
import { txId } from "./proof.ts";
import {
  account, amount, CAP, check, DEPOSIT, NETWORK, POOL, type Quote, SANDBOX_DEPOSIT, UNIT, usd, verifyAccrual,
} from "./terms.ts";
import { submit } from "./submit.ts";
import { retryRead } from "./retry.ts";
import type { SignEnvelope } from "./wallet.ts";

type Report = (s: string) => void;

export async function call<T>(path: string, body?: object): Promise<T> {
  const request = async () => {
    const response = await fetch(path, {
      method: body ? "POST" : "GET", cache: "no-store",
      headers: body ? { "content-type": "application/json" } : {},
      body: body && JSON.stringify(body),
    });
    if (!body && (response.status === 429 || response.status >= 500)) {
      await response.body?.cancel();
      throw Object.assign(new Error(`Coordinator HTTP ${response.status}.`), { status: response.status });
    }
    const result = await response.json();
    check(response.ok && !result.error, result.error || `Coordinator HTTP ${response.status}.`);
    return result;
  };
  return body ? request() : retryRead(request);
}

export type Provision = {
  fund: (address: string) => Promise<unknown>;
  faucet: (address: string) => Promise<{ transaction: string }>;
  send: typeof submit;
  cancel?: () => void;
};

export const browserProvision: Provision = {
  fund: address => call("/api/setup", { action: "fund", address }),
  faucet: address => call("/api/setup", { action: "faucet", address }),
  send: submit,
};

export async function fundAccount(who: string, report: Report, provision = browserProvision) {
  report("Checking Testnet funding and trustlines.");
  const [initial] = await Promise.all([setupState(who), assertTestnet()]);
  let state = initial;
  if (!state.funded) {
    report("Requesting Testnet XLM from Friendbot.");
    await provision.fund(who);
    for (let n = 0; n < 15 && !state.funded; n++) {
      if (n) await new Promise(resolve => setTimeout(resolve, 1500));
      state = await setupState(who);
    }
    check(state.funded, "Friendbot funding still pending. Retry preparation.");
  }
  return state;
}

export async function prepareAccount(who: string, role: "borrower" | "dealer", report: Report, signEnvelope: SignEnvelope) {
  const state = await fundAccount(who, report);
  return prepareTrustlines(who, role, report, signEnvelope, state);
}

export async function prepareTrustlines(who: string, role: "borrower" | "dealer", report: Report,
  signEnvelope: SignEnvelope, state: Awaited<ReturnType<typeof setupState>>, provision = browserProvision) {
  if (role === "dealer" && state.usdc < CAP) {
    report("Fetching the issuer-signed Blend Testnet faucet transaction.");
    const response = await provision.faucet(who);
    const tx = validateFaucet(response.transaction, who);
    report("Confirm the four test trustlines and incoming faucet payments in Varial.");
    await provision.send(await signEnvelope(tx, who), report);
  } else if (role === "borrower" && !state.trust) {
    check(state.source, "Missing Testnet borrower.");
    const tx = builder(state.source).addOperation(Operation.changeTrust({ asset: usd }))
      .setTimeout(300).build();
    report("Confirm the test USDC trustline in Varial.");
    await provision.send(await signEnvelope(tx, who), report);
  }
  const done = await setupState(who);
  check(done.trust && (role === "dealer" ? done.usdc >= CAP : done.usdc === 0n),
    "Unexpected USDC balance or missing trustline. Use fresh wallets.");
  report(`Prepared ${role} on Testnet. USDC balance ${amount(done.usdc)}.`);
}

export async function openLoan(borrower: string, other: string, report: Report, signEnvelope: SignEnvelope,
  sandbox?: { recipient: string; secondDealer: string }, provision = browserProvision) {
  const dealer = account(other);
  const deposit = sandbox ? SANDBOX_DEPOSIT : DEPOSIT;
  const recipient = sandbox ? account(sandbox.recipient) : dealer;
  check(dealer !== borrower, "Use a separate dealer account.");
  report("Checking balances and simulating the Blend V2 loan.");
  const [b, d, second, proceeds] = await Promise.all([
    setupState(borrower), setupState(dealer),
    sandbox && setupState(account(sandbox.secondDealer)), sandbox && setupState(recipient),
    assertTestnet(), checkDeployment(),
  ]);
  check(b.source && b.trust && b.usdc === 0n && !b.hasDebt && b.balance > deposit + 2n * UNIT,
    "Borrower needs zero USDC, a trustline, no outstanding loan and sufficient XLM.");
  check(d.trust && d.usdc >= CAP, "Prepare the dealer first. Verify their public address.");
  if (sandbox) check(new Set([borrower, dealer, sandbox.secondDealer, recipient]).size === 4 &&
    second?.trust && second.usdc >= CAP && proceeds?.trust && proceeds.usdc === 0n,
    "Expected two funded dealers and a separate loan recipient.");
  const raw = builder(b.source).addOperation(new Contract(POOL).call("submit", ...openLoanArgs(borrower, recipient, deposit)))
    .setTimeout(300).build();
  const result = await simulate(raw, "record");
  check(result.result.auth.length === 1 && result.result.auth[0].credentials.type === "sorobanCredentialsSourceAccount",
    "Unexpected authorization for loan setup.");
  const assembled = rpc.assembleTransaction(raw, result).build();
  const { tx } = await ensureBlendEmissionFootprint(
    assembled,
    (...keys) => server.getLedgerEntries(...keys),
    { minLedger: result.latestLedger },
  );
  if (!sandbox) report(`Confirm ${(deposit / UNIT).toLocaleString("en-US")} XLM collateral and 100 test USDC borrowed to the dealer in Varial.`);
  const receipt = await provision.send(await signEnvelope(tx, borrower), report);
  const now = await snapshot(borrower, dealer);
  check(now.borrower.usdc === "0" && BigInt(now.debtShares) > 0n, "Loan position check failed.");
  report(`Loan confirmed at ledger ${receipt.ledger}. ${now.debtShares} raw debt shares, ${amount(now.debt)} USDC due, zero wallet USDC. ${receipt.txHash}`);
  return receipt.txHash;
}

export type Prepared = { quote: Quote; freshDealer: string; transaction: string };

export function review(original: Quote, prepared: Prepared) {
  const q = prepared.quote;
  const signed = verifySigned(original);
  const fresh = decodeEntry(prepared.freshDealer);
  check(q.id === original.id && q.signedEntry === original.signedEntry &&
    signed.rootInvocation.toXdr("base64") === fresh.rootInvocation.toXdr("base64"),
    "Dealer invocation mismatch. Refusing to sign.");
  check(q.before && q.signedAt && q.signedAt.ledger === original.signedAt?.ledger &&
    q.signedAt.debt === original.signedAt?.debt, "Signing observation changed.");
  verifyAccrual(original, q.before);
  verifyAccrual(q, q.before);
  const tx = new Transaction(prepared.transaction, NETWORK);
  checkCloseTx(tx, original);
  checkCloseTx(tx, q);
  check(txId(tx) === q.pendingHash && tx.signatures.length === 0, "Prepared transaction hash mismatch.");
  return tx;
}

export async function reviewForSigning(original: Quote, prepared: Prepared) {
  const tx = review(original, prepared);
  const ledger = prepared.quote.simulationLedger;
  check(ledger && ledger >= prepared.quote.before!.ledger, "Missing or stale borrower simulation.");
  await checkOpenForSigning(original.terms, ledger);
  return tx;
}

export async function cancelQuote(q: Quote, who: string, report: Report, sign: SignEnvelope) {
  check(q.state === "DEALER_SIGNED" && q.terms.dealer === who, "Only the quoted dealer can cancel.");
  verifySigned(q);
  const path = "/api/quotes/" + q.id;
  report("Simulating on-chain cancellation.");
  const prepared = await call<{ quote: Quote; transaction: string }>(path, { action: "cancel" });
  const tx = new Transaction(prepared.transaction, NETWORK);
  check(prepared.quote.id === q.id && prepared.quote.signedEntry === q.signedEntry &&
    prepared.quote.pendingCancelHash === txId(tx) && tx.signatures.length === 0,
    "Cancellation does not match the reviewed quote.");
  checkCancellation(tx, q.terms);
  report(`Approve cancel_quote in Varial. Maximum fee ${amount(tx.fee)} XLM.`);
  const signed = await sign(tx, who);
  checkCancellation(signed, q.terms);
  const receipt = await submit(signed, report);
  const { quote } = await call<{ quote: Quote }>(path, { action: "confirm", hash: receipt.txHash });
  check(quote.state === "CANCELLED" && quote.cancellation?.txHash === receipt.txHash,
    "Cancellation confirmation mismatch.");
  report("On-chain cancellation confirmed.");
  return quote;
}
