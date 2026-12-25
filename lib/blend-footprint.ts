import { Address, scValToNative, Transaction, xdr } from "@stellar/stellar-sdk";
import { check, NETWORK } from "./terms.ts";
import { marketFor, v2, type BlendMarket } from "./exit/market.ts";

// Conservative per-key headroom when promoting a time-conditional Blend V2
// emission key from readOnly to readWrite after a same-ledger simulation.
// Observed Testnet V2 config: EmisData entry ~228 B, fee_write_ledger_entry = 1,250,
// fee_write1_kb = 437, instructions rate = 3 per 10,000 (~1,550 stroops base write cost).
// 25,000 stroops (0.0025 XLM) per promoted key provides >15x write-fee headroom while
// staying below the 0.01 XLM (100,000 stroops) feeLimit rounding step.
export const EMIS_WRITE_BYTES_PAD = 128;
export const EMIS_INSTRUCTIONS_PAD = 500_000;
export const USER_EMIS_INSTRUCTIONS_PAD = 250_000;
export const EMIS_RESOURCE_FEE_PAD = 25_000n;

const MAX_TX_WRITE_BYTES = 132_096;
const MAX_TX_INSTRUCTIONS = 400_000_000;

export type LedgerEntryRow = { key: xdr.LedgerKey; val: xdr.LedgerEntryData };
export type LedgerReader = (...keys: xdr.LedgerKey[]) => Promise<{
  entries: LedgerEntryRow[];
  latestLedger: number;
}>;
export type FootprintOptions = { minLedger: number; market?: BlendMarket };

type DecodedPoolKey =
  | { kind: "emis"; id: number; index: number; key: xdr.LedgerKey }
  | { kind: "userEmis"; id: number; index: number; key: xdr.LedgerKey };

function isPersistent(durability: unknown) {
  return durability === xdr.ContractDataDurability.persistent ||
    (typeof durability === "object" && durability !== null &&
      "name" in durability && (durability as { name?: string }).name === "persistent");
}

function inspectPoolEmissionKey(key: xdr.LedgerKey, index: number, market: BlendMarket): DecodedPoolKey | undefined {
  if (key.type !== "contractData") return;
  if (!isPersistent(key.value.durability)) return;
  if (Address.fromScAddress(key.value.contract).toString() !== market.pool) return;
  let decoded: unknown;
  try {
    decoded = scValToNative(key.value.key);
  } catch {
    return;
  }
  if (!Array.isArray(decoded) || decoded.length !== 2) return;
  if (decoded[0] === "EmisData" && typeof decoded[1] === "number" &&
    Number.isInteger(decoded[1]) && decoded[1] >= 0 && decoded[1] <= 0xffffffff) {
    return { kind: "emis", id: decoded[1], index, key };
  }
  if (decoded[0] === "UserEmis" && typeof decoded[1] === "object" && decoded[1] !== null &&
    typeof (decoded[1] as { reserve_id?: unknown }).reserve_id === "number" &&
    Number.isInteger((decoded[1] as { reserve_id: number }).reserve_id) &&
    (decoded[1] as { reserve_id: number }).reserve_id >= 0) {
    return { kind: "userEmis", id: (decoded[1] as { reserve_id: number }).reserve_id, index, key };
  }
}

function matchingRow(entries: LedgerEntryRow[], key: xdr.LedgerKey) {
  const rows = entries.filter(row => row.key.equals(key));
  if (!rows.length) return;
  const { val } = rows[0];
  check(rows.length === 1 && key.type === "contractData" && val.type === "contractData" &&
    isPersistent(val.value.durability) && key.value.contract.equals(val.value.contract) &&
    key.value.key.equals(val.value.key), "Mismatched Blend emission entry.");
  return val;
}

// Check the wire map before decoding so duplicate or missing fields cannot
// turn an existing entry into a seemingly inactive one.
function isActiveEmission(val: xdr.LedgerEntryData): boolean {
  check(val.type === "contractData", "Unexpected Blend emission entry type.");
  const value = val.value.val;
  const names = ["eps", "expiration", "index", "last_time"];
  check(value.type === "scvMap" && value.map?.length === names.length &&
    value.map.every(({ key }, i) => key.type === "scvSymbol" && key.sym.toString() === names[i]),
    "Malformed Blend emission entry.");
  const { eps, last_time, expiration, index } = scValToNative(value);
  check(typeof eps === "bigint" && typeof last_time === "bigint" && typeof expiration === "bigint" &&
    typeof index === "bigint" && eps >= 0n && last_time >= 0n && expiration >= 0n && index >= 0n,
    "Incomplete Blend emission entry.");
  return eps > 0n && last_time < expiration;
}

export type FootprintPromotion = {
  tx: Transaction;
  promotedEmisIds: number[];
  promotedKeys: number;
  extraWriteBytes: number;
  extraInstructions: number;
  extraResourceFee: bigint;
};

