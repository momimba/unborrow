import type { ReactNode } from "react";
import { Digits, Quantity } from "./figures";
import styles from "./record.module.css";

export function RecordPage({ title, titleHelp, description, actions, children, compact }: {
  title: ReactNode; titleHelp?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; compact?: boolean;
}) {
  return <div className={styles.canvas}>
    <div className={styles.frame} data-compact={compact || undefined}>
      <div className={styles.intro} data-tooltip-side={titleHelp ? "right" : undefined}>
        <div>
          {titleHelp ? <div className={styles.titleWithHelp}><h1>{title}</h1>{titleHelp}</div> : <h1>{title}</h1>}
          {description && <div className={styles.description}>{description}</div>}
        </div>
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>
      {children}
    </div>
  </div>;
}

export function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export function rawShares(value: string) {
  return BigInt(value).toLocaleString("en-US");
}

export function BalanceTable({ title, rows }: {
  title: string; rows: { label: ReactNode; before: string; after: string; asset?: "XLM" | "USDC" }[];
}) {
  return <table className={styles.balances} aria-label={title}>
    <thead><tr>
      <th scope="col">{title}</th>
      <th scope="col" className="micro">Before</th>
      <th scope="col" className="micro">After</th>
    </tr></thead>
    <tbody>{rows.map(({ label, before, after, asset }, index) => <tr key={index}>
      <th scope="row">{label}</th>
      <td>{asset ? <Quantity value={before} unit={asset} /> : <Digits value={before} />}</td>
      <td>{asset ? <Quantity value={after} unit={asset} /> : <Digits value={after} />}</td>
    </tr>)}</tbody>
  </table>;
}
