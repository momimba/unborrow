import type { Participants } from "../competition.ts";
import { account, check, positive, type Snapshot } from "../terms.ts";

const minute = 60_000;
export const TARGET = 3;
export const DAILY_LIMIT = 12; // Absolute ceiling across all funding paths in this store.
export const WARM_LIMIT = 8;
const dayMs = 86_400_000;
function configured(key: string, fallback: number, max = DAILY_LIMIT) {
  const raw = process.env[key] ?? String(fallback);
  check(/^(0|[1-9][0-9]?)$/.test(raw) && Number(raw) <= max, "Invalid Testnet daily limit.");
  return Number(raw);
}

function optionalGateLimit(key: string, max: number) {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return undefined;
  check(/^(0|[1-9][0-9]?)$/.test(raw) && Number(raw) <= max, "Invalid Testnet gate limit.");
  return Number(raw);
}

export function gateLimits() {
  const total = optionalGateLimit("SANDBOX_GATE_TOTAL_LIMIT", DAILY_LIMIT);
  const warm = optionalGateLimit("SANDBOX_GATE_WARM_LIMIT", WARM_LIMIT);
  const cold = optionalGateLimit("SANDBOX_GATE_COLD_LIMIT", DAILY_LIMIT);
  const direct = optionalGateLimit("SANDBOX_GATE_DIRECT_LIMIT", DAILY_LIMIT);
  if (process.env.VERCEL_ENV === "preview" || [total, warm, cold, direct].some(n => n !== undefined)) {
    check(direct === 0 && ((warm === 3 && cold === 1 && total === 4) ||
      (warm === 0 && cold === 0 && total === 0)), "Missing or invalid RC gate limits.");
  }
  return { total, warm, cold, direct };
}

export function budgets() {
  const total = configured("SANDBOX_GLOBAL_DAILY_LIMIT", DAILY_LIMIT, DAILY_LIMIT);
  const warm = configured("SANDBOX_WARM_DAILY_LIMIT", Math.min(WARM_LIMIT, total), WARM_LIMIT);
  check(warm <= total, "Warm limit exceeds global limit.");
  // An RC gate must never lower the shared authority's sticky daily limits.
  if (process.env.VERCEL_ENV === "preview")
    check(total === DAILY_LIMIT && warm === WARM_LIMIT, "Invalid Preview daily limits.");
  return { total, warm };
}
export const SESSION_MS = 30 * minute;
export const READY_MS = 12 * 60 * minute;
export const LEASE_MS = 3 * minute;
export const OFFER_CLAIM_MS = 35_000;
export const SESSION_LIMIT = 4;
const RATE_WINDOW = 15 * minute;

export type Identity = { session: string; idempotency: string; tokenHash: string; until: number };
export type Position = { run: Participants; opened: Snapshot; borrowerKey: string; dealerKeys: string[] };
export type Selection = {
  id: string; quoteId: string; envelope: string; limit: string;
  ledger: number; simulationLedger: number; debt: string;
};
export type Phase = "preparing" | "ready" | "reserved" | "offered" | "selected" |
  "authorizing" | "broadcast" | "settled" | "rejected" | "retired";
export type PrepStage = "init" | "fund" | "trust" | "faucet" | "loan" | "validate";
export type PrepErrorCode =
  | "storage_footprint"
  | "tx_failed"
  | "tx_rejected"
  | "tx_uncertain"
  | "simulation_failed"
  | "friendbot_unavailable"
  | "faucet_unavailable"
  | "lease_lost"
  | "validation_failed"
  | "rpc_unavailable"
  | "prep_failed";
export type PrepTx = {
  stage: "trust" | "faucet" | "loan";
  hash: string;
  shared?: boolean;
  outcome?: "confirmed" | "failed" | "rejected" | "uncertain";
};
export type PrepDiagnostic = {
  slot: string;
  fence?: number;
  day?: number;
  namespace?: string;
  startedAt: number;
  updatedAt: number;
  expires?: number;
  stage: PrepStage;
  borrower?: string;
  dealers?: string[];
  recipient?: string;
  txs: PrepTx[];
  outcome?: "failed" | "expired" | "retired";
  error?: PrepErrorCode;
  legacy?: boolean;
};
export type NamespaceUsage = { warm: number; cold: number; direct: number; total: number };
const PREP_LOG_LIMIT = 24;
const PREP_LOG_MS = 7 * dayMs;

