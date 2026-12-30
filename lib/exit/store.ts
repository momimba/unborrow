import { hkdfSync } from "node:crypto";
import { openRecord, privateBlob, sealRecord, type Backend } from "../cas.ts";
import { delay } from "../retry.ts";
import { recordPath } from "../storage-path.ts";
import { hosted } from "../store.ts";
import { check, type Balances, type Quote, type Snapshot } from "../terms.ts";
import type { CheckReason } from "./errors.ts";
import { requestMarket } from "./market.ts";
import { digest, requestId } from "./message.ts";
import type { DealerRequest, Limits, OwnerRequest, Position, RequestStatus, Selection, Settlement } from "./types.ts";

export type Participant = {
  dealer: string; revision: number; nonces: string[];
  offer?: Quote; // Absence means an authenticated decline while the book is open.
};
export type Pending = { before: Snapshot; others: Record<string, Balances>; submittedAt: number; claim: string };
export type Book = {
  revision: number; participants: Participant[]; expiresThrough: number;
  selection?: Selection; envelope?: string; pending?: Pending; rejection?: CheckReason; settlement?: Settlement; failed?: boolean;
};
export function bookOf(r: ExitRecord): Book {
  return r.book ?? { revision: 0, participants: [], expiresThrough: 0 };
}

export type ExitRecord = {
  version: 1; id: string; createdAt: number; cancelledAt?: number;
  snapshot: Position; limits: Limits; retained: string;
  maxDebtRate: string; projectedRateBound: string;
  checked: Pick<Position, "ledger" | "asOf" | "dRate" | "debt">;
  ownerHash: string; challengeHash: string; book?: Book; acknowledgments?: string[];
};

export function statusOf(record: ExitRecord, now: number): RequestStatus {
  if (record.cancelledAt !== undefined) return "cancelled";
  if (record.book?.settlement) return "settled";
  if (record.book?.failed) return "failed";
  if (record.book?.rejection) return "rejected";
  if (record.book?.pending) return "pending";
  if (now >= record.limits.expiresAt) return "expired";
  return record.book?.selection ? "reviewing" : "open";
}

// Deliberate allowlist. No spread from the private record or its snapshot.
// The dealer endpoint and page are outside the owner cookie's path.
export function forDealer(r: ExitRecord, now: number): DealerRequest {
  const { network, guard, pool, name, proofVersion, collateralAsset, debtAsset, debtIssuer,
    borrower, ledger, asOf, debtShares, debt, dRate, collateralShares, collateral, bRate } = r.snapshot;
  const status = statusOf(r, now);
  return {
    version: r.version, id: r.id, status: ["open", "expired", "cancelled"].includes(status) ? status : "closed",
    createdAt: r.createdAt,
    network, guard, pool, name, proofVersion, collateralAsset, debtAsset, debtIssuer,
    borrower, ledger, asOf, debtShares, debt, dRate, collateralShares, collateral, bRate,
    repaymentCap: r.limits.repaymentCap, expiresAt: r.limits.expiresAt,
  };
}

export function forOwner(r: ExitRecord, now: number): OwnerRequest {
  return { ...forDealer(r, now), status: statusOf(r, now),
    maxPayout: r.limits.maxPayout, maxFee: r.limits.maxFee, retained: r.retained,
    responses: r.book?.participants.length, selection: r.book?.selection,
    rejection: r.book?.rejection, settlement: r.book?.settlement };
}

function verifyRecord(id: string, record: ExitRecord) {
  const p = record.snapshot, m = requestMarket(p);
  check(record.id === id && record.version === 1 && p.poolStatus === m.allowedStatus, "Unrecognized request.");
}

export class RequestStore {
  readonly sessionKey: Buffer;
  readonly loanKey: Buffer;
  #key: Buffer;
  #backend: (id: string) => Backend;
  constructor(key: Buffer, backend: (id: string) => Backend) {
    check(key.length === 32, "Invalid request key.");
    const derive = (use: string) => Buffer.from(hkdfSync("sha256", key, "unborrow-testnet-exit-v1", use, 32));
    this.sessionKey = derive("cookie");
    this.loanKey = derive("loan-cookie");
    this.#key = derive("records");
    this.#backend = backend;
  }

  async read(id: string) {
    check(requestId.test(id), "Invalid request ID.");
    const row = await this.#backend(id).read();
    if (!row) return;
    const record: ExitRecord = openRecord(row.ciphertext, this.#key, "exit-v1/" + id);
    verifyRecord(id, record);
    return { record, version: row.version };
  }

  // Only a hash and expiry survive dispatch. A second tab or process must not
  // broadcast a competing opening while the same sequence could still land.
  async loanAttempt(borrower: string, sequence: string) {
    const id = "loan-" + digest(borrower + "/" + sequence);
    const backend = this.#backend(id);
    const row = await backend.read();
    const previous: { hash: string; until: number } | undefined =
      row && openRecord(row.ciphertext, this.#key, id);
    return { previous, claim: (hash: string, until: number) =>
      backend.swap(row?.version, sealRecord({ hash, until }, this.#key, id)) };
  }

  // A single create-only write *is* the nonce consumption, owner binding and
  // idempotency result. Never repeat a possibly committed write on timeout.
  async create(record: ExitRecord) {
    const { id } = record;
    check(requestId.test(id), "Invalid request ID.");
    verifyRecord(id, record);
    return this.#backend(id).swap(undefined, sealRecord(record, this.#key, "exit-v1/" + id));
  }

  // Repeat only a definite version conflict. Re-run all predicates on the
  // current decrypted row. The transform must be synchronous and side-effect free.
  async update(id: string, transform: (record: ExitRecord) => ExitRecord | undefined) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await this.read(id);
      if (!row) return;
      const next = transform(row.record);
      if (!next) return;
      verifyRecord(id, next);
      if (await this.#backend(id).swap(row.version, sealRecord(next, this.#key, "exit-v1/" + id))) return next;
      if (attempt < 3) await delay(10 * 2 ** attempt);
    }
    throw new Error("Request contention limit reached.");
  }

  async cancel(id: string, authorize: (record: ExitRecord) => number) {
    return this.update(id, record => {
      const cancelledAt = authorize(record);
      if (!["open", "reviewing"].includes(statusOf(record, cancelledAt))) return;
      // Discard all executable material. Off-chain cancellation cannot revoke a signature.
      return { ...record, book: undefined, cancelledAt };
    });
  }
}

export async function requestStore(initialize = false) {
  if (process.env.VERCEL) {
    const key = process.env.EXIT_REQUEST_KEY;
    check(process.env.EXIT_REQUEST_BACKEND === "blob" && key && /^[0-9a-f]{64}$/.test(key) &&
      key !== process.env.SANDBOX_POOL_KEY && hosted(), "Private request storage requires a dedicated key.");
    return new RequestStore(Buffer.from(key, "hex"), id => privateBlob(recordPath("exit-requests", id + ".v1")));
  }
  check(!hosted() && !process.env.EXIT_REQUEST_BACKEND, "Local request storage only.");
  const { localKey, requestBackend } = await import("./sqlite.ts");
  const key = localKey(initialize);
  return key && new RequestStore(key, requestBackend);
}
