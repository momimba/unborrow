import { DemoSandbox, Sandbox } from "./sandbox";
import { enabled } from "../../lib/warm/session.ts";

export default async function SandboxPage({ searchParams }: {
  searchParams: Promise<{ tx?: string | string[]; preview?: string | string[] }>;
}) {
  const { tx, preview: stage } = await searchParams;
  if (tx !== undefined) return <Sandbox />;
  if (process.env.NODE_ENV === "development" && typeof stage === "string" &&
    ["running", "review", "confirming", "pending", "verifying", "settled"].includes(stage)) {
    const { preview } = await import("./preview");
    return <Sandbox preview={preview(stage)} />;
  }
  // The local worker suite intercepts all requests and replays settlement states.
  if (process.env.NODE_ENV === "development" && !process.env.VERCEL && process.env.SANDBOX_WORKER_REPLAY === "1")
    return <Sandbox />;

  // Select the public demo before mounting the live runner, never after a failed transaction.
  if (process.env.VERCEL_ENV === "production" || !enabled() ||
    process.env.SANDBOX_GLOBAL_DAILY_LIMIT === "0" || process.env.SANDBOX_GATE_TOTAL_LIMIT === "0") {
    const { demoComparison } = await import("./preview");
    return <DemoSandbox comparison={demoComparison} />;
  }
  return <Sandbox warm />;
}
