import { expect, test } from "@playwright/test";
import { capture } from "./check-layout";
import { deploymentEntries } from "./deployment-fixture";
import { NETWORK, RPC_URL } from "../lib/terms.ts";
import sample from "../evidence/stage3-freighter-settlement.json" with { type: "json" };

test("isolated cold worker stops when mocked funding is unavailable", async ({ page, context, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const start = page.getByRole("button", { name: "Get quotes" });
  // Every worker write and RPC call is intercepted locally.
  const entries = deploymentEntries();
  await context.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === RPC_URL) {
      const { id, method, params } = req.postDataJSON();
      const result = method === "getNetwork" ? { passphrase: NETWORK } :
        method === "getLedgerEntries" ? { latestLedger: sample.quote.simulationLedger,
          entries: entries.filter(e => params.keys.includes(e.key)) } : null;
      if (!result) return route.abort();
      return route.fulfill({ json: { jsonrpc: "2.0", id, result }, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    return url.origin === baseURL && req.method() === "GET" ? route.continue() : route.abort();
  });
  const addresses: string[] = [];
  let release!: () => void;
  const allAccounts = new Promise<void>(resolve => { release = resolve; });
  await context.route("**/api/sandbox", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { resume: false } });
    const { action, address } = route.request().postDataJSON();
    if (action === "session") return route.fulfill({ json: { kind: "session" } });
    if (action === "reserve") return route.fulfill({ json: { kind: "cold" } });
    expect(action).toBe("fund");
    if (action === "fund") addresses.push(address);
    if (addresses.length === 3) release();
    await allAccounts;
    await route.fulfill({ status: 503, json: { error: "Faucet unavailable" } });
  });
  await page.goto("/sandbox");
  await start.click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Account setup stopped", { timeout: 45000 });
  expect(addresses).toHaveLength(3);
  expect(new Set(addresses).size).toBe(3);
  await expect.poll(() => page.workers().length).toBe(0);
  await expect(page.getByRole("button", { name: "Start a fresh run" })).toBeEnabled();
  await capture(page, "sandbox-interruption");
});
