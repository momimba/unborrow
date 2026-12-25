import { assertTestnet, setupState } from "./chain.ts";
import { validateFaucet } from "./faucet.ts";
import { delay, retryRead } from "./retry.ts";
import { account, CAP, check } from "./terms.ts";

export async function setup(action: unknown, address: unknown, fence?: () => Promise<void>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const who = account(address);
  const [state] = await Promise.all([setupState(who), assertTestnet()]);
  const timeout = AbortSignal.timeout(45000);
  const options = { cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout } as const;
  if (action === "fund") {
    if (state.funded) return { funded: true };
    // Friendbot can be throttled or lose a response after funding. Re-read
    // this exact account before another request, within one overall timeout.
    for (const wait of [0, 1000, 3000]) {
      if (wait) {
        await delay(wait);
        if ((await setupState(who)).funded) return { funded: true };
      }
      await fence?.();
      signal?.throwIfAborted();
      const r = await fetch("https://friendbot.stellar.org/?addr=" + who, options).catch(() => undefined);
      signal?.throwIfAborted();
      await r?.body?.cancel();
      if (r?.ok) return { funded: true };
      if (r && r.status !== 429 && r.status < 500) break;
    }
    check((await setupState(who)).funded, "Testnet Friendbot unavailable. Retry account preparation.");
    return { funded: true };
  }
  check(action === "faucet" && state.funded && state.usdc < CAP, "Faucet request not needed or invalid.");
  const r = await retryRead(async () => {
    await fence?.();
    signal?.throwIfAborted();
    const response = await fetch("https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId=" + who, options);
    if (response.ok) return response;
    await response.body?.cancel();
    throw Object.assign(new Error(`Blend Testnet faucet HTTP ${response.status}.`), { status: response.status });
  });
  const tx = validateFaucet((await r.text()).trim(), who);
  return { transaction: tx.toXdr() };
}
