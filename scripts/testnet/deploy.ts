import { Address, hash, Operation, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { addr } from "../../lib/auth.ts";
import { simulate } from "../../lib/chain.ts";
import { check, POOL, USDC, XLM } from "../../lib/terms.ts";
import { checkGuard, hex, raw, send, sponsor } from "./common.ts";

export async function run({ wasm, wasmHash }: { wasm: string; wasmHash: string }) {
  const bytes = xdr.decodeBytes(wasm, "base64");
  const digest = hash(bytes);
  check(hex(digest) === wasmHash, "Wrong Wasm input.");
  const key = await sponsor();
  async function deploy(label: string, op: xdr.Operation) {
    const tx = await raw(key, op);
    const sim = await simulate(tx, "record");
    const prepared = rpc.assembleTransaction(tx, sim).build();
    const { meta } = await send(key, label, prepared);
    const value = meta.sorobanMeta?.returnValue;
    check(value && value.equals(sim.result.retval), "Deployment return value mismatch.");
    return scValToNative(value);
  }
  const uploaded = await deploy("upload", Operation.uploadContractWasm({ wasm: bytes }));
  check(hex(uploaded) === wasmHash, "Testnet code digest mismatch.");
  const guard = await deploy("constructor", Operation.createCustomContract({
    address: new Address(key.publicKey()), wasmHash: digest,
    salt: crypto.getRandomValues(new Uint8Array(32)),
    constructorArgs: [addr(POOL), addr(USDC), addr(XLM)],
  }));
  check(StrKey.isValidContract(guard), "Missing guard address.");
  return { deployer: key.publicKey(), ...await checkGuard(key, guard, wasmHash) };
}
