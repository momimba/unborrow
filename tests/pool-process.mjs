// This worker has no environment credentials, RPC actions or Blob access.
// Start each writer at the same SQLite version to force real CAS contention.
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { localBackend } from "../lib/warm/sqlite.ts";
import { PoolStore } from "../lib/warm/store.ts";
import { authorize, claimFunding, claimIssuer, coldTicket, directGrant, reserve } from "../lib/warm/state.ts";
import { admit } from "../lib/admission.ts";

const [{ name, key, job, now }] = await once(process, "message");
if (!/^test-[a-f0-9-]{36}$/.test(name)) process.exit(1);
const db = localBackend(name);
async function barrier() {
  const go = once(process, "message");
  process.send("ready");
  await go;
}
async function admission() {
  await barrier();
  return admit(job.admission, new Headers(), "same-input").then(() => 200, error => error.status);
}
let first = true;
const store = new PoolStore({
  ...db,
  async read() {
    const row = await db.read();
    if (first) {
      first = false;
      await barrier();
    }
    return row;
  },
}, Buffer.from(key, "hex"), name, job.pool);
const claim = randomUUID();
const result = job.admission ? await admission() : await store.update(s => {
  if (job.issuer) return !!claimIssuer(s, job.owner, now, claim, job.issuer);
  if (job.fund) return !!claimFunding(s, now, claim);
  if (job.cold) return coldTicket(s, job.owner, job.owner.session, now) === "cold";
  if (job.direct) return directGrant(s, now, job.direct, "fund", job.direct);
  if (job.select) return authorize(s, job.owner, now, job.quote, job.select, "1000").claimed;
  const slot = reserve(s, job.owner, job.owner.session, now, claim);
  return typeof slot === "string" ? slot : { id: slot.id, builder: slot.claim?.id === claim };
});
// Model a committed reservation whose caller never received the response.
if (!job.drop) process.send(result);
process.disconnect();
