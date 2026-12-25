import { create, createSandbox } from "../../../lib/coordinator.ts";
import { endpoint } from "../../../lib/http.ts";

export async function POST(request: Request) {
  return endpoint(request, async body => body.sandboxLoan !== undefined
    ? await createSandbox(body, request.headers)
    : { quote: await create(body.borrower, body.dealer, request.headers) });
}
