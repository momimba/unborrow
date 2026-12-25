// Operator-only CLI. Read secrets from the environment, never command arguments.
import { enabled } from "../../lib/warm/session.ts";
import { poolStore } from "../../lib/warm/store.ts";
import { replenish, summary } from "../../lib/warm/replenish.ts";
import { TARGET } from "../../lib/warm/state.ts";

const option = process.argv[2] ?? String(TARGET);
if (!enabled() || process.argv.length > 3 || !["1", "2", "3", "status", "init", "init-exhausted"].includes(option)) {
  console.error("Set the private pool environment and use sandbox:warm [1|2|3|status|init|init-exhausted].");
  process.exitCode = 1;
} else {
  try {
    const store = await poolStore();
    const init = option === "init" || option === "init-exhausted";
    if (init) await store.initialize(option === "init-exhausted");
    const result = init || option === "status" ? summary((await store.read()).state) : await replenish(store, Number(option));
    console.log(JSON.stringify(result));
  } catch {
    console.error("Pool unavailable. Check storage, configuration and Stellar Testnet availability.");
    process.exitCode = 1;
  }
}
