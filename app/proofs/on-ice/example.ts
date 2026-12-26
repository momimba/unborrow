import proof from "../../../evidence/on-ice-rehearsal.json";

// Keep the full historical record, including its private archive metadata,
// on the server. Both replay surfaces need only the displayed figures and link.
const { start, simulations, close, settlement, testnet } = proof;
const { flashLoan, withdrawCollateral } = simulations;
if (flashLoan.onIce.result !== "InvalidPoolStatus" ||
    withdrawCollateral.active.result !== "InvalidHf" || withdrawCollateral.onIce.result !== "InvalidHf" ||
    close.onIce !== "Settled" || close.ledger !== testnet.transactions.close.ledger ||
    settlement.residualUSDC !== "0.0000000" || settlement.debtShares !== "0") {
  throw new Error("On Ice evidence does not match the recorded example");
}

export const onIceExample = { start, settlement, close: testnet.transactions.close };