export type Slot = {
  id: string; phase: Phase; expires: number;
  namespace?: string;
  fence?: number;
  hadReady?: boolean;
  position?: Position;
  owner?: Identity;
  claim?: { id: string; until: number };
  rounds?: number;
  selections?: number;
  offerIds?: string[];
  selection?: Selection;
  attempt?: { quoteId: string; selectionId: string; hash: string; fee: string; approvedFee: string };
  prep?: PrepDiagnostic;
};
export type Lease = { slot: string; fence: number; until: number };
export type FundingIntent = { hash: string; source: string; sequence: string; maxTime: number };
type IssuerGrant = { session: string; until: number } & (
  { claim: string; address: string; intent?: never } |
  { intent: FundingIntent; claim?: never }
);
export type State = {
  schema: 2;
  // The active pool name is provided by the store, never by a client.
  namespace?: string;
  day: number;
  funded: number;
  total: number;
  limits: ReturnType<typeof budgets>;
  fence: number;
  lease?: Lease;
  issuer?: FundingIntent;
  grant?: IssuerGrant;
  cold?: { namespace?: string; session: string; until: number; retainUntil: number; grants: number; done?: boolean;
    accounts: string[]; dealers: string[]; recipients?: string[] }[];
  direct?: { namespace?: string; address: string; fund?: boolean; faucet?: boolean }[];
  slots: Slot[];
  rates: { client: string; at: number; session?: string }[];
  prepLog?: PrepDiagnostic[];
  nsUsage?: Record<string, NamespaceUsage>;
};

export function emptyState(): State {
  return { schema: 2, day: 0, funded: 0, total: 0, limits: budgets(), fence: 0, slots: [], rates: [] };
}

function archivePrep(s: State, entry: PrepDiagnostic) {
  const log = (s.prepLog ??= []).filter(item => item.slot !== entry.slot);
  log.push(entry);
  if (log.length > PREP_LOG_LIMIT) log.splice(0, log.length - PREP_LOG_LIMIT);
  s.prepLog = log;
}

export function classifyPrepError(error: unknown): PrepErrorCode {
  const message = error instanceof Error ? error.message : "";
  if (/sceStorage|ExceededLimit|outside of the footprint|EmisData/i.test(message)) return "storage_footprint";
  if (/^Testnet transaction [a-f0-9]{64} failed at ledger /.test(message)) return "tx_failed";
  if (/^Testnet rejected [a-f0-9]{64}: ERROR /.test(message)) return "tx_rejected";
  if (/^Confirmation (unavailable|pending) for [a-f0-9]{64}/.test(message)) return "tx_uncertain";
  if (/simulation failed|Simulation missing result/i.test(message)) return "simulation_failed";
  if (/Friendbot/i.test(message)) return "friendbot_unavailable";
  if (/faucet|issuer/i.test(message)) return "faucet_unavailable";
  if (/Funding lease lost/i.test(message)) return "lease_lost";
  if (/Unusable loan|Insufficient dealer|Unhealthy|Cannot align|position check failed|Expected fresh/i.test(message)) return "validation_failed";
  if (/fetch failed|timeout|ECONNRESET|429|502|503|504/i.test(message)) return "rpc_unavailable";
  return "prep_failed";
}

export function retire(slot: Slot) {
  slot.phase = "retired";
  delete slot.position;
  delete slot.selection;
  delete slot.claim;
  delete slot.prep;
}

function checkUsage(s: State) {
  if (s.nsUsage === undefined) return;
  check(s.nsUsage && typeof s.nsUsage === "object" && !Array.isArray(s.nsUsage), "Invalid namespace accounting.");
  let warm = 0, other = 0;
  for (const usage of Object.values(s.nsUsage)) {
    check(usage && [usage.warm, usage.cold, usage.direct, usage.total].every(n => Number.isSafeInteger(n) && n >= 0) &&
      usage.warm + usage.cold + usage.direct === usage.total, "Invalid namespace accounting.");
    warm += usage.warm;
    other += usage.cold + usage.direct;
  }
  // Legacy charges predate namespace counters and must remain in the total.
  check(warm <= s.funded && other <= s.total - s.funded, "Invalid namespace accounting.");
}

