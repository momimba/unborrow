import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { poolKey } from "./store.ts";
import { namespace } from "../storage-path.ts";
import { SESSION_MS, type Identity } from "./state.ts";

const cookie = "cq_sandbox";
const digest = (s: string) => createHash("sha256").update(s).digest();
const mac = (s: string) => createHmac("sha256", poolKey())
  .update("sandbox-v1/" + namespace() + "/" + s).digest("base64url");
const matches = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function enabled() {
  return /^(blob|sqlite)$/.test(process.env.SANDBOX_POOL_BACKEND ?? "") &&
    /^[a-z0-9][a-z0-9-]{2,62}$/.test(process.env.SANDBOX_POOL_NAMESPACE ?? "") &&
    /^[a-f0-9]{64}$/.test(process.env.SANDBOX_POOL_KEY ?? "") &&
    /^[a-zA-Z0-9_-]{43,128}$/.test(process.env.SANDBOX_WARM_SECRET ?? "") &&
    process.env.SANDBOX_POOL_KEY !== process.env.SANDBOX_WARM_SECRET;
}

export function canWarm(request: Request) {
  return enabled() && matches(request.headers.get("authorization") ?? "", "Bearer " + process.env.SANDBOX_WARM_SECRET);
}

export function clientTag(request: Request) {
  const ip = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() : undefined;
  return createHmac("sha256", poolKey()).update("sandbox-rate-v2/" + (ip && isIP(ip) ? ip : "loopback")).digest("base64url");
}

// Bootstrap the cookie in a separate response BEFORE consuming a slot. A
// dropped reservation response can then be retried with exactly this identity.
export function newCookie(now = Date.now()) {
  const body = [randomUUID(), randomUUID(), randomBytes(32).toString("base64url"), now + SESSION_MS].join(".");
  const value = body + "." + mac("session/" + body);
  return cookie + "=" + value + "; Path=/api/sandbox; HttpOnly; SameSite=Lax; Max-Age=" +
    SESSION_MS / 1000 + (process.env.VERCEL || process.env.SANDBOX_HTTPS === "1" ? "; Secure" : "");
}

export function identity(request: Request, now = Date.now()): Identity | undefined {
  const pairs = request.headers.get("cookie")?.split(";").map(v => v.trim()).filter(v => v.startsWith(cookie + "="));
  if (pairs?.length !== 1) return;
  const value = pairs[0].slice(cookie.length + 1);
  const fields = value.split(".");
  if (fields.length !== 5 || value.length > 220) return;
  const [session, idempotency, token, expiry, signature] = fields;
  const until = Number(expiry);
  if (!Number.isSafeInteger(until) || until <= now || token.length !== 43 ||
      !matches(signature, mac("session/" + fields.slice(0, 4).join(".")))) return;
  return { session, idempotency, until, tokenHash: digest(token).toString("hex") };
}
