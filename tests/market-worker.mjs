// Spawned only by the Node tests. Each process opens its own SQLite handles
// and rebuilds the coordinator with public fixture accounts, never a signer.
import { once } from "node:events";
import { marketFixture } from "./market-fixture.ts";

const [input] = await once(process, "message");
const { dir, scenario, body, cookie, id, dealer, advance, drop, miss } = input;
const f = marketFixture(dir, scenario);
if (advance) f.advance(advance);
f.state.loseReply = drop;
f.state.miss = miss;
f.state.beforeSwap = async () => {
  f.state.beforeSwap = undefined;
  const release = once(process, "message");
  process.send("ready");
  await release;
};
const response = dealer ? await f.api.dealer(f.req(body, "", "/api/dealer/" + id), id) :
  await f.api.owner(f.req(body, cookie));
const { attempts, writes, sends, saves } = f.state;
// Only numeric results cross back. Discard the real response to exercise
// recovery through a brand new handler using the durable request row.
process.send({ status: response.status, attempts, writes, sends, saves }, () => process.disconnect());
