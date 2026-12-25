import Link from "next/link";
import { headers } from "next/headers";
import { receipt } from "../../../lib/receipts.ts";
import { ReceiptView } from "../../receipt-view";
import DeskCard from "../../desk-raster";
import { SettlementLink } from "../../links";
import styles from "../../record.module.css";
import receiptStyles from "../../receipt.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settlement receipt" };

export default async function Receipt({ params, searchParams }: {
  params: Promise<{ txHash: string }>;
  searchParams: Promise<{ source?: string; from?: string }>;
}) {
  const { txHash } = await params;
  const { from, source } = await searchParams;
  const back = from === "sandbox" && <Link prefetch={false}
    href={"/sandbox?tx=" + encodeURIComponent(txHash)} className={receiptStyles.back}>
    Back to Sandbox
  </Link>;
  try {
    return <ReceiptView result={await receipt(txHash, source === "saved_archive", undefined, await headers())} back={back} />;
  } catch {
    return <div className={styles.canvas}>
      <div className={styles.frame}>
        <DeskCard as="section" className={"sheet " + styles.empty}>
          <h1>Receipt unavailable</h1>
          <p role="alert">{/^[0-9a-f]{64}$/.test(txHash)
            ? "Unverified transaction"
            : "Invalid transaction hash"}</p>
          {/^[0-9a-f]{64}$/.test(txHash) && <>
            <SettlementLink hash={txHash} />
            <a className="button primary wide" href={"/receipt/" + txHash + (from === "sandbox" ? "?from=sandbox" : "")}>Re-check status</a>
          </>}
          <div className={styles.actions}>
            {back}
            <Link prefetch={false} href="/proofs/example">Saved example</Link>
            <Link prefetch={false} href="/proofs">Proofs</Link>
          </div>
        </DeskCard>
      </div>
    </div>;
  }
}
