import { Asset, Networks } from "@stellar/stellar-sdk";
import type { Inspection, Market } from "./types.ts";

export const NETWORK = Networks.TESTNET;
export const POOL = "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF";
export const GUARD = "CAPT2G4ERIK4XXL4GUC532DJ6CQ4CV5AXZQ3JTBESUWWOAGDDF6PSLAB";
export const GUARD_WASM = "c58ae7692016e22625e4f250304f939efe382d482ede0bbaa1a3bcf3fd84dd1b";
export const POOL_WASM = "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e";
export const ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
export const USDC = "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU";
export const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const usd = new Asset("USDC", ISSUER);

// Both Testnet deployments use the same lending code, assets and oracle.
// Resolve all market policy from immutable pins, never from a request body.
const common = {
  network: NETWORK, guardHash: GUARD_WASM, poolHash: POOL_WASM,
  collateralAsset: XLM, debtAsset: USDC, debtIssuer: ISSUER,
  reserves: Object.freeze([
    XLM,
    "CAZAQB3D7KSLSNOSQKYD2V4JP5V2Y3B4RDJZRLBFCCIXDCTE3WHSY3UE",
    "CAP5AMC2OHNVREO66DFIN6DHJMPOBAJ2KCDDIMFBR7WWJH5RZBFM3UEI",
    USDC,
  ]),
  oracle: "CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI",
  oracleHash: "66c0b87b5eb481be594175d59e66ec9a9ac8945be0fec4e09f6c28bf7a1708be",
  decimals: 7, priceDecimals: 7, maxPriceAge: 86400, inclusionBid: "1000",
} as const;

export const v2 = Object.freeze({
  ...common, guard: GUARD, pool: POOL, name: "Blend V2", proofVersion: "blend-v2-close-v1",
  collateralIndex: 0, debtIndex: 3, allowedStatus: 0,
} as const);

export const v21 = Object.freeze({
  ...common, name: "Blend v2.1", proofVersion: "blend-v21-close-v1",
  pool: "CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q",
  backstop: "CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI",
  // Same Guard WASM, a separate immutable Testnet instance created at ledger 6424626.
  guard: "CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC",
  collateralIndex: 0, debtIndex: 3, allowedStatus: 1,
} as const);

export type BlendMarket = typeof v2 | typeof v21;
export const localVM = process.env.NEXT_PUBLIC_UNBORROW_VM === "1" && process.env.NODE_ENV !== "production" &&
  (typeof window === "undefined" ? !process.env.VERCEL : ["localhost", "127.0.0.1"].includes(window.location.hostname));
export const markets: readonly BlendMarket[] = Object.freeze([v2, v21]);
// Existing requests and receipts still resolve against both pinned deployments.
export const publicRfqMarket = v21;

export function marketFor(network: unknown, guard: unknown): BlendMarket {
  const market = markets.find(m => network === m.network && guard === m.guard);
  if (!market || Asset.native().contractId(market.network) !== market.collateralAsset ||
    usd.contractId(market.network) !== market.debtAsset ||
    market.reserves[market.debtIndex] !== market.debtAsset ||
    market.reserves[market.collateralIndex] !== market.collateralAsset) {
    throw new Error("Unsupported request market. Testnet contract or asset mismatch.");
  }
  return market;
}

export function requestMarket(p: Market, reason = "Unrecognized request.") {
  const m = marketFor(p.network, p.guard);
  if (p.pool !== m.pool || p.proofVersion !== m.proofVersion || p.name !== m.name ||
    p.debtAsset !== m.debtAsset || p.debtIssuer !== m.debtIssuer || p.collateralAsset !== m.collateralAsset) {
    throw new Error(reason);
  }
  return m;
}

export function matchesPublicInspection(view: Inspection, borrower: string) {
  const p = view.position;
  return view.borrower === borrower && (!p || (p.borrower === borrower && requestMarket(p) === publicRfqMarket)) &&
    (view.state !== "eligible" || p?.poolStatus === publicRfqMarket.allowedStatus);
}
