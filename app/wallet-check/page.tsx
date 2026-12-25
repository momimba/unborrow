import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { Verify } from "./verify";

export const metadata = { title: "Wallet check", robots: { index: false, follow: false } };

export default async function WalletCheck() {
  if (process.env.VERCEL || !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test((await headers()).get("host") ?? ""))
    notFound();
  return <Verify />;
}