export function namespaceUsage(s: State): NamespaceUsage {
  const name = s.namespace;
  check(name, "Missing funding namespace.");
  checkUsage(s);
  return s.nsUsage && Object.hasOwn(s.nsUsage, name)
    ? s.nsUsage[name] : { warm: 0, cold: 0, direct: 0, total: 0 };
}

function gateAllows(s: State, kind: "warm" | "cold" | "direct") {
  const gate = gateLimits();
  if (gate.total === undefined) return true;
  const usage = namespaceUsage(s);
  return usage.total < gate.total && usage[kind] < gate[kind]!;
}

function recordNamespaceStart(s: State, kind: "warm" | "cold" | "direct") {
  if (!s.namespace) return;
  const map = (s.nsUsage ??= {});
  const usage = namespaceUsage(s);
  map[s.namespace] = usage;
  usage[kind]++;
  usage.total++;
}

export function sweep(s: State, now: number) {
  checkUsage(s);
  const priorDay = s.day;
  const priorFence = s.fence;
  const priorFunded = s.funded;
  const day = Math.floor(now / dayMs);
  const limit = budgets();
  if (s.day < day) {
    s.day = day;
    s.funded = s.total = 0;
    s.limits = limit;
    delete s.direct;
    delete s.nsUsage;
  } else {
    // A restart or another deployment may tighten today's budget, never refill it.
    s.limits.total = Math.min(s.limits.total, limit.total);
    s.limits.warm = Math.min(s.limits.warm, limit.warm, s.limits.total);
  }
  if (s.lease && s.lease.until <= now) delete s.lease;
  if (s.grant && s.grant.until <= now) delete s.grant;
  if (s.cold) s.cold = s.cold.filter(ticket => ticket.retainUntil > now);
  for (const slot of s.slots) {
    if (slot.phase === "preparing" && (slot.id !== s.lease?.slot || slot.expires <= now)) {
      const entry: PrepDiagnostic = slot.prep
        ? { ...slot.prep, day: slot.prep.day ?? (priorDay || Math.floor(slot.expires / dayMs)), updatedAt: now, outcome: "expired", error: slot.prep.error ?? "lease_lost" }
        : { slot: slot.id, fence: slot.fence, day: priorDay || Math.floor(slot.expires / dayMs), namespace: slot.namespace, startedAt: Math.max(0, slot.expires - LEASE_MS), updatedAt: now, expires: slot.expires, stage: "init", txs: [], outcome: "expired", error: "lease_lost" };
      archivePrep(s, entry);
      retire(slot);
      continue;
    }
    if (slot.phase === "retired" && !slot.owner && !slot.attempt && !slot.hadReady && !s.prepLog?.some(item => item.slot === slot.id)) {
      // Preserve a sanitized historical tombstone before ordinary cleanup discards a legacy retired slot.
      archivePrep(s, {
        slot: slot.id,
        fence: slot.fence ?? (priorFence === 1 && priorFunded === 1 ? 1 : undefined),
        day: priorDay || Math.floor(slot.expires / dayMs),
        namespace: slot.namespace,
        startedAt: Math.max(0, slot.expires - LEASE_MS),
        updatedAt: now,
        expires: slot.expires,
        stage: "init",
        txs: [],
        outcome: "retired",
        legacy: true,
      });
    }
    if (slot.expires <= now && !slot.attempt) {
      if (slot.phase === "ready") slot.hadReady = true;
      retire(slot);
    }
    if (slot.phase === "authorizing" && slot.claim && slot.claim.until <= now) release(slot);
  }
  if (s.prepLog) {
    s.prepLog = s.prepLog.filter(item => item.updatedAt + PREP_LOG_MS > now);
    if (!s.prepLog.length) delete s.prepLog;
  }
  // An allocated slot is never recycled. Keep the mapping at least as long
  // as its authenticated cookie. Keep broadcast hashes for an extra day.
  s.slots = s.slots.filter(slot => slot.attempt
    ? slot.expires + 86_400_000 > now
    : slot.phase !== "retired" || (slot.owner?.until ?? 0) > now);
  s.rates = s.rates.filter(r => r.at + RATE_WINDOW > now);
}

