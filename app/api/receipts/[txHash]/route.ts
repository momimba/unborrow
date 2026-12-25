import { receipt } from "../../../../lib/receipts.ts";

export async function GET(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  const { txHash } = await params;
  const headers = { "Cache-Control": "no-store" };
  try {
    const saved = new URL(request.url).searchParams.get("source") === "saved_archive";
    return Response.json(await receipt(txHash, saved), { headers });
  } catch {
    return Response.json({ error: "No verified Testnet settlement for this hash." }, { headers, status: 404 });
  }
}
