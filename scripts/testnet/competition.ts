// Independent read-only checks for the live Sandbox test. No key material,
// borrower signature, sendTransaction, or coordinator writes are needed.
import { Account, Operation, rpc, scValToNative, StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import { checkCloseTx, verifySigned } from "../../lib/auth.ts";
import { assertTestnet, builder, quoteState, readPosition, server, unchanged } from "../../lib/chain.ts";
import { closeTree, quoteHash, quoteValue } from "../../lib/codec.ts";
import { decodeReceipt, settlementEvents } from "../../lib/proof.ts";
import { feeBid, sameNetworkFee } from "../../lib/sandbox-fee.ts";
import { amount, check, GUARD, NETWORK, payoff, POOL, type Quote, type Terms, USDC, XLM } from "../../lib/terms.ts";

function attempt(q: Quote, terms: Terms = q.terms, source = new Account(terms.borrower, "0")) {
  const auth = [
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: closeTree(terms, "borrower"),
    }),
    verifySigned(q),
  ];
  const tx = builder(source).addOperation(Operation.invokeContractFunction({
    contract: GUARD, function: "execute_close", args: [quoteValue(terms)], auth,
  })).setTimeout(0).setLedgerbounds(0, terms.expiryLedger + 1).build();
  if (terms === q.terms) checkCloseTx(tx, q);
  check(tx.signatures.length === 0, "A replay must be unsigned.");
  return server.simulateTransaction(tx, undefined, "enforce", true);
}

function noTransfer(result: rpc.Api.SimulateTransactionResponse, code: number | "auth") {
  const reason = code === "auth" ? "HostError: Error(Auth, InvalidAction)" : `HostError: Error(Contract, #${code})`;
  check(rpc.Api.isSimulationError(result) && result.error.split("\n")[0] === reason,
    "Unexpected simulation outcome. Expected " + reason);
  if (code !== "auth") check(result.events.some(({ event, inSuccessfulContractCall }) => {
    const [topic, value] = event.body.value.topics;
    return !inSuccessfulContractCall && event.type.name === "diagnostic" && event.contractId &&
      StrKey.encodeContract(event.contractId.toBytes()) === GUARD && topic?.equals(xdr.ScVal.scvSymbol("error")) &&
      value?.type === "scvError" && value.value.type === "sceContract" && value.value.contractCode === code;
  }), "The guard's own rejection diagnostic is missing.");
  check(!result.events.some(({ event }) => event.type.name === "contract"),
    "An invalid quote reached a contract event.");
  return { ledger: result.latestLedger, reason, contractEvents: 0 };
}

export async function verifyOffers(a: Quote, b: Quote) {
  await assertTestnet();
  const t = a.terms;
  check(a.id !== b.id && t.dealer !== b.terms.dealer && t.borrower === b.terms.borrower &&
    t.cap === b.terms.cap && t.payout !== b.terms.payout && t.expiryLedger === b.terms.expiryLedger &&
    t.debtShares === b.terms.debtShares && a.atDraft && a.atDraft.ledger === b.atDraft?.ledger &&
    a.atDraft.positionXdr === b.atDraft.positionXdr && a.sandbox?.before.loan.txHash === b.sandbox?.before.loan.txHash &&
    a.sandbox?.competition?.otherId === b.id && b.sandbox?.competition?.otherId === a.id,
    "The signed offers do not match one position.");
  const ref = await readPosition(t.borrower, t.dealer, b.terms.dealer);
  const simulations = await Promise.all([a, b].map(async q => {
    const s = ref.forDealer(q.terms.dealer);
    const result = await attempt(q, q.terms, ref.source(t.borrower));
    check(q.state === "DEALER_SIGNED" && !q.pendingHash && q.signedAt && s.debtShares === q.terms.debtShares &&
      payoff(BigInt(s.debtShares), BigInt(s.dRate)) === BigInt(s.debt) &&
      BigInt(s.debt) <= BigInt(q.terms.cap) && BigInt(q.terms.cap) <= BigInt(s.dealer.usdc) &&
      rpc.Api.isSimulationSuccess(result) && !rpc.Api.isSimulationRestore(result) &&
      result.latestLedger >= s.ledger && result.latestLedger < q.terms.expiryLedger &&
      result.result?.retval.equals(xdr.ScVal.scvBytes(xdr.decodeBytes(quoteHash(q.terms), "hex"))),
      "Offer did not pass enforcement.");
    unchanged(q.signedAt, s);
    const events = result.events.filter(e => e.inSuccessfulContractCall && e.event.type.name === "contract").map(e => e.event);
    const { payout, debtSpent } = settlementEvents(events, q.terms);
    return { id: q.id, dealer: q.terms.dealer, payout: amount(payout), cap: amount(q.terms.cap),
      usdc: amount(s.dealer.usdc), ledger: result.latestLedger, simulatedSpend: amount(debtSpent) };
  }));

  const rejections = await verifyBindings(a, b);
  return { ledger: ref.observation.ledger, debt: amount(ref.observation.debt), shares: t.debtShares,
    expiry: t.expiryLedger, simulations, rejections };
}

