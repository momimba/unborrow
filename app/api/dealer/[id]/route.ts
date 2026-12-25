import { requests } from "../../../../lib/exit/http.ts";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return requests.dealer(request, (await params).id);
}

export const POST = GET;
