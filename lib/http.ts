import { check } from "./terms.ts";

const limit = 12_288;

export class AdmissionError extends Error {
  readonly status: 429 | 503;
  constructor(status: 429 | 503) {
    super(status === 429 ? "Request limit reached. Try again later." : "Service temporarily unavailable.");
    this.status = status;
  }
  response() {
    return Response.json({ error: this.message }, {
      status: this.status, headers: { "Cache-Control": "private, no-store", "Retry-After": "60" },
    });
  }
}

export function checkOrigin(request: Request) {
  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");
  const local = !process.env.VERCEL && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  // Only platform-provided hosts may serve the public coordinator. Never trust
  // an arbitrary Host / X-Forwarded-Host pair supplied by the caller.
  const allowed = [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL];
  check(local || (process.env.VERCEL && host && allowed.includes(host)), "Unrecognized quote host.");
  const expected = (local ? "http://" : "https://") + host;
  check((origin === null && request.method === "GET") || origin === expected, "Cross-origin request rejected.");
}

export async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  check(request.headers.get("content-type")?.split(";")[0] === "application/json", "JSON request required.");
  // Some proxies omit Content-Length. Bound the actual stream in either case.
  check(request.body && Number(request.headers.get("content-length")) <= limit, "Invalid or oversized request.");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > limit - length) {
      await reader.cancel();
      throw new Error("Invalid or oversized request.");
    }
    bytes.set(value, length);
    length += value.length;
  }
  const input = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
  check(input && typeof input === "object" && !Array.isArray(input), "Invalid request.");
  return input;
}

export async function endpoint(request: Request, action: (body: Record<string, unknown>) => Promise<unknown>) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    checkOrigin(request);
    const input = request.method === "POST" ? await bodyOf(request) : {};
    return Response.json(await action(input), { headers });
  } catch (e) {
    if (e instanceof AdmissionError) return e.response();
    const error = e instanceof SyntaxError ? "Invalid JSON request." :
      e instanceof Error ? e.message.slice(0, 1000) : "Request failed.";
    return Response.json({ error }, { status: 400, headers });
  }
}