export function ready(s: State, slot: Slot) {
  return slot.namespace === s.namespace && slot.phase === "ready" && !!slot.position;
}

function charge(s: State, now: number) {
  if (s.day !== Math.floor(now / dayMs) || s.total >= s.limits.total) return false;
  s.total++;
  return true;
}

function limited(s: State, client: string) {
  return s.rates.filter(r => r.client === client).length >= SESSION_LIMIT;
}

export function claimFunding(s: State, now: number, id: string) {
  sweep(s, now);
  if (s.lease || s.grant || s.issuer || s.funded >= s.limits.warm || !gateAllows(s, "warm") ||
    s.slots.filter(slot => ready(s, slot)).length >= TARGET) return;
  check(!s.slots.some(slot => slot.id === id), "Duplicate pool slot.");
  if (!charge(s, now)) return;
  s.funded++;
  recordNamespaceStart(s, "warm");
  s.lease = { slot: id, fence: ++s.fence, until: now + LEASE_MS };
  s.slots.push({ id, namespace: s.namespace, fence: s.lease.fence, phase: "preparing", expires: s.lease.until });
  return s.lease;
}

// On an enabled but empty pool, the cold worker retains its own keys.
// Coordinate its two issuer-sourced sends with the pool and other visitors.
export function coldTicket(s: State, owner: Identity, client: string, now: number) {
  sweep(s, now);
  const slot = assigned(s, owner, now);
  check(!slot || slot.phase === "retired", "Warm reservation is active.");
  const tickets = s.cold ??= [];
  const existing = tickets.find(t => t.session === owner.session);
  if (existing) return existing.namespace === s.namespace && gateLimits().cold !== 0 &&
    !existing.done && existing.until > now ? "cold" as const : "limited" as const;
  if (s.total >= s.limits.total || !gateAllows(s, "cold")) return "quota" as const;
  // A retired warm slot and its fallback are one client start. A cold-only
  // start shares the same rolling allowance as warm and direct funding.
  const counted = s.rates.some(r => r.session === owner.session);
  if (!counted && limited(s, client)) return "limited" as const;
  if (!charge(s, now)) return "quota" as const;
  recordNamespaceStart(s, "cold");
  if (!counted) s.rates.push({ client, at: now, session: owner.session });
  tickets.push({ namespace: s.namespace, session: owner.session, until: Math.min(now + RATE_WINDOW, owner.until), retainUntil: owner.until,
    grants: 0, accounts: [], dealers: [] });
  return "cold" as const;
}

// Gate 1 buys an admission only. Neither RC profile authorizes cold provider
// work, including continuation of a previously charged ticket.
export function coldProviderTicket(s: State, owner: Identity, now: number) {
  const ticket = s.cold?.find(t => t.session === owner.session && t.namespace === s.namespace && !t.done);
  check(gateLimits().total === undefined && s.limits.total > 0 && budgets().total > 0 &&
    ticket && ticket.until > now && owner.until > now,
    "Cold funding unavailable.");
  return ticket;
}

// Bound each cold start to three distinct Friendbot recipients and at most
// two dealer faucet recipients. A lost response cannot buy another account.
export function claimAccount(s: State, owner: Identity, now: number, address: string) {
  sweep(s, now);
  const ticket = coldProviderTicket(s, owner, now);
  check(ticket.accounts.length < 3 &&
    !ticket.accounts.includes(address), "Cold account grant unavailable.");
  ticket.accounts.push(address);
}

