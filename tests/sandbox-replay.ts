import type { Page } from "@playwright/test";
import { sandboxFixture } from "../app/sandbox/preview.ts";
import { RPC_URL } from "../lib/terms.ts";
import tight from "../records/sandbox/tight.json" with { type: "json" };

export const { before, observations, after } = tight;
const sample = sandboxFixture("local");
export const { loan, hash, result, comparison } = sample;
export const draft = { terms: result.terms, sandbox: { before } };
const { id, state, unsignedEntry, signedEntry, signedAt } = sample.ready;
export const signed = { ...draft, id, state, unsignedEntry, signedEntry, signedAt };
const quote = { ...signed, pendingHash: hash, before: observations.before, simulationLedger: observations.simulationLedger };
export const checking = { step: "checking", loan, hash, quote, maxFee: sample.maxFee };
export const closed = { ...checking, step: "verify", result };
export const balances = { ...closed, step: "receipt", proof: sample.proof, linked: true };
export const verified = { ...balances, step: "done" };
export const reviewing = { step: "review", loan, quote, comparison };

// No real run can start. Only static app requests and receipt page navigation
// pass through. Individual tests may intercept specific reads with local fixtures.
export async function replay(page: Page, url = "/sandbox") {
  await page.context().route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    return url.hostname === "127.0.0.1" && request.method() === "GET" && !url.pathname.startsWith("/api/") ?
      route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    const commands: string[] = [];
    const approvals: string[] = [];
    let writes = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { writes++; return set.call(this, k, v); };
    Object.defineProperty(window, "storageWrites", { get: () => writes });
    const Native = window.Worker;
    class Replay {
      onmessage?: (message: MessageEvent) => void;
      postMessage(command: "run" | "refresh" | { select: string } | { confirm: string; approvedFee: string } | { recheck: { hash: string } }) {
        if (typeof command === "object" && "confirm" in command) approvals.push(command.approvedFee);
        const action = typeof command === "string" ? command : "select" in command ? "select " + command.select :
          "confirm" in command ? "confirm " + command.confirm : command.recheck.hash;
        commands.push(action);
        Reflect.get(window, "observeCommand")?.(action);
        Reflect.set(window, "progress", (data: object) => this.onmessage?.(new MessageEvent("message", { data })));
      }
      terminate() { Reflect.deleteProperty(window, "progress"); }
    }
    Reflect.set(window, "commands", commands);
    Reflect.set(window, "approvals", approvals);
    Reflect.set(window, "restoreWorker", () => { window.Worker = Native; });
    Reflect.set(window, "Worker", Replay);
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (url: string) => { Reflect.set(window, "copiedLink", url); },
    } });
  });
  await page.goto(url);
  if (url === "/") await page.locator("#overview").getByRole("link", { name: "Try Sandbox" }).click();
  await page.getByRole("button", { name: "Get quotes", disabled: false }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return (data: object) => page.evaluate(frame => Reflect.get(window, "progress")(frame), data);
}

// Restore the actual worker only for read-only retries. Serve transaction
// responses locally and fail all other RPC methods without forwarding them.
export async function replayRpc(page: Page, lookup: (hash: string) => unknown) {
  const reads: { method: string; hash?: string }[] = [];
  await page.context().route(RPC_URL + "/**", async route => {
    const { method, params, id } = route.request().postDataJSON();
    reads.push({ method, hash: params.hash });
    const reply = method === "getTransaction" ? { result: await lookup(params.hash) } :
      { error: { code: -32000, message: "Balance evidence unavailable" } };
    await route.fulfill({ json: { jsonrpc: "2.0", id, ...reply }, headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.evaluate(() => Reflect.get(window, "restoreWorker")());
  return reads;
}
