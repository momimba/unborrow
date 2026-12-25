import { randomUUID } from "node:crypto";
import { Keypair, type Transaction } from "@stellar/stellar-sdk";
import { openSandbox } from "../../app/sandbox/accounts.ts";
import { assertTestnet, server } from "../chain.ts";
import type { Provision } from "../client.ts";
import { validateFaucet } from "../faucet.ts";
import { setup } from "../funding.ts";
import { txId } from "../proof.ts";
import { delay } from "../retry.ts";
import { submit } from "../submit.ts";
import { check, ISSUER } from "../terms.ts";
import { checkFence, checkIssuerClaim, claimFunding, claimIssuer, classifyPrepError, coldProviderTicket, finishFunding, grantIssuer, notePrepTxOutcome, ready,
  recordPrepTx, sweep, TARGET, type Identity, type Lease, type PrepStage, type PrepTx, type State } from "./state.ts";
import type { PoolStore } from "./store.ts";
import { validatePosition } from "./validate.ts";

export function summary(state: State, now = Date.now()) {
  sweep(state, now);
  return {
    ready: state.slots.filter(slot => ready(state, slot)).length, target: TARGET,
    startedToday: state.funded, warmLimit: state.limits.warm, totalToday: state.total, globalLimit: state.limits.total,
    busy: !!state.lease || !!state.grant, reconciling: !!state.issuer,
  };
}

// A crashed worker may have submitted a shared issuer transaction. Check its
// hash, sequence and actual ledger time before allowing the next issuer send.
// Never submit that old envelope again.
export async function reconcileIssuer(store: PoolStore) {
  const { state } = await store.read();
  const intent = state.issuer;
  if (!intent || (state.lease && state.lease.until > Date.now())) return;
  const [record, source] = await Promise.all([
    server.getTransaction(intent.hash), server.getAccount(intent.source), assertTestnet(),
  ]);
  check(intent.source === ISSUER && record.txHash === intent.hash, "Wrong funding record.");
  if (record.status === "NOT_FOUND" && BigInt(source.sequenceNumber()) < BigInt(intent.sequence) &&
    !(intent.maxTime > 0 && Number(record.latestLedgerCloseTime) > intent.maxTime)) return;
  await store.update(s => {
    if (s.issuer?.hash === intent.hash && (!s.lease || s.lease.until <= Date.now())) delete s.issuer;
  });
}

function intent(tx: Transaction) {
  check(tx.source === ISSUER, "Wrong funding source.");
  return { hash: txId(tx), source: tx.source, sequence: tx.sequence, maxTime: Number(tx.timeBounds?.maxTime ?? 0) };
}

// For the cold fallback on an enabled coordinator. Only a public issuer-signed
// transaction leaves this function. The worker must commit its exact hash
// before submission. A grant abandoned before that step safely expires.
export async function coldFaucet(store: PoolStore, owner: Identity, who: string) {
  const until = Date.now() + 70_000;
  for (let n = 0; n < 36 && Date.now() < until; n++) {
    if (n) await delay(2000);
    const { state } = await store.read();
    sweep(state, Date.now());
    const ticket = coldProviderTicket(state, owner, Date.now());
    check(ticket.grants < 6 && ticket.accounts.includes(who) && state.grant?.session !== owner.session,
      "Missing or busy cold ticket.");
    if (state.lease || state.grant) continue;
    if (state.issuer) {
      await reconcileIssuer(store);
      if ((await store.read()).state.issuer) continue;
    }
    const claim = randomUUID();
    const expires = await store.update(s => claimIssuer(s, owner, Date.now(), claim, who));
    check(expires && expires > Date.now(), "Shared issuer unavailable.");
    let first = true;
    const fence = async () => {
      await store.update(s => {
        const current = checkIssuerClaim(s, owner, Date.now(), claim, who);
        // setup calls the fence again on each transport retry.
        if (!first) {
          check(current.grants < 6, "Cold funding unavailable.");
          current.grants++;
        }
      });
      first = false;
    };
    const { transaction } = await setup("faucet", who, fence, AbortSignal.timeout(expires - Date.now()));
    check(transaction, "Missing issuer transaction.");
    const grant = intent(validateFaucet(transaction, who));
    await store.update(s => grantIssuer(s, owner, Date.now(), claim, who, grant));
    return { transaction };
  }
  throw new Error("Shared issuer unavailable.");
}

type PrepTracker = {
  stage: PrepStage;
  failedStage?: PrepStage;
  borrower: string;
  dealers: string[];
  recipient?: string;
  outcomes: Record<string, PrepTx["outcome"]>;
};

export type ProvisionOptions = {
  signal?: AbortSignal;
  cancel?: () => void;
  now?: () => number;
};

function txStage(tx: Transaction): PrepTx["stage"] {
  if (tx.source === ISSUER) return "faucet";
  return tx.operations[0]?.type === "invokeHostFunction" ? "loan" : "trust";
}

