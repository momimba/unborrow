// This worker has no environment credentials, RPC actions or Blob access.
// Start each writer at the same SQLite version to force real CAS contention.
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { localBackend } from "../lib/warm/sqlite.ts";
import { PoolStore } from "../lib/warm/store.ts";
import { authorize, claimFunding, coldTicket, directGrant, reserve } from "../lib/warm/state.ts";

const [{ name, key, job, now }] = await once(process, "message");
if (!/^test-[a-f0-9-]{36}$/.test(name)) process.exit(1);
const db = localBackend(name);
let first = true;
const store = new PoolStore({
  ...db,
  async read() {
    const row = await db.read();
    if (first) {
      first = false;
      const go = once(process, "message");
      process.send("ready");
      await go;
    }
    return row;
  },
}, Buffer.from(key, "hex"), name, job.pool);
const claim = randomUUID();
const result = await store.update(s => {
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
