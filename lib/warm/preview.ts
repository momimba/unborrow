import { createHash } from "node:crypto";
import { fundingPath, namespace } from "../storage-path.ts";
import { check } from "../terms.ts";
import { budgets, gateLimits } from "./state.ts";

type PreviewConfig = {
  id: string; origin: string; namespace: string; store: string;
  gateLimits: ReturnType<typeof gateLimits>; poolAfter: string; rfqSubmission: string;
};

// Fixed order, no credential values or hashes of credentials. Both Blob
// backends and the daily limits are mandatory for every RC deployment.
export function configDigest(config: PreviewConfig) {
  const { id, origin, namespace, store, poolAfter, rfqSubmission } = config;
  const { warm, cold, direct, total } = config.gateLimits;
  return createHash("sha256").update(JSON.stringify([
    "unborrow-rc-v1", id, origin, "preview", store, namespace, fundingPath, "blob", "blob",
    12, 8, warm, cold, direct, total, poolAfter, rfqSubmission,
  ])).digest("hex");
}

export function deployedConfigDigest() {
  const env = process.env;
  const id = env.VERCEL_DEPLOYMENT_ID, store = env.SANDBOX_PREVIEW_STORE_ID;
  const poolAfter = env.SANDBOX_POOL_AFTER, rfqSubmission = env.EXIT_TESTNET_SUBMISSION;
  const limits = budgets(), gate = gateLimits();
  check(env.VERCEL === "1" && env.VERCEL_ENV === "preview" && id && env.VERCEL_URL && store &&
    env.SANDBOX_POOL_BACKEND === "blob" && env.EXIT_REQUEST_BACKEND === "blob" &&
    env.SANDBOX_GLOBAL_DAILY_LIMIT === "12" && env.SANDBOX_WARM_DAILY_LIMIT === "8" &&
    limits.total === 12 && limits.warm === 8 && env.EXIT_REQUEST_KEY &&
    /^[a-f0-9]{64}$/.test(env.EXIT_REQUEST_KEY) && env.EXIT_REQUEST_KEY !== env.SANDBOX_POOL_KEY &&
    env.EXIT_REQUEST_KEY !== env.SANDBOX_WARM_SECRET &&
    poolAfter && (rfqSubmission === "disabled" || rfqSubmission === "enabled") &&
    (gate.total === 4 ? poolAfter === "1" && rfqSubmission === "disabled" : poolAfter === "0"),
    "Invalid Preview configuration.");
  return configDigest({ id, origin: "https://" + env.VERCEL_URL, store, namespace: namespace(),
    gateLimits: gate, poolAfter, rfqSubmission });
}
