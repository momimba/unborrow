import { randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { exitHandlers } from "../lib/exit/http.ts";
import { v2 } from "../lib/exit/market.ts";
import { evaluatePosition, type PositionInputs } from "../lib/exit/position.ts";
import { RequestStore } from "../lib/exit/store.ts";
import { requestBackend } from "../lib/exit/sqlite.ts";
import type { Inspection } from "../lib/exit/types.ts";
import { RATE, UNIT } from "../lib/terms.ts";

export function inputs(borrower: string, time: number): PositionInputs {
  const reserve = (index: number) => ({
    asset: v2.reserves[index], scalar: UNIT,
    config: { index, decimals: 7, enabled: true, c_factor: 9_000_000, l_factor: 9_500_000,
      util: 7_000_000, r_base: 5000, r_one: 300000, r_two: 1000000, r_three: 10000000 },
    data: { b_rate: RATE * 3n / 2n, d_rate: RATE * 11n / 10n, b_supply: 10000n * UNIT,
      d_supply: 7000n * UNIT, last_time: BigInt(time), ir_mod: 25000000n },
  });
  return {
    market: v2, borrower, positionHash: "a".repeat(64), ledger: 7_000_000, asOf: time,
    liveUntil: 7_200_000, status: 0, baseFee: 100, collateralShares: 280n * UNIT, debtShares: 120n * UNIT,
    collateral: reserve(0), debt: reserve(3), xlmPrice: 4_200_000n, usdcPrice: UNIT,
    priceTime: time, minCollateral: 0n, poolXlm: 7300n * UNIT, walletUsdc: 0n, walletXlm: 300n * UNIT,
    signerAllowed: true, inLiquidation: false, hasUsdcBalance: false,
  };
}

// The signer and ledger adapter exist only in this test process. Exercise
// the application handlers, real SEP-53 verification and encrypted SQLite CAS.
export function exitFixture(directory: string, time = Math.floor(Date.now() / 1000)) {
  const key = randomBytes(32);
  const signer = Keypair.random();
  const borrower = signer.publicKey();
  const state = {
    time, reads: 0, attempts: 0, writes: 0, loseReply: false, conflicts: 0, inspections: 0,
    view: evaluatePosition(inputs(borrower, time)),
  };
  const makeStore = () => new RequestStore(key, id => {
    const backend = requestBackend(id, directory);
    return {
      async read() { state.reads++; return backend.read(); },
      async swap(expected, ciphertext) {
        state.attempts++;
        if (state.conflicts > 0) { state.conflicts--; return false; }
        const ok = await backend.swap(expected, ciphertext);
        if (ok) state.writes++;
        if (ok && state.loseReply) { state.loseReply = false; throw new Error("Dropped reply"); }
        return ok;
      },
    };
  });
  const api = exitHandlers({
    now: () => state.time, store: async () => makeStore(),
    inspect: async (who, compare = true, market = v2): Promise<Inspection> => {
      // This fixture owns a single V2 position, even when both pools are queried.
      if (market !== v2) return { state: "no-debt", borrower: String(who) };
      state.inspections++;
      const view = structuredClone(state.view);
      view.borrower = String(who);
      if (view.position) {
        view.position.borrower = String(who);
        if (compare && view.position.walletUsdc === "0") view.withdrawal = { amount: "3142857143", result: "blocked" };
      }
      return view;
    },
  });
  return { signer, borrower, state, api, makeStore };
}
