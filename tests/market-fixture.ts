import { randomBytes } from "node:crypto";
import { Keypair, rpc, Transaction, type xdr } from "@stellar/stellar-sdk";
import { decodeReceipt, txId, verifyEnvelope } from "../lib/proof.ts";
import { check, NETWORK, PRINCIPAL, RATE } from "../lib/terms.ts";
import { checkLoan, LOAN_COLLATERAL } from "../lib/exit/test-loan.ts";
import type { loanNetwork } from "../lib/exit/loan-service.ts";
import { v2, v21, type BlendMarket } from "../lib/exit/market.ts";
import { newSession } from "../lib/exit/authentication.ts";
import { validateLimits } from "../lib/exit/limits.ts";
import { digest, requestMessage } from "../lib/exit/message.ts";
import type { Challenge, Limits } from "../lib/exit/types.ts";
import { exitHandlers } from "../lib/exit/http.ts";
import { evaluatePosition } from "../lib/exit/position.ts";
import { RequestStore } from "../lib/exit/store.ts";
import { localKey, requestBackend } from "../lib/exit/sqlite.ts";
import { eligiblePosition, type DealerAccount, type MarketNetwork } from "../lib/exit/network.ts";
import { inputs } from "./exit-fixture.ts";
import { finalized, finalizedLoan, fixtureLoan, localPosition, simulation } from "./market-xdr.ts";

export type Scenario = { time: number; borrower: string; dealers: string[] };
export function actors(n = 2, time = Math.floor(Date.now() / 1000)) {
  const owner = Keypair.random();
  const dealers = Array.from({ length: n }, () => Keypair.random());
  return { owner, dealers, scenario: { time, borrower: owner.publicKey(), dealers: dealers.map(d => d.publicKey()) } };
}

