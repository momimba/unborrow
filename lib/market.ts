import { Account, Contract, nativeToScVal, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { builder, server, simulate } from "./chain.ts";
import { addr } from "./codec.ts";
import { check, ISSUER, NETWORK, USDC, usd, XLM } from "./terms.ts";

// Soroswap's Testnet deployment, pinned independently of the Blend pool.
// https://github.com/soroswap/core/blob/main/public/testnet.contracts.json
const ROUTER = "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD";
const ROUTER_WASM = "4b95bbf9caec2c6e00c786f53c5f392c2fcdb8435ac0a862ab5e0645eb65824c";
const router = new Contract(ROUTER);
const path = xdr.ScVal.scvVec([addr(XLM), addr(USDC)]);
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

// Check the actual transfers, not the ticker or just the router's return value.
export function verifySwap(events: xdr.ContractEvent[], borrower: string, input: bigint, output: bigint) {
  check(usd.contractId(NETWORK) === USDC, "Wrong Testnet debt asset.");
  const transfers = events.flatMap(event => {
    const { topics, data } = event.body.value;
    if (event.type.name !== "contract" || !event.contractId ||
      !topics.length || scValToNative(topics[0]) !== "transfer") return [];
    return [{
      asset: StrKey.encodeContract(event.contractId.toBytes()), topics: topics.map(t => scValToNative(t)),
      amount: scValToNative(data), eventXdr: event.toXdr("base64"),
    }];
  });
  const [send, receive] = transfers;
  check(transfers.length === 2 && send.asset === XLM && send.amount === input && send.topics[1] === borrower &&
    send.topics[3] === "native" && receive.asset === USDC && receive.amount === output &&
    receive.topics[2] === borrower && receive.topics[3] === "USDC:" + ISSUER &&
    typeof send.topics[2] === "string" && StrKey.isValidContract(send.topics[2]) &&
    send.topics[2] === receive.topics[1], "Unexpected Testnet swap path or transfer amounts.");
  return { pair: send.topics[2] as string, transfersXdr: [send.eventXdr, receive.eventXdr] };
}

// Simulation only. The caller never signs, submits, or adds the swap to execute_close.
export async function exactOutput(source: Account, debt: bigint) {
  const borrower = source.accountId();
  const raw = builder(new Account(borrower, "0"))
    .addOperation(router.call("router_get_amounts_in", i128(debt), path)).setTimeout(0).build();
  const [instance, quote] = await Promise.all([
    server.getLedgerEntries(router.getFootprint()), simulate(raw, "record"),
  ]);
  const row = instance.entries[0]?.val;
  check(row?.type === "contractData" && row.value.val.type === "scvContractInstance" &&
    row.value.val.instance.executable.type === "contractExecutableWasm" &&
    row.value.val.instance.executable.wasmHash.toString() === ROUTER_WASM, "Unverified Testnet router.");
  const amounts = scValToNative(quote.result.retval);
  check(amounts.length === 2 && typeof amounts[0] === "bigint" && amounts[0] > 0n && amounts[1] === debt,
    "No exact-output Testnet quote.");
  const input: bigint = amounts[0];
  const deadline = nativeToScVal(BigInt(Date.now()) / 1000n + 180n, { type: "u64" });
  const swap = builder(new Account(borrower, source.sequenceNumber())).addOperation(router.call(
    "swap_tokens_for_exact_tokens", i128(debt), i128(input), path, addr(borrower), deadline,
  )).setTimeout(0).build();
  const recorded = await simulate(swap, "record");
  check(recorded.result.auth.length === 1 &&
    recorded.result.auth[0].credentials.type === "sorobanCredentialsSourceAccount", "Unexpected swap authorization.");
  const enforced = await simulate(rpc.assembleTransaction(swap, recorded).build(), "enforce");
  check(enforced.result.retval.equals(quote.result.retval), "Testnet quote changed in simulation.");
  return {
    status: "EXECUTABLE" as const, source: "Soroswap Testnet", router: ROUTER, routerWasm: ROUTER_WASM,
    path: [XLM, USDC], quoteMethod: "router_get_amounts_in", simulationMethod: "swap_tokens_for_exact_tokens",
    quoteLedger: quote.latestLedger, simulationLedger: enforced.latestLedger,
    xlmIn: String(input), usdcOut: String(debt),
    ...verifySwap(enforced.events.filter(e => e.inSuccessfulContractCall).map(e => e.event), borrower, input, debt),
  };
}
