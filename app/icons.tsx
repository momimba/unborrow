export function SettlementCheck({ className = "" }: { className?: string }) {
  return <svg className={"settlement-check " + className} width="20" height="17" viewBox="0 0 20 17"
    fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
    {[2, 3, 4, 3, 2, 1, 0].map((row, column) =>
      <g key={column} transform={`translate(${column * 3} ${row * 3})`} style={{ animationDelay: column * 32 + "ms" }}>
        <rect width="2" height="2" />
        <rect y="3" width="2" height="2" />
      </g>)}
  </svg>;
}

export function Mark() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 3.5 H7.6 V15.9 H15.0 L11.4 20.5 H5.2 Q3 20.5 3 18.3 Z" />
    <path d="M16.4 3.5 H21 V18.3 Q21 20.5 18.8 20.5 H13.8 L16.4 17.1 Z" />
  </svg>;
}

export function Coin({ asset }: { asset: "USDC" | "XLM" }) {
  return <svg className="coin" width="38" height="38" viewBox="0 0 40 40" aria-hidden="true">
    <circle cx="20" cy="20" r="20" fill={asset === "USDC" ? "#3376c2" : "#fcfdf9"} />
    {asset === "USDC" ?
      <g fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round">
        <path d="M14.7 8.2a13 13 0 0 0 0 23.6M25.3 8.2a13 13 0 0 1 0 23.6" />
        <path d="M24.3 16.3c-.6-4.1-9-4-8.6.4.3 4.6 8.9 1.7 8.9 6.4 0 4.6-9.2 4.7-9.5.2M20 11v2.3m0 13.4V29" />
      </g> :
      <path d="M10 22a10.5 10.5 0 0 1 17-9.8M30 18a10.5 10.5 0 0 1-17 9.8M7 23.3l26-13.2M7 29.9l26-13.2"
        fill="none" stroke="#172925" strokeWidth="2.1" />}
  </svg>;
}
