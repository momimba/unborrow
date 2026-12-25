import { receipt } from "../../../../lib/receipts.ts";
import { AdmissionError } from "../../../../lib/http.ts";

export async function GET(request: Request, { params }: { params: Promise<{ txHash: string }> }) {
  const { txHash } = await params;
  const headers = { "Cache-Control": "no-store" };
  try {
    const saved = new URL(request.url).searchParams.get("source") === "saved_archive";
    return Response.json(await receipt(txHash, saved, undefined, request.headers), { headers });
  } catch (error) {
    if (error instanceof AdmissionError) return error.response();
    return Response.json({ error: "No verified Testnet settlement for this hash." }, { headers, status: 404 });
  }
}
