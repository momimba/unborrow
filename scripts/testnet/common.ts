import {
  Contract, Keypair, rpc, scValToNative, Transaction, xdr,
} from "@stellar/stellar-sdk";
import { assertTestnet, builder, server, setupState, simulate } from "../../lib/chain.ts";
import { call } from "../../lib/client.ts";
import { txId, verifyEnvelope } from "../../lib/proof.ts";
import { check, NETWORK, POOL, USDC, XLM } from "../../lib/terms.ts";

declare global {
  interface Window { confirmedRecord: (record: object) => Promise<void> }
}

export const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const hex = (b: Uint8Array) => xdr.encodeBytes(b, "hex");

export async function sponsor() {
  check(location.origin === "http://127.0.0.1:3000", "Only run from the local Testnet origin.");
  await assertTestnet();
  const key = Keypair.random();
  const id = key.publicKey();
  await call("/api/setup", { action: "fund", address: id });
  for (let i = 0; i < 20; i++) {
    if ((await setupState(id)).funded) return key;
    await delay(1500);
  }
  throw new Error("Friendbot did not fund the disposable fee account.");
}

export async function raw(key: Keypair, op: xdr.Operation) {
  return builder(await server.getAccount(key.publicKey())).addOperation(op).setTimeout(300).build();
}

export async function invoke(key: Keypair, guard: string, method: string, ...args: xdr.ScVal[]) {
  const tx = await raw(key, new Contract(guard).call(method, ...args));
  const result = await simulate(tx, "enforce");
  return scValToNative(result.result.retval);
}

export async function checkGuard(key: Keypair, guard: string, wasmHash: string) {
  const footprint = new Contract(guard).getFootprint();
  const [config, rows] = await Promise.all([
    invoke(key, guard, "config"), server.getLedgerEntries(footprint),
  ]);
  const [instance] = rows.entries;
  check(instance?.val.type === "contractData" && instance.val.value.val.type === "scvContractInstance",
    "Missing guard instance.");
  const exe = instance.val.value.val.instance.executable;
  check(exe.type === "contractExecutableWasm" && exe.wasmHash.toString() === wasmHash,
    "Deployed Wasm digest differs from the tested build.");
  check(config.pool === POOL && config.debt_asset === USDC &&
    config.collateral_asset === XLM && config.debt_index === 3, "Wrong constructor pins.");
  check(instance.liveUntilLedgerSeq && instance.liveUntilLedgerSeq > rows.latestLedger, "Missing instance TTL.");
  return { guard, config, instance: instance.val.toXdr("base64"),
    checkedAt: rows.latestLedger, liveUntil: instance.liveUntilLedgerSeq };
}

export async function send(key: Keypair, label: string, tx: Transaction, failure?: string) {
  check(tx.source === key.publicKey() && tx.networkPassphrase === NETWORK, "Wrong Testnet source.");
  tx.sign(key);
  verifyEnvelope(tx, tx.source);
  const id = txId(tx);
  const sent = await server.sendTransaction(tx);
  check(sent.hash === id && (sent.status === "PENDING" || sent.status === "DUPLICATE"),
    `${label} was not accepted: ${sent.status} ${sent.errorResult?.result.type ?? ""}`);
  for (let i = 0; i < 45; i++) {
    await delay(1500);
    const r = await server._getTransaction(id);
    if (r.status === rpc.Api.GetTransactionStatus.NOT_FOUND) continue;
    const { status, ledger, createdAt, txHash, envelopeXdr, resultXdr, resultMetaXdr, diagnosticEventsXdr } = r;
    check(ledger && txHash === id && envelopeXdr === tx.toXdr() && resultXdr && resultMetaXdr,
      "Testnet transaction record mismatch.");
    await window.confirmedRecord({ label, status, ledger, createdAt, txHash, envelopeXdr, resultXdr,
      resultMetaXdr, ...(failure && { enforcedError: failure, diagnosticEventsXdr }) });
    check(status === (failure ? "FAILED" : "SUCCESS"), `${label} unexpected Testnet status ${status}`);
    const meta = xdr.TransactionMeta.fromXdr(resultMetaXdr, "base64");
    check(meta.type === "v4", "Expected protocol 30 transaction metadata.");
    return { ledger, txHash, meta: meta.value };
  }
  throw new Error(`Timed out checking ${id}`);
}
