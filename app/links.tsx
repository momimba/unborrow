export const newTab = {
  target: "_blank", rel: "noopener noreferrer", "aria-description": "Opens in a new tab",
};

export function SettlementLink({ hash, children = "Stellar Expert" }: { hash: string; children?: string }) {
  return <a className="explorer" {...newTab}
    href={"https://stellar.expert/explorer/testnet/tx/" + hash}
    title={hash}>{children}</a>;
}

export function Identifier({ value }: { value: string }) {
  const mid = value.length / 2;
  return <>{value.slice(0, mid)}<wbr />{value.slice(mid)}</>;
}

export function ExplorerLink({ value, type, compact }: {
  value: string; type: "tx" | "contract"; compact?: boolean;
}) {
  const short = type === "tx" ? value.slice(0, 8) + "…" + value.slice(-4) : value.slice(0, 6) + "…" + value.slice(-5);
  return <a className="explorer" href={"https://stellar.expert/explorer/testnet/" + type + "/" + value}
    {...newTab} aria-label={"Stellar Expert " + (type === "tx" ? "transaction " : "contract ") + value}>
    <code>{compact ? short : <Identifier value={value} />}</code>
  </a>;
}

export function Transaction({ hash, compact }: { hash: string; compact?: boolean }) {
  return <span className="transaction-links">
    <ExplorerLink type="tx" value={hash} compact={compact} />
    <a className="raw" href={"https://horizon-testnet.stellar.org/transactions/" + hash}
      {...newTab}>Raw JSON</a>
  </span>;
}
