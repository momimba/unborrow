import { Copy } from "./copy";
import { ExplorerLink } from "./links";

export function shortId(value: string, length = 6) {
  return value.length > 20 ? value.slice(0, length) + "…" + value.slice(-length) : value;
}

// Keep the full identifier available to assistive technology and the clipboard.
export function ValueId({ value, label, contract = false, compact = false }: {
  value: string; label: string; contract?: boolean; compact?: boolean;
}) {
  return <span className="value-id" title={value}>
    {contract ? <ExplorerLink type="contract" value={value} compact /> :
      <code aria-label={value}>{shortId(value, compact ? 4 : 6)}</code>}
    <Copy value={value} label={"Copy " + label} variant="icon" />
  </span>;
}
