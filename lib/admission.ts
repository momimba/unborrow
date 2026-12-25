import { createHmac, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { privateBlob, type Backend } from "./cas.ts";
import { AdmissionError } from "./http.ts";
import { recordPath } from "./storage-path.ts";
import { hosted } from "./store.ts";
import { check } from "./terms.ts";

// One bounded row per service, never a pathname derived from public input.
// Quote units count possible inserts, including both drafts of a Sandbox pair.
const policy = {
  quotes:   { burst: 6, client: 6, minute: 24, same: 1 },
  receipts: { burst: 8, client: 12, minute: 48, same: 2 },
};
type Service = keyof typeof policy;
type Entry = { at: number; client: string; key: string; units: number };
type Budget = { day: number; used: number; salt: string; recent: Entry[] };
const sum = (items: Entry[]) => items.reduce((total, item) => total + item.units, 0);
const digest = /^[A-Za-z0-9_-]{43}$/;

function charge(service: Service, raw: string | undefined, now: number, ip: string, key: string, units: number) {
  const limit = policy[service];
  const day = Math.floor(now / 86_400_000);
  const row: Budget = raw === undefined ? { day, used: 0, salt: randomUUID(), recent: [] } : JSON.parse(raw);
  check(Number.isSafeInteger(row.day) && row.day <= day && Number.isSafeInteger(row.used) && row.used >= 0 &&
    typeof row.salt === "string" && row.salt.length === 36 && Array.isArray(row.recent) &&
    row.recent.length <= limit.minute && row.recent.every(e => Number.isSafeInteger(e.at) &&
      digest.test(e.client) && digest.test(e.key) && (e.units === 1 || e.units === 2)), "Invalid admission record.");
  if (row.day < day) { row.day = day; row.used = 0; }
  row.recent = row.recent.filter(e => e.at > now - 60_000);
  if (!row.recent.length) row.salt = randomUUID();
  const tag = (value: string) => createHmac("sha256", row.salt).update(value).digest("base64url");
  const entry = { at: now, client: tag("client/" + ip), key: tag("input/" + key), units };
  const burst = row.recent.filter(e => e.at > now - 10_000);
  if (sum(row.recent) + units > limit.minute || sum(burst) + units > limit.burst ||
    sum(row.recent.filter(e => e.client === entry.client)) + units > limit.client ||
    burst.filter(e => e.key === entry.key).length >= limit.same ||
    (service === "quotes" && row.used + units > 120)) throw new AdmissionError(429);
  row.used += units;
  row.recent.push(entry);
  return JSON.stringify(row);
}

// Bound pressure on the limiter itself within a worker. This can only reject.
// Admission always requires a successful shared conditional write, even locally.
const attempts: Record<Service, number[]> = { quotes: [], receipts: [] };
export async function admit(service: Service, headers: Pick<Headers, "get">, key: string, units: 1 | 2 = 1) {
  const now = Date.now();
  const recent = attempts[service] = attempts[service].filter(at => at > now - 60_000);
  if (recent.length >= 2 * policy[service].minute) throw new AdmissionError(429);
  recent.push(now);
  const forwarded = process.env.VERCEL && headers.get("x-vercel-forwarded-for")?.trim();
  const ip = forwarded && isIP(forwarded) ? forwarded : "unknown";
  try {
    const backend: Backend = hosted()
      ? privateBlob(recordPath(service, "admission.v1"))
      : (await import("./warm/sqlite.ts")).localBackend(service + "-admission-v1");
    // Retry only definite conflicts. Never refund a failed draft, provider
    // error or uncertain write. No RPC, receipt read or insert inside the loop.
    for (let i = 0; i < 2; i++) {
      const row = await backend.read();
      const value = charge(service, row?.ciphertext, Date.now(), ip, key, units);
      if (await backend.swap(row?.version, value)) return;
    }
    throw new AdmissionError(429);
  } catch (error) {
    if (error instanceof AdmissionError) throw error;
    throw new AdmissionError(503);
  }
}
