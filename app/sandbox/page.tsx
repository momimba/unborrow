import { Sandbox } from "./sandbox";
import { enabled } from "../../lib/warm/session.ts";

export default async function SandboxPage({ searchParams }: {
  searchParams: Promise<{ tx?: string | string[]; preview?: string | string[] }>;
}) {
  const { tx, preview: stage } = await searchParams;
  if (process.env.NODE_ENV === "development" && tx === undefined && typeof stage === "string" &&
    ["running", "review", "confirming", "pending", "verifying", "settled"].includes(stage)) {
    const { preview } = await import("./preview");
    return <Sandbox preview={preview(stage)} />;
  }
  return <Sandbox warm={tx === undefined && enabled()} />;
}