// Promote only active Blend POOL EmisData keys (and any paired UserEmis key for
// the same promoted reserve_id) that simulation placed in readOnly because
// another transaction already updated EmisData on the simulation ledger.
export async function ensureBlendEmissionFootprint(
  tx: Transaction,
  getEntries: LedgerReader,
  options: FootprintOptions,
): Promise<FootprintPromotion> {
  const envelope = tx.toEnvelope();
  check(tx.signatures.length === 0 && tx.networkPassphrase === NETWORK &&
    envelope.type === "envelopeTypeTx",
    "Expected an unsigned Soroban Testnet transaction.");
  const body = envelope.value.tx;
  check(body.ext.type === "sorobanData" && body.ext.value, "Expected Soroban transaction data.");
  const soroban = body.ext.value;
  const resources = soroban.resources;
  const { readOnly, readWrite } = resources.footprint;
  check(Number.isSafeInteger(options?.minLedger) && options.minLedger > 0,
    "Invalid Blend simulation ledger.");

  const market = options.market ?? v2;
  check(marketFor(market.network, market.guard) === market, "Unverified market.");
  const emisCandidates: Extract<DecodedPoolKey, { kind: "emis" }>[] = [];
  const userEmisCandidates: Extract<DecodedPoolKey, { kind: "userEmis" }>[] = [];
  for (let i = 0; i < readOnly.length; i++) {
    const parsed = inspectPoolEmissionKey(readOnly[i], i, market);
    if (!parsed) continue;
    if (parsed.kind === "emis") emisCandidates.push(parsed);
    else userEmisCandidates.push(parsed);
  }

  if (!emisCandidates.length) {
    return { tx, promotedEmisIds: [], promotedKeys: 0, extraWriteBytes: 0, extraInstructions: 0, extraResourceFee: 0n };
  }

  const lookupKeys = [
    ...emisCandidates.map(c => c.key),
    ...userEmisCandidates.filter(u => emisCandidates.some(e => e.id === u.id)).map(u => u.key),
  ];
  check(new Set(lookupKeys.map(key => key.toXdr("base64"))).size === lookupKeys.length &&
    !lookupKeys.some(key => readWrite.some(w => w.equals(key))), "Duplicate Blend emission key.");
  const response = await getEntries(...lookupKeys);
  check(Number.isSafeInteger(response.latestLedger) && response.latestLedger >= options.minLedger,
    "Stale Blend emission observation.");

  const promotedEmisIds = new Set<number>();
  const promoteIndices = new Set<number>();
  let extraWriteBytes = 0;
  let extraInstructions = 0;

  for (const candidate of emisCandidates) {
    const val = matchingRow(response.entries, candidate.key);
    if (!val || !isActiveEmission(val)) continue;
    promotedEmisIds.add(candidate.id);
    promoteIndices.add(candidate.index);
    extraWriteBytes += val.toXdr().length + EMIS_WRITE_BYTES_PAD;
    extraInstructions += EMIS_INSTRUCTIONS_PAD;
  }

  if (!promotedEmisIds.size) {
    return { tx, promotedEmisIds: [], promotedKeys: 0, extraWriteBytes: 0, extraInstructions: 0, extraResourceFee: 0n };
  }

  for (const candidate of userEmisCandidates) {
    if (!promotedEmisIds.has(candidate.id)) continue;
    const val = matchingRow(response.entries, candidate.key);
    promoteIndices.add(candidate.index);
    extraWriteBytes += (val ? val.toXdr().length : 256) + EMIS_WRITE_BYTES_PAD;
    extraInstructions += USER_EMIS_INSTRUCTIONS_PAD;
  }

  const promotedKeys = promoteIndices.size;
  const extraResourceFee = BigInt(promotedKeys) * EMIS_RESOURCE_FEE_PAD;
  const nextWriteBytes = resources.writeBytes + extraWriteBytes;
  const nextInstructions = resources.instructions + extraInstructions;
  const nextResourceFee = soroban.resourceFee + extraResourceFee;
  const nextFee = BigInt(body.fee) + extraResourceFee;

  check(nextWriteBytes <= MAX_TX_WRITE_BYTES, "Promoted Blend emission writeBytes exceeds limit.");
  check(nextInstructions <= MAX_TX_INSTRUCTIONS, "Promoted Blend emission instructions exceeds limit.");
  check(nextFee <= 0xffffffffn && nextResourceFee > 0n && nextResourceFee < nextFee,
    "Promoted Blend emission fee exceeds transaction ceiling.");

  const promotedKeyList: xdr.LedgerKey[] = [];
  const nextReadOnly: xdr.LedgerKey[] = [];
  for (let i = 0; i < readOnly.length; i++) {
    if (promoteIndices.has(i)) promotedKeyList.push(readOnly[i]);
    else nextReadOnly.push(readOnly[i]);
  }

  const nextSoroban = new xdr.SorobanTransactionData({
    ext: soroban.ext,
    resources: new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({
        readOnly: nextReadOnly,
        readWrite: [...readWrite, ...promotedKeyList],
      }),
      instructions: nextInstructions,
      diskReadBytes: resources.diskReadBytes,
      writeBytes: nextWriteBytes,
    }),
    resourceFee: nextResourceFee,
  });

  const nextEnvelope = xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({
      tx: new xdr.Transaction({
        sourceAccount: body.sourceAccount,
        fee: Number(nextFee),
        seqNum: body.seqNum,
        cond: body.cond,
        memo: body.memo,
        operations: body.operations,
        ext: xdr.TransactionExt.sorobanData(nextSoroban),
      }),
      signatures: [],
    }),
  );

  return {
    tx: new Transaction(nextEnvelope.toXdr("base64"), NETWORK),
    promotedEmisIds: [...promotedEmisIds].sort((a, b) => a - b),
    promotedKeys,
    extraWriteBytes,
    extraInstructions,
    extraResourceFee,
  };
}