export function provision(store: PoolStore, lease: Lease, tracker?: PrepTracker, options?: ProvisionOptions): Provision {
  const clock = options?.now ?? Date.now;
  const signal = options?.signal;
  const assertLive = () => { check(!signal?.aborted, "Funding lease lost."); };
  const fence = async () => {
    assertLive();
    checkFence((await store.read()).state, lease, clock());
    assertLive();
  };
  return {
    cancel: options?.cancel,
    async fund(who) {
      try {
        return await setup("fund", who, fence, signal);
      } catch (error) {
        if (tracker && !tracker.failedStage) tracker.failedStage = "fund";
        throw error;
      }
    },
    async faucet(who) {
      try {
        const result = await setup("faucet", who, fence, signal);
        check(result.transaction, "Issuer transaction missing.");
        return { transaction: result.transaction };
      } catch (error) {
        if (tracker && !tracker.failedStage) tracker.failedStage = "faucet";
        throw error;
      }
    },
    async send(tx, report) {
      assertLive();
      const shared = tx.source === ISSUER;
      const hash = txId(tx);
      const stage = txStage(tx);
      if (tracker) {
        tracker.stage = stage;
        if (stage === "trust" && !tracker.recipient) {
          const created = tx.operations.find(op => op.type === "createAccount");
          if (created?.type === "createAccount") tracker.recipient = created.destination;
        }
      }
      // 1. Durable pre-submit checkpoint for every preparatory transaction hash.
      // Piggybacks on the shared issuer write for faucet sends; adds one bounded
      // CAS write for borrower trust/loan sends.
      await store.update(s => {
        assertLive();
        const now = clock();
        const slot = checkFence(s, lease, now);
        check(!slot.prep?.txs.some(item => item.hash === hash), "Preparatory transaction already journaled.");
        if (shared) {
          check(!s.issuer, "Previous issuer transaction unresolved.");
          s.issuer = intent(tx);
        }
        recordPrepTx(s, lease, now, {
          stage, hash, shared,
          borrower: tracker?.borrower, dealers: tracker?.dealers, recipient: tracker?.recipient,
          outcomes: tracker?.outcomes,
        });
      });
      // 2. Revalidate lease, fence, expiry and committed transaction identity
      // AFTER storage acknowledgement and immediately BEFORE network submission.
      assertLive();
      const { state: verified } = await store.read();
      const activeSlot = checkFence(verified, lease, clock());
      const prep = activeSlot.prep;
      check(prep?.slot === lease.slot && prep.fence === lease.fence && prep.namespace === verified.namespace &&
        txId(tx) === hash && prep.txs.some(item => item.hash === hash && item.stage === stage &&
          !!item.shared === shared && !item.outcome), "Preparatory journal missing.");
      if (shared) check(verified.issuer?.hash === hash, "Issuer journal changed.");
      assertLive();

      let final = false;
      let outcome: NonNullable<PrepTx["outcome"]> = "uncertain";
      try {
        const record = await submit(tx, report);
        final = true;
        outcome = "confirmed";
        if (tracker) tracker.outcomes[hash] = outcome;
        return record;
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.startsWith("Testnet rejected " + hash + ": ERROR ")) {
          final = true;
          outcome = "rejected";
        } else if (message.startsWith("Testnet transaction " + hash + " failed at ledger ")) {
          final = true;
          outcome = "failed";
        }
        if (tracker) {
          tracker.outcomes[hash] = outcome;
          if (!tracker.failedStage) tracker.failedStage = stage;
        }
        throw error;
      } finally {
        if (shared && final) await store.update(s => {
          const now = clock();
          checkFence(s, lease, now);
          check(s.issuer?.hash === hash, "Issuer journal changed.");
          delete s.issuer;
          notePrepTxOutcome(s, lease, now, hash, outcome);
        }).catch(() => {});
      }
    },
  };
}

export async function replenishOne(store: PoolStore) {
  await reconcileIssuer(store);
  const slot = randomUUID();
  const lease = await store.update(s => claimFunding(s, Date.now(), slot));
  if (!lease) return false;
  const borrower = Keypair.random();
  const dealers = [Keypair.random(), Keypair.random()];
  const controller = new AbortController();
  const tracker: PrepTracker = {
    stage: "init",
    borrower: borrower.publicKey(),
    dealers: dealers.map(key => key.publicKey()),
    outcomes: {},
  };
  try {
    const prov = provision(store, lease, tracker, {
      signal: controller.signal,
      cancel: () => controller.abort(),
    });
    const { run } = await openSandbox(progress => {
      if (progress.step === "fund" || progress.step === "trust" || progress.step === "loan") {
        tracker.stage = progress.step;
      }
    }, prov, borrower, dealers);
    tracker.recipient = run.recipient;
    tracker.stage = "validate";
    const { observation: opened } = await validatePosition(run);
    const position = { run, opened, borrowerKey: borrower.secret(), dealerKeys: dealers.map(key => key.secret()) };
    await store.update(s => finishFunding(s, lease, Date.now(), position));
    return true;
  } catch (error) {
    controller.abort();
    // Partial funding can strand a disposable Testnet account. It never makes
    // this slot eligible for reservation or gives the budget back.
    const code = classifyPrepError(error);
    await store.update(s => finishFunding(s, lease, Date.now(), undefined, {
      stage: tracker.failedStage ?? tracker.stage, error: code,
      borrower: tracker.borrower, dealers: tracker.dealers, recipient: tracker.recipient,
      outcomes: tracker.outcomes,
    })).catch(() => {});
    throw new Error("Testnet pool preparation failed.");
  }
}

export async function replenish(store: PoolStore, limit = 1) {
  check(Number.isInteger(limit) && limit >= 1 && limit <= TARGET, "Invalid warm count.");
  for (let i = 0; i < limit; i++) if (!await replenishOne(store)) break;
  return summary((await store.read()).state);
}
