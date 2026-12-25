import { Address, Contract, xdr } from "@stellar/stellar-sdk";
import deployment from "../evidence/stage2-deployment.json" with { type: "json" };
import { GUARD, POOL, POOL_WASM } from "../lib/terms.ts";

// Synthetic RPC rows for browser tests. No contract or network is contacted.
export function deploymentEntries() {
  const guard = xdr.LedgerEntryData.fromXdr(deployment.instance, "base64");
  if (guard.type !== "contractData") throw new Error("Missing fixture");
  const pool = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ...guard.value, contract: new Address(POOL).toScAddress(),
    val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({
      executable: xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(POOL_WASM)), storage: null,
    })),
  }));
  return [
    { key: new Contract(GUARD).getFootprint().toXdr("base64"), xdr: deployment.instance },
    { key: new Contract(POOL).getFootprint().toXdr("base64"), xdr: pool.toXdr("base64") },
  ];
}
