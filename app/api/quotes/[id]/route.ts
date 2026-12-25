import { confirm, prepare, read, sign } from "../../../../lib/coordinator.ts";
import { endpoint } from "../../../../lib/http.ts";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Context) {
  return endpoint(request, async () => read((await ctx.params).id));
}

export async function POST(request: Request, ctx: Context) {
  return endpoint(request, async body => {
    const { id } = await ctx.params;
    switch (body.action) {
      case "sign": return { quote: await sign(id, body.signedEntry) };
      case "prepare": return prepare(id);
      case "cancel": return prepare(id, true);
      case "confirm": return { quote: await confirm(id, body.hash) };
      default: throw new Error("Unknown action.");
    }
  });
}