// /api/setup remains available to the regular wallet. Its wire contract and
// signing steps are unchanged. Direct requests cannot be a free funding path.
export function directGrant(s: State, now: number, address: string, action: "fund" | "faucet", client: string) {
  sweep(s, now);
  if (gateLimits().direct === 0) return false;
  const rows = s.direct ??= [];
  let row = rows.find(r => r.address === address);
  if (!row) {
    if (limited(s, client) || !gateAllows(s, "direct") || !charge(s, now)) return false;
    recordNamespaceStart(s, "direct");
    s.rates.push({ client, at: now });
    row = { address, namespace: s.namespace };
    rows.push(row);
  }
  if (row.namespace !== s.namespace || row[action]) return false;
  row[action] = true;
  return true;
}

// Charge before any provider I/O. Failed attempts still consume capacity, but
// only validated responses count towards the two dealers required by "funded".
export function claimIssuer(s: State, owner: Identity, now: number, claim: string, address: string) {
  sweep(s, now);
  const ticket = coldProviderTicket(s, owner, now);
  const recipients = ticket.recipients ?? ticket.dealers;
  check(claim && ticket.grants < 6 && ticket.accounts.includes(address) &&
    (recipients.includes(address) || recipients.length < 2), "Cold funding unavailable.");
  if (s.grant || s.lease || s.issuer) return false;
  ticket.recipients = recipients.includes(address) ? recipients : [...recipients, address];
  ticket.grants++;
  s.grant = { session: owner.session, until: Math.min(now + 90_000, ticket.until, owner.until), claim, address };
  return s.grant.until;
}

export function checkIssuerClaim(s: State, owner: Identity, now: number, claim: string, address: string) {
  const ticket = coldProviderTicket(s, owner, now);
  const grant = s.grant;
  check(grant && grant.session === owner.session && grant.until > now && grant.claim === claim &&
    grant.address === address && ticket.recipients?.includes(address) && ticket.accounts.includes(address) &&
    !s.lease && !s.issuer, "Issuer claim expired.");
  return ticket;
}

export function grantIssuer(s: State, owner: Identity, now: number, claim: string, address: string, intent: FundingIntent) {
  const ticket = checkIssuerClaim(s, owner, now, claim, address);
  if (!ticket.dealers.includes(address)) ticket.dealers.push(address);
  s.grant = { session: owner.session, until: Math.min(now + 20_000, ticket.until, owner.until), intent };
}

export function commitIssuer(s: State, owner: Identity, now: number, hash: string) {
  coldProviderTicket(s, owner, now);
  const grant = s.grant;
  check(grant && grant.session === owner.session && grant.until > now && grant.intent && grant.intent.hash === hash &&
    !s.lease && !s.issuer, "Issuer permission expired.");
  s.issuer = grant.intent;
  delete s.grant;
}

export function checkFence(s: State, lease: Lease, now: number) {
  const slot = s.slots.find(p => p.id === lease.slot);
  check(slot?.phase === "preparing" && slot.namespace === s.namespace && s.lease?.slot === lease.slot &&
    s.fence === lease.fence && slot.fence === lease.fence && s.lease.fence === lease.fence &&
    slot.expires === lease.until && s.lease.until === lease.until && now < lease.until, "Funding lease lost.");
  return slot;
}

export function recordPrepTx(
  s: State,
  lease: Lease,
  now: number,
  entry: {
    stage: PrepTx["stage"];
    hash: string;
    shared?: boolean;
    borrower?: string;
    dealers?: string[];
    recipient?: string;
    outcomes?: Record<string, PrepTx["outcome"]>;
  },
) {
  const slot = checkFence(s, lease, now);
  check(/^[a-f0-9]{64}$/.test(entry.hash), "Invalid preparatory hash.");
  const prep = (slot.prep ??= {
    slot: slot.id, fence: lease.fence, day: s.day || Math.floor(now / dayMs), namespace: slot.namespace,
    startedAt: now, updatedAt: now, expires: slot.expires, stage: entry.stage, txs: [],
  });
  prep.updatedAt = now;
  prep.stage = entry.stage;
  if (entry.borrower) prep.borrower = account(entry.borrower);
  if (entry.dealers?.length) prep.dealers = entry.dealers.map(account);
  if (entry.recipient) prep.recipient = account(entry.recipient);
  if (entry.outcomes) {
    for (const tx of prep.txs) {
      const outcome = entry.outcomes[tx.hash];
      if (outcome) tx.outcome = outcome;
    }
  }
  if (!prep.txs.some(tx => tx.hash === entry.hash)) {
    check(prep.txs.length < 10, "Preparatory transaction limit reached.");
    prep.txs.push({ stage: entry.stage, hash: entry.hash, ...(entry.shared ? { shared: true } : {}) });
  }
  return prep;
}