export function marketFixture(directory: string, scenario: Scenario, market: BlendMarket = v21) {
  const key = localKey(true, directory)!;
  const { borrower, dealers } = scenario;
  const origin = "http://127.0.0.1:3219";
  const accounts: Record<string, DealerAccount> = Object.fromEntries(dealers.map((who, i) => [who, {
    permitted: true, spendable: String(2000000000 + i),
    balances: { xlm: String(9000000000 + i), usdc: String(2000000000 + i) },
  }]));
  const state = {
    time: scenario.time, reads: 0, attempts: 0, writes: 0, rpc: 0, records: 0, enforces: 0, sends: 0, saves: 0,
    enabled: true, active: true, invalid: false, loseReply: false, loseSend: false, miss: false, changed: false,
    alternative: undefined as ReturnType<typeof inputs> | undefined,
    input: inputs(borrower, scenario.time, market), used: new Set<string>(), accounts,
    fee: 2500000, dealerFees: new Map<string, number>(), instructions: 500000,
    sequence: "55555", nonce: 71n, fixedNonce: false, crossed: 0,
    envelope: undefined as Transaction | undefined, record: undefined as rpc.Api.GetSuccessfulTransactionResponse | undefined,
    saved: undefined as rpc.Api.GetSuccessfulTransactionResponse | undefined,
    beforeSwap: undefined as (() => Promise<void>) | undefined,
    extraAuth: undefined as xdr.SorobanAuthorizationEntry | undefined,
    simulateFailure: false, spentElsewhere: false, wrongHash: false, disabledDealer: "", conflicts: 0,
  };
  const makeStore = () => new RequestStore(key, id => {
    const backend = requestBackend(id, directory);
    return {
      async read() { state.reads++; return backend.read(); },
      async swap(expected, ciphertext) {
        state.attempts++;
        if (state.beforeSwap) await state.beforeSwap();
        if (state.conflicts > 0) { state.conflicts--; return false; }
        const ok = await backend.swap(expected, ciphertext);
        if (ok) state.writes++;
        if (ok && state.loseReply) { state.loseReply = false; throw new Error("Dropped CAS reply"); }
        return ok;
      },
    };
  });
  const position = () => {
    check(!state.invalid && state.active, "Ineligible fixture.");
    return eligiblePosition(evaluatePosition(state.input), market);
  };
  // Reproduce a V2 challenge issued before the cutoff. Seed the encrypted row
  // only for tests that need a request already committed under the old policy.
  function legacyRequest(limits: Limits) {
    check(market === v2, "Expected a legacy fixture.");
    const db = makeStore(), snapshot = position(), createdAt = state.time;
    const id = randomBytes(24).toString("hex"), validUntil = createdAt + 90;
    const challenge: Challenge = { version: 1, id, validUntil, nonce: randomBytes(32).toString("base64url"), snapshot };
    const challengeHash = digest(requestMessage(origin, challenge, limits));
    const { cookie, ownerHash } = newSession(db.sessionKey, origin, borrower, id, challengeHash, validUntil, createdAt);
    const { ledger, asOf, dRate, debt } = snapshot;
    return {
      challenge, cookie: cookie.split(";")[0],
      seed: () => db.create({ version: 1, id, createdAt, snapshot, limits, ...validateLimits(snapshot, limits, createdAt),
        checked: { ledger, asOf, dRate, debt }, ownerHash, challengeHash }),
    };
  }
  function advance(n = 6) {
    state.time += n;
    state.input.asOf += n;
    state.input.ledger += n;
    state.input.debt.data.d_rate += BigInt(n) * 10_000n;
  }
  const net: MarketNetwork = {
    enabled: () => state.enabled,
    async availability(q) { return { ledger: state.input.ledger, unused: !state.used.has(q.id) }; },
    async archived(hash) {
      check(state.saved && state.saved.txHash === hash, "No fixture archive.");
      return state.saved;
    },
    async current(who, participants) {
      state.rpc++;
      check(who === borrower && !state.spentElsewhere, "Wrong borrower or closed position.");
      const p = position();
      return { position: p, sequence: state.sequence, positionXdr: localPosition(p),
        borrower: { xlm: "7000000000", usdc: "0" }, used: state.used,
        accounts: Object.fromEntries(participants.map(address => [address, accounts[address]])) };
    },
    async simulate(tx, mode) {
      if (mode === "record") state.records++;
      else state.enforces++;
      check(!state.simulateFailure && tx.signatures.length === 0, "Refused simulation.");
      const ledger = state.input.ledger + (state.crossed-- > 0 ? 1 : 0);
      const sim = simulation(tx, ledger, mode, state.fixedNonce ? state.nonce : state.nonce++,
        state.fee, state.instructions, state.dealerFees);
      if (state.extraAuth) sim.result.auth.push(state.extraAuth);
      return sim;
    },
    async send(tx) {
      state.sends++;
      verifyEnvelope(tx, borrower);
      state.envelope = tx;
      state.record = finalized(tx, position());
      state.spentElsewhere = true;
      if (state.loseSend) throw new Error("Dropped RPC response");
    },
    async lookup(hash) {
      const record = state.record;
      if (!state.miss && record && hash === record.txHash) return state.wrongHash ? { ...record, txHash: "0".repeat(64) } : record;
      return { status: rpc.Api.GetTransactionStatus.NOT_FOUND, txHash: hash, latestLedger: state.input.ledger,
        latestLedgerCloseTime: state.time, oldestLedger: 1, oldestLedgerCloseTime: 1 };
    },
    async after(who, participants) {
      const record = state.record!;
      const result = decodeReceipt(record);
      check(who === borrower && record.txHash === txId(new Transaction(record.envelopeXdr, NETWORK)), "Bad record.");
      const dealer = result.terms.dealer;
      const balances = Object.fromEntries(participants.map(address => {
        const original = accounts[address].balances!;
        return [address, address !== dealer ?
          { ...original, xlm: String(BigInt(original.xlm) + (state.changed ? 1n : 0n)) } :
          { xlm: String(BigInt(original.xlm) + BigInt(result.payout)),
            usdc: String(BigInt(original.usdc) - BigInt(result.debtSpent)) }];
      }));
      return { ledger: record.ledger, borrower: { usdc: "0", xlm: String(7000000000n - BigInt(result.fee)) },
        dealers: balances, collateralShares: result.collateral.sharesLeft };
    },
    async latest() { return state.input.ledger; },
    async save(record) { state.saves++; state.saved = record; },
  };
  const opening = {
    lookups: [] as string[],
    recipient: "", sends: 0, rechecks: 0, record: undefined as rpc.Api.GetSuccessfulTransactionResponse | undefined,
  };
  function emptyPosition(recipient: string) {
    check(market === v21, "Unexpected test loan market.");
    opening.recipient = recipient;
    state.input.debt.data.d_rate = state.input.collateral.data.b_rate = RATE;
    state.input.debtShares = PRINCIPAL;
    state.input.collateralShares = LOAN_COLLATERAL;
  }
  const loans: typeof loanNetwork = {
    enabled: net.enabled,
    async price(who, recipient, approved) {
      check(who === borrower && recipient === opening.recipient && state.active && !opening.record &&
        state.input.status === v21.allowedStatus, "Loan no longer available.");
      const tx = approved ?? fixtureLoan(who, recipient, state.time);
      check(!tx.signatures.length, "A signature reached simulation.");
      checkLoan(tx, who, recipient, state.time);
      if (approved) opening.rechecks++;
      return { tx, ledger: state.input.ledger };
    },
    async send(tx) {
      check(state.enabled && !opening.record && opening.rechecks, "Unexpected loan send.");
      verifyEnvelope(tx, borrower);
      opening.sends++;
      state.input.ledger++;
      opening.record = finalizedLoan(tx, opening.recipient, position());
      if (state.loseSend) throw new Error("Dropped loan response");
    },
    async lookup(hash) {
      opening.lookups.push(hash);
      return !state.miss && opening.record?.txHash === hash ? opening.record : net.lookup(hash);
    },
  };
  const makeApi = () => exitHandlers({ net, loans, now: () => state.time, store: async () => makeStore(),
    inspect: async (who, _compare, selected = v2) => {
      check(who === borrower, "Unexpected discovery.");
      if (market === selected && opening.recipient && !opening.record)
        return { state: "no-debt", borrower, ledger: state.input.ledger, poolStatus: state.input.status, asOf: state.time };
      if (market === selected) {
        const view = evaluatePosition(state.input);
        if (opening.record && _compare) view.withdrawal = { amount: "2380952381", result: "blocked" };
        return view;
      }
      if (state.alternative?.market === selected) return evaluatePosition(state.alternative);
      return { state: "no-debt", borrower };
    }, signer: async who => who === borrower && state.active });
  const api = makeApi();
  function req(body?: object, cookie = "", path = "/api/requests", site = origin) {
    return new Request(site + path, { method: body ? "POST" : "GET", headers: {
      host: new URL(site).host, origin: site, "content-type": "application/json",
      "x-unborrow-borrower": borrower, ...(cookie ? { cookie } : {}),
    }, body: body && JSON.stringify(body) });
  }
  return { origin, net, api, makeApi, makeStore, state, borrower, dealers, req, advance, position, legacyRequest,
    opening, emptyPosition };
}
