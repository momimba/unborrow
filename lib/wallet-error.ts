const messages = {
  missing: "Varial extension not detected.",
  unavailable: "Varial is unavailable. Check the extension and try again.",
  locked: "Unlock Varial, then try again.",
  denied: "Request declined in Varial. Try again when ready.",
  network: "Switch Varial to Stellar Testnet, then reconnect.",
  account: "Varial account changed. Reconnect with the reviewed account.",
};

export type WalletStage = "connect" | "watch" | "before-sign" | "sign" | "after-sign";
type WalletReason = keyof typeof messages | "unverified";

export class WalletError extends Error {
  readonly reason: WalletReason;
  readonly stage?: WalletStage;
  constructor(reason: WalletReason, stage?: WalletStage) {
    const when = stage === "before-sign" ? " before signing" : stage === "after-sign" ? " after signing" : "";
    super(reason === "unverified" ? `Couldn’t verify the Varial account${when}. Check access and reconnect.` : messages[reason]);
    this.reason = reason;
    this.stage = stage;
  }
}
