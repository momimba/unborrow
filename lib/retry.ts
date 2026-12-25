import { Networks, rpc, type xdr } from "@stellar/stellar-sdk";

export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type RpcRead = "getLedgerEntries" | "getNetwork" | "getLatestLedger" | "getTransaction" | "simulateTransaction";

// The SDK parses entries after _getLedgerEntries resolves. Identify errors
// already reported by the raw read without retaining them or logging their text.
const ledgerReadErrors = new WeakSet<Error>();

function failedCheck(method: "getNetwork" | "getLedgerEntries",
  code: "INVALID_NETWORK_RESPONSE" | "NETWORK_MISMATCH" | "LEDGER_DECODE_FAILED", start: number) {
  if (typeof window === "undefined" && process.env.VERCEL_ENV === "production") {
    console.warn(JSON.stringify({ event: "rpc.check", method, code, durationMs: Math.max(0, Date.now() - start) }));
  }
}

// Only fixed labels, HTTP statuses and standard JSON-RPC codes may reach logs.
function classify(error: unknown, sdk: boolean) {
  const unknown = { code: "UNKNOWN", retries: 0 };
  if (!error || typeof error !== "object") return unknown;
  const e = error as {
    response?: { status?: number }; status?: number; name?: string; message?: string;
    code?: string | number; cause?: { code?: string };
  };
  if (e.name === "AbortError" || e.name === "CanceledError" || e.code === "ERR_CANCELED" || e.code === "ABORT_ERR")
    return { code: "CANCELED", retries: 0 };
  const status = e.response?.status ?? e.status;
  if (status !== undefined) {
    if (!Number.isInteger(status) || status < 100 || status > 599) return unknown;
    return { code: `HTTP_${status}`, retries: status === 429 || status >= 500 ? 2 : 0 };
  }
  // DOMException also carries a numeric code. Its name identifies the timeout.
  const rpcCode = error instanceof DOMException ? undefined : e.code;
  if (typeof rpcCode === "number") {
    return Number.isInteger(rpcCode) && rpcCode >= -32768 && rpcCode <= -32000 ? { code: rpcCode, retries: 0 } : unknown;
  }
  const code = e.cause?.code ?? rpcCode;
  // The SDK wraps fetch timeouts as ECONNABORTED, with a space before "ms".
  if (sdk && code === "ECONNABORTED") return { code: "ECONNABORTED", retries: 1 };
  const timeout = sdk ? /^timeout of \d+ ?ms exceeded$/i : /^timeout of \d+ms exceeded$/i;
  if (e.name === "TimeoutError" || timeout.test(e.message ?? "") ||
    code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT")
    return { code: "TIMEOUT", retries: sdk ? 1 : 2 };
  if (/^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|UND_ERR_SOCKET)$/.test(code ?? "") ||
    /^(fetch failed|failed to fetch|load failed|networkerror when attempting to fetch resource\.?)$/i.test(e.message ?? ""))
    return { code: "NETWORK", retries: 2 };
  return unknown;
}

async function readWithRetry<T>(method: RpcRead | undefined, read: () => Promise<T>, wait = delay): Promise<T> {
  const backoff = [250, 750];
  let limit = backoff.length;
  for (let n = 0; ; n++) {
    const start = Date.now();
    try { return await read(); }
    catch (error) {
      const { code, retries } = classify(error, method !== undefined);
      // A 12s RPC timeout leaves room for just one retry, even if the next failure differs.
      limit = Math.min(limit, retries);
      const retry = n < limit;
      if (method && typeof window === "undefined" && process.env.VERCEL_ENV === "production") {
        if (method === "getLedgerEntries" && !retry && error instanceof Error) ledgerReadErrors.add(error);
        console.warn(JSON.stringify({ event: "rpc.read", method, code, attempt: n + 1,
          durationMs: Math.max(0, Date.now() - start), retry }));
      }
      if (!retry) throw error;
      await wait(backoff[n]);
    }
  }
}

export function retryRead<T>(read: () => Promise<T>, wait = delay): Promise<T> {
  return readWithRetry(undefined, read, wait);
}

// Explicit allowlist. The SDK routes both single-key and batch reads (including
// getAccount) through _getLedgerEntries. Submissions never pass through here.
export class TestnetRpc extends rpc.Server {
  override _getLedgerEntries(...keys: xdr.LedgerKey[]) {
    return readWithRetry("getLedgerEntries", () => super._getLedgerEntries(...keys));
  }
  override async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    const start = Date.now();
    try { return await super.getLedgerEntries(...keys); }
    catch (error) {
      if (error instanceof Error && !ledgerReadErrors.has(error))
        failedCheck("getLedgerEntries", "LEDGER_DECODE_FAILED", start);
      throw error;
    }
  }
  override async getNetwork() {
    const start = Date.now();
    const result = await readWithRetry("getNetwork", () => super.getNetwork());
    if (typeof result?.passphrase !== "string" || !result.passphrase)
      failedCheck("getNetwork", "INVALID_NETWORK_RESPONSE", start);
    else if (result.passphrase !== Networks.TESTNET)
      failedCheck("getNetwork", "NETWORK_MISMATCH", start);
    return result;
  }
  override getLatestLedger() { return readWithRetry("getLatestLedger", () => super.getLatestLedger()); }
  override getTransaction(hash: string) { return readWithRetry("getTransaction", () => super.getTransaction(hash)); }
  override simulateTransaction(...args: Parameters<rpc.Server["simulateTransaction"]>) {
    return readWithRetry("simulateTransaction", () => super.simulateTransaction(...args));
  }
}
