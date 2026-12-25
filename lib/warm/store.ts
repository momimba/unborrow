import { openRecord, privateBlob, sealRecord, type Backend } from "../cas.ts";
import { delay } from "../retry.ts";
import { hosted } from "../store.ts";
import { fundingPath, namespace } from "../storage-path.ts";
import { check } from "../terms.ts";
import { emptyState, sweep, type State } from "./state.ts";

export type { Backend, Row } from "../cas.ts";
const header = "unborrow-testnet-pool-v2:";

export function poolKey() {
  const key = process.env.SANDBOX_POOL_KEY;
  check(key && /^[a-f0-9]{64}$/.test(key), "Pool encryption key unavailable.");
  return Buffer.from(key, "hex");
}

const seal = (state: State, key: Buffer, name: string) => sealRecord(state, key, header + name);

function open(value: string, key: Buffer, name: string): State {
  const state = openRecord(value, key, header + name);
  check(state.schema === 2 && Array.isArray(state.slots) && Number.isSafeInteger(state.total) &&
    state.total >= state.funded && state.funded >= 0 && state.limits, "Unknown pool format.");
  return state;
}

export function blobBackend(): Backend {
  return privateBlob(fundingPath);
}

export class PoolStore {
  #backend: Backend;
  #key: Buffer;
  #name: string;
  #pool?: string;
  constructor(backend: Backend, key: Buffer, name: string, pool?: string) {
    this.#backend = backend;
    this.#key = key;
    this.#name = name;
    this.#pool = pool;
  }

  // Operator-only first creation. A missing row on an ordinary read must not
  // be mistaken for an unused daily quota. A second init can never overwrite.
  async initialize(exhausted: boolean) {
    const state = emptyState();
    sweep(state, Date.now());
    if (exhausted) state.total = state.limits.total;
    check(await this.#backend.swap(undefined, seal(state, this.#key, this.#name)), "Pool already initialized.");
  }

  async read() {
    const row = await this.#backend.read();
    check(row || !this.#pool, "Funding coordinator unavailable.");
    const state = row ? open(row.ciphertext, this.#key, this.#name) : emptyState();
    // The slot partition, daily counters, funding journal and lease share the
    // same CAS. Never persist one writer's active partition as configuration.
    Object.defineProperty(state, "namespace", { value: this.#pool, enumerable: false });
    return { version: row?.version, state };
  }

  // Pure, synchronous mutations only. Never fund, sign or broadcast in a retry.
  async update<T>(change: (state: State) => T): Promise<T> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const { version, state } = await this.read();
      const prior = JSON.stringify(state);
      const result = change(state);
      if (JSON.stringify(state) === prior) return result;
      const next = seal(state, this.#key, this.#name);
      if (await this.#backend.swap(version, next)) return result;
      await delay(Math.min(12 * 2 ** attempt, 180) + Math.floor(Math.random() * 20));
    }
    throw new Error("Pool contention limit reached.");
  }
}

export async function poolStore() {
  const pool = namespace(), key = poolKey();
  const backend = process.env.SANDBOX_POOL_BACKEND;
  if (backend === "blob") {
    check(hosted(), "Private Blob credentials required.");
    return new PoolStore(blobBackend(), key, fundingPath, pool);
  }
  check(backend === "sqlite" && !hosted() && !process.env.VERCEL, "Local pool only.");
  const { localBackend } = await import("./sqlite.ts");
  return new PoolStore(localBackend("funding-v2"), key, fundingPath, pool);
}