export function notePrepTxOutcome(s: State, lease: Lease, now: number, hash: string, outcome: NonNullable<PrepTx["outcome"]>) {
  const slot = checkFence(s, lease, now);
  const tx = slot.prep?.txs.find(item => item.hash === hash);
  if (tx) {
    tx.outcome = outcome;
    slot.prep!.updatedAt = now;
  }
}

export function finishFunding(
  s: State,
  lease: Lease,
  now: number,
  position?: Position,
  failure?: {
    stage: PrepStage;
    error: PrepErrorCode;
    borrower?: string;
    dealers?: string[];
    recipient?: string;
    outcomes?: Record<string, PrepTx["outcome"]>;
  },
) {
  const slot = checkFence(s, lease, now);
  if (position) {
    const { borrower, dealers, recipient, sandboxLoan } = position.run;
    const accounts = new Set([borrower, ...dealers, recipient]);
    check(!s.issuer && dealers.length === 2 && accounts.size === 4 &&
      !s.slots.some(other => other.position && (other.position.run.sandboxLoan === sandboxLoan ||
        [other.position.run.borrower, ...other.position.run.dealers, other.position.run.recipient]
          .some(address => accounts.has(address)))), "Pool accounts must be independent.");
    slot.phase = "ready";
    slot.hadReady = true;
    slot.expires = now + READY_MS;
    slot.position = position;
    delete slot.prep;
  } else {
    if (slot.prep || failure) {
      const base: PrepDiagnostic = slot.prep ? { ...slot.prep, txs: slot.prep.txs.map(t => ({ ...t })) } : {
        slot: slot.id, fence: lease.fence, day: s.day || Math.floor(now / dayMs), namespace: slot.namespace,
        startedAt: now, updatedAt: now, expires: slot.expires, stage: failure?.stage ?? "init", txs: [],
      };
      if (failure?.borrower) base.borrower = account(failure.borrower);
      if (failure?.dealers?.length) base.dealers = failure.dealers.map(account);
      if (failure?.recipient) base.recipient = account(failure.recipient);
      if (failure?.outcomes) {
        for (const tx of base.txs) {
          const outcome = failure.outcomes[tx.hash];
          if (outcome) tx.outcome = outcome;
        }
      }
      base.updatedAt = now;
      base.stage = failure?.stage ?? base.stage;
      base.outcome = "failed";
      base.error = failure?.error ?? "prep_failed";
      archivePrep(s, base);
    }
    retire(slot);
  }
  delete s.lease;
}

export function assigned(s: State, owner: Identity, now: number) {
  check(owner.until > now, "Session expired.");
  const slot = s.slots.find(slot => slot.owner?.idempotency === owner.idempotency);
  if (slot) check(slot.namespace === s.namespace && slot.owner?.session === owner.session && slot.owner.tokenHash === owner.tokenHash &&
    slot.owner.until === owner.until, "Invalid reservation token.");
  return slot;
}

export function owned(s: State, owner: Identity, now: number) {
  const slot = assigned(s, owner, now);
  check(slot && (slot.attempt || slot.expires > now), "Reservation unavailable.");
  return slot;
}

export function reserve(s: State, owner: Identity, client: string, now: number, claim: string) {
  sweep(s, now);
  const existing = assigned(s, owner, now);
  if (existing) {
    // A crashed quote builder may be replaced for this same borrower only.
    // Publishing offers requires the exact claim ID in a subsequent CAS.
    if (existing.phase === "reserved" && existing.claim && existing.claim.until <= now)
      existing.claim = { id: claim, until: now + OFFER_CLAIM_MS };
    return existing;
  }
  if (s.cold?.some(t => t.session === owner.session)) return "empty" as const;
  const slot = s.slots.find(p => ready(s, p));
  if (!slot) return "empty" as const;
  if (limited(s, client)) return "limited" as const;
  // This state object is the idempotency index. Owner, slot and consumption
  // are committed by one CAS, before any quote is prepared.
  s.rates.push({ client, at: now, session: owner.session });
  slot.owner = owner;
  slot.expires = Math.min(owner.until, now + 22 * minute);
  slot.phase = "reserved";
  slot.rounds = 1;
  slot.claim = { id: claim, until: now + OFFER_CLAIM_MS };
  return slot;
}

