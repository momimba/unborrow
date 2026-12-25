import * as client from "../lib/client.ts";
import { localReview } from "./local-review";

// Keep the direct desk on the same transport as the active wallet. The
// preview can replay a public quote, but it has no funding or chain operations.
const unavailable = async (): Promise<never> => { throw new Error("Unavailable in local review."); };

export function deskClient() {
  if (process.env.NODE_ENV === "development" && localReview) {
    const session = localReview;
    const call: typeof client.call = async (path, data) => (await session).call(path, data);
    return { call, openLoan: unavailable, prepareAccount: unavailable, cancelQuote: unavailable };
  }
  return client;
}
