import { setup } from "../../../lib/funding.ts";
import { endpoint } from "../../../lib/http.ts";
import { account, check } from "../../../lib/terms.ts";
import { directGrant } from "../../../lib/warm/state.ts";
import { poolStore } from "../../../lib/warm/store.ts";
import { clientTag } from "../../../lib/warm/session.ts";

export async function POST(request: Request) {
  return endpoint(request, async body => {
    const { action } = body;
    const address = account(body.address);
    check(action === "fund" || action === "faucet", "Unexpected Testnet setup action.");
    // Keep the existing wallet protocol. Count direct provider grants as well
    // so callers cannot bypass the Sandbox quota via the legacy setup URL.
    // Already-funded checks never call the provider or consume a grant.
    let granted = false;
    return setup(action, address, async () => {
      if (granted) return;
      try {
        const store = await poolStore();
        const client = clientTag(request);
        granted = await store.update(s => directGrant(s, Date.now(), address, action, client));
      } catch {
        throw new Error("Testnet funding temporarily unavailable.");
      }
      check(granted, "Testnet funding limit reached. Try again later.");
    });
  });
}
