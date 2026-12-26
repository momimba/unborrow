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
  return <svg className="coin" width="38" height="38" viewBox="0 0 36 36" aria-hidden="true">
    {asset === "USDC" ?
      <image href="/brands/usdc.png" width="36" height="36" /> :
      <>
        <circle cx="18" cy="18" r="18" fill="#fcfdf9" />
        <image href="/brands/xlm.png" x="6" y="6" width="24" height="24" />
      </>}
  </svg>;
}
