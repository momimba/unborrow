import { rpc, type xdr } from "@stellar/stellar-sdk";

export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function transient(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const e = error as {
    response?: { status?: number }; status?: number; name?: string; message?: string;
    code?: string; cause?: { code?: string };
  };
  const status = e.response?.status ?? e.status;
  if (status !== undefined) return status === 429 || (status >= 500 && status < 600);
  if (e.name === "AbortError") return false;
  return e.name === "TimeoutError" ||
    /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|UND_ERR_(CONNECT_TIMEOUT|SOCKET|HEADERS_TIMEOUT))$/.test(
      e.cause?.code ?? e.code ?? "") ||
    /^(fetch failed|failed to fetch|load failed|networkerror when attempting to fetch resource\.?|timeout of \d+ms exceeded)$/i
      .test(e.message ?? "");
}

// At most three attempts. A successful RPC response carrying a simulation
// rejection is a protocol result, never a transport retry.
export async function retryRead<T>(read: () => Promise<T>, wait = delay): Promise<T> {
  const backoff = [250, 750];
  for (let n = 0; ; n++) {
    try { return await read(); }
    catch (error) {
      if (n >= backoff.length || !transient(error)) throw error;
      await wait(backoff[n]);
    }
  }
}

// Explicit allowlist. The SDK routes both single-key and batch reads (including
// getAccount) through _getLedgerEntries. Submissions never pass through here.
export class TestnetRpc extends rpc.Server {
  override _getLedgerEntries(...keys: xdr.LedgerKey[]) {
    return retryRead(() => super._getLedgerEntries(...keys));
  }
  override getNetwork() { return retryRead(() => super.getNetwork()); }
  override getLatestLedger() { return retryRead(() => super.getLatestLedger()); }
  override getTransaction(hash: string) { return retryRead(() => super.getTransaction(hash)); }
  override simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>) {
    return retryRead(() => super.simulateTransaction(...args));
  }
}