// Each negative simulation reuses an authentic dealer entry. Only the
// request (or which signed entry is attached) differs from its control.
export async function verifyBindings(a: Quote, b: Quote) {
  const t = a.terms;
  const plusOne = (n: string) => String(BigInt(n) + 1n);
  const recipient = a.sandbox?.competition?.recipient;
  check(recipient && a.sandbox?.competition?.otherId === b.id, "Missing competing quote.");
  const mutations: [string, Quote, Terms, number | "auth"][] = [
    ["payout", a, { ...t, payout: plusOne(t.payout) }, "auth"],
    ["cap", a, { ...t, cap: plusOne(t.cap) }, "auth"],
    ["borrower", a, { ...t, borrower: recipient }, "auth"],
    ["dealer", b, { ...t }, "auth"],
    ["pool", a, { ...t, pool: GUARD }, 2],
    ["debt asset", a, { ...t, debtAsset: XLM }, 3],
    ["collateral asset", a, { ...t, collateralAsset: USDC }, 4],
  ];
  const rejections = [];
  for (const [label, q, changed, reason] of mutations) {
    rejections.push({ label, ...noTransfer(await attempt(q, changed), reason) });
  }
  return rejections;
}

// Once the comparison window has elapsed, check the exact same losing entry.
// This later expiry check cannot stand in for the pre-expiry #9 replay below.
export async function verifyExpiredOffer(q: Quote) {
  const { borrower, dealer, expiryLedger } = q.terms;
  const observe = () => readPosition(borrower, dealer);
  const [before] = await Promise.all([observe(), assertTestnet()]);
  check(before.observation.ledger > expiryLedger, "Offer has not expired.");
  const rejected = noTransfer(await attempt(q, q.terms, before.source(borrower)), 6);
  const after = await observe();
  check(rejected.ledger > expiryLedger && after.observation.ledger >= rejected.ledger, "Stale expiry check.");
  unchanged(before.observation, after.observation);
  return rejected;
}

export async function verifyClose(winner: Quote, other: Quote) {
  const { borrower, dealer } = winner.terms;
  const loser = other.terms.dealer;
  check(winner.state === "SETTLED" && winner.proof && winner.sandbox?.competition?.otherId === other.id &&
    other.sandbox?.competition?.otherId === winner.id && !other.pendingHash && other.signedAt &&
    loser !== dealer && other.terms.borrower === borrower && winner.terms.debtShares === other.terms.debtShares,
    "Mismatched competing quotes.");
  const hash = winner.proof.txHash;
  const observe = () => readPosition(borrower, dealer, loser);
  const [record, before, won, lost] = await Promise.all([
    server.getTransaction(hash), observe(), quoteState(winner.terms), quoteState(other.terms), assertTestnet(),
  ]);
  check(record.status === "SUCCESS" && record.txHash === hash && record.resultMetaXdr.type === "v4" &&
    won.state === "Settled" && lost.state === "Open", "Expected exactly one terminal quote.");
  const decoded = decodeReceipt(record, winner);
  const bid = feeBid(new Transaction(record.envelopeXdr, NETWORK));
  check(sameNetworkFee(decoded.networkFee, winner.proof.networkFee) && BigInt(decoded.networkFee.debitStroops) <= bid,
    "Finalized network fee differs from the quote proof.");
  const transfers = record.resultMetaXdr.value.operations[0].events.filter(e =>
    scValToNative(e.body.value.topics[0]) === "transfer").map(e => ({
      contract: e.contractId && StrKey.encodeContract(e.contractId.toBytes()),
      from: scValToNative(e.body.value.topics[1]), to: scValToNative(e.body.value.topics[2]),
      amount: amount(scValToNative(e.body.value.data)),
    }));
  const idle = before.forDealer(loser).dealer;
  check(transfers.every(t => (t.contract === USDC || t.contract === XLM) &&
    [POOL, dealer].includes(t.from) && [POOL, dealer].includes(t.to)) &&
    idle.usdc === other.signedAt.dealer.usdc && idle.xlm === other.signedAt.dealer.xlm &&
    before.observation.debt === "0" && before.observation.debtShares === "0" &&
    before.observation.collateralShares === decoded.collateral.sharesLeft && decoded.ledger <= before.observation.ledger,
    "Settlement transfers, remaining collateral or other dealer balance mismatch.");

  const [second, first] = await Promise.all([
    attempt(other, other.terms, before.source(borrower)), attempt(winner, winner.terms, before.source(borrower)),
  ]);
  const losingReplay = noTransfer(second, 9);
  const winningReplay = noTransfer(first, 7);
  const after = await observe();
  check(before.observation.ledger <= losingReplay.ledger && losingReplay.ledger <= after.observation.ledger &&
    losingReplay.ledger < other.terms.expiryLedger, "Replay was stale or expired.");
  unchanged(before.observation, after.observation);
  unchanged(before.forDealer(loser), after.forDealer(loser));
  return { transfers, losingReplay, winningReplay, losingDealer: loser, bid: String(bid), networkFee: decoded.networkFee,
    unchangedUsdc: amount(idle.usdc), unchangedXlm: amount(idle.xlm), collateralShares: after.observation.collateralShares };
}
