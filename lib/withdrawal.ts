import { Account, Operation, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { builder, server } from "./chain.ts";
import { addr, invocation, request } from "./codec.ts";
import { check, RATE } from "./terms.ts";
import { marketFor, v2, type BlendMarket } from "./exit/market.ts";

function fromPool(event: xdr.ContractEvent, market: BlendMarket) {
  return event.contractId && StrKey.encodeContract(event.contractId.toBytes()) === market.pool;
}

// InvalidHf is error 1205 in the pinned pool Wasm's contract spec. Require
// the pool's own failed diagnostic, not just a number in an RPC error string.
export function healthError(result: rpc.Api.SimulateTransactionErrorResponse, market: BlendMarket = v2) {
  const diagnostic = result.events.find(({ event, inSuccessfulContractCall }) => {
    const [topic, value] = event.body.value.topics;
    return !inSuccessfulContractCall && fromPool(event, market) && event.type.name === "diagnostic" &&
      topic?.equals(xdr.ScVal.scvSymbol("error")) && value?.type === "scvError" &&
      value.value.type === "sceContract" && value.value.contractCode === 1205;
  });
  const message = result.error.split("\n")[0];
  check(message === "HostError: Error(Contract, #1205)" && diagnostic,
    "The RPC error did not establish a Blend health-factor rejection.");
  return { code: 1205, name: "InvalidHf", contract: market.pool, message, diagnosticXdr: diagnostic.toXdr("base64") };
}

export function withdrawalResult(result: rpc.Api.SimulateTransactionResponse, borrower: string,
  requested: bigint, shares: bigint, bRate: bigint, market: BlendMarket = v2) {
  const error = rpc.Api.isSimulationError(result) ? healthError(result, market) : null;
  if (!rpc.Api.isSimulationError(result)) {
    check(!rpc.Api.isSimulationRestore(result) && result.result, "Withdrawal simulation is inconclusive.");
  }
  const withdrawals = result.events.filter(({ event, inSuccessfulContractCall }) => {
    const [name, asset, owner] = event.body.value.topics;
    return inSuccessfulContractCall === !error && fromPool(event, market) && event.type.name === "contract" &&
      name?.equals(xdr.ScVal.scvSymbol("withdraw_collateral")) && asset?.equals(addr(market.collateralAsset)) && owner?.equals(addr(borrower));
  });
  check(withdrawals.length === 1, "Missing or ambiguous simulated Blend withdrawal.");
  const [underlying, burned] = scValToNative(withdrawals[0].event.body.value.data);
  const total = shares * bRate / RATE;
  const exceeds = requested > total;
  // Blend can limit the request to all available shares before checking health.
  // This is a simulated event, never a transfer or a submitted withdrawal.
  check(underlying === (exceeds ? total : requested) &&
    burned === (exceeds ? shares : (requested * RATE + bRate - 1n) / bRate),
    "Unexpected simulated withdrawal or reserve rounding.");
  return {
    ledger: result.latestLedger, requestedXlm: String(requested), totalCollateralXlm: String(total),
    coverage: exceeds ? "EXCEEDS_TOTAL_COLLATERAL" as const : "WITHIN_TOTAL_COLLATERAL" as const,
    simulatedXlm: String(underlying), simulatedShares: String(burned),
    status: error ? "REJECTED" as const : "ALLOWED" as const, error,
    withdrawalXdr: withdrawals[0].toXdr("base64"),
  };
}

export function withdraw(source: Account, amount: bigint, market: BlendMarket = v2) {
  check(marketFor(market.network, market.guard) === market, "Unverified market.");
  const owner = addr(source.accountId());
  const args = [owner, owner, owner, xdr.ScVal.scvVec([request(3, market.collateralAsset, amount)])];
  const auth = [new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation(market.pool, "submit", args),
  })];
  const tx = builder(new Account(source.accountId(), source.sequenceNumber())).addOperation(
    Operation.invokeContractFunction({ contract: market.pool, function: "submit", args, auth }),
  ).setTimeout(0).build();
  return server.simulateTransaction(tx, undefined, "enforce", true);
}
