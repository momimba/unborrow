import { canWarm } from "../../../../lib/warm/session.ts";
import { poolStore } from "../../../../lib/warm/store.ts";
import { replenish } from "../../../../lib/warm/replenish.ts";
import { deployedConfigDigest } from "../../../../lib/warm/preview.ts";

export const runtime = "nodejs";
export const maxDuration = 180;

// Protected, read-only operator check. Never create, sweep or update the
// authority. Require a matching pin before attempting even a private read.
export async function HEAD(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!canWarm(request)) return new Response(null, { status: 401, headers });
  try {
    const fingerprint = deployedConfigDigest();
    if (fingerprint !== request.headers.get("x-unborrow-config"))
      return new Response(null, { status: 409, headers });
    await (await poolStore()).read();
    return new Response(null, { status: 204, headers: { ...headers, "x-unborrow-config": fingerprint } });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!canWarm(request)) return Response.json({ error: "Unauthorized." }, { status: 401, headers });
  try {
    return Response.json(await replenish(await poolStore()), { headers });
  } catch {
    return Response.json({ error: "Warm request unavailable." }, { status: 503, headers });
  }
}