// Only an explicit request can start another round on the same borrower.
// Check the previous pair so a stale tab cannot replace a newer review.
export function refresh(s: State, owner: Identity, now: number, ids: string[], claim: string) {
  const slot = owned(s, owner, now);
  check(slot.rounds && slot.rounds < 4, "Sandbox re-quote limit reached.");
  select(s, owner, now, ids);
  slot.phase = "reserved";
  slot.rounds++;
  slot.expires = Math.min(owner.until, now + 22 * minute);
  slot.claim = { id: claim, until: now + OFFER_CLAIM_MS };
  delete slot.offerIds;
  return slot;
}

export function publishOffers(s: State, owner: Identity, now: number, claim: string, ids: string[]) {
  const slot = owned(s, owner, now);
  check(slot.phase === "reserved" && slot.claim?.id === claim && slot.claim.until > now &&
    ids.length === 2 && ids[0] !== ids[1], "Lost quote reservation.");
  slot.offerIds = ids;
  slot.phase = "offered";
  delete slot.claim;
  delete slot.selection;
}

export function select(s: State, owner: Identity, now: number, ids: string[], choice?: Selection) {
  const slot = owned(s, owner, now);
  check((slot.phase === "offered" || slot.phase === "selected") &&
    ids.length === 2 && ids.every((id, i) => id === slot.offerIds?.[i]) &&
    (!choice || ids.includes(choice.quoteId)), "Invalid selection.");
  slot.phase = choice ? "selected" : "offered";
  if (choice) {
    check((slot.selections ?? 0) < 24, "Selection limit reached.");
    slot.selections = (slot.selections ?? 0) + 1;
  }
  slot.selection = choice;
}

export function authorize(s: State, owner: Identity, now: number, quoteId: string, selectionId: string, approvedFee: string) {
  const slot = owned(s, owner, now);
  positive(approvedFee);
  if (slot.attempt) {
    check(slot.attempt.quoteId === quoteId && slot.attempt.selectionId === selectionId &&
      slot.attempt.approvedFee === approvedFee, "Different settlement.");
    return { slot, claimed: false };
  }
  check(slot.selection?.id === selectionId && slot.selection.quoteId === quoteId && slot.selection.limit === approvedFee &&
    slot.offerIds?.includes(quoteId), "Select this quote first.");
  if (slot.phase === "authorizing") return { slot, claimed: false };
  check(slot.phase === "selected", "Settlement unavailable.");
  slot.phase = "authorizing";
  slot.claim = { id: selectionId, until: Math.min(now + 100_000, slot.expires) };
  return { slot, claimed: true };
}

// No journal means no signed envelope could have left this service.
// Releasing a timed-out authorization always requires a fresh selection ID.
export function release(slot: Slot) {
  check(slot.phase === "authorizing" && !slot.attempt, "Settlement already journaled.");
  slot.phase = "offered";
  delete slot.selection;
  delete slot.claim;
}

export function journal(s: State, owner: Identity, now: number, attempt: NonNullable<Slot["attempt"]>) {
  const slot = owned(s, owner, now);
  check(slot.phase === "authorizing" && !slot.attempt && slot.selection?.id === attempt.selectionId &&
    slot.claim?.id === attempt.selectionId && slot.claim.until > now &&
    slot.selection.quoteId === attempt.quoteId && /^[a-f0-9]{64}$/.test(attempt.hash) &&
    slot.selection.limit === attempt.approvedFee && positive(attempt.fee) <= positive(attempt.approvedFee), "Settlement fenced.");
  slot.attempt = attempt;
  slot.phase = "broadcast";
  delete slot.position;
  delete slot.selection;
  delete slot.claim;
}
