"use client";

import { Kit, Networks, parseError } from "@stellar-wallets-kit/core";
import { VARIAL_ID, VarialModule } from "@stellar-wallets-kit/modules/wallets/varial";
import { requestAccess } from "@stellar/freighter-api";
import { authorizeEntry, Keypair, Transaction, xdr } from "@stellar/stellar-sdk";
import { actionMessage, checkTicket, requestMessage, type Ticket } from "./exit/message.ts";
import type { Challenge, Limits } from "./exit/types.ts";
import { verifyDraft, verifySigned } from "./auth.ts";
import { txId, verifyEnvelope } from "./proof.ts";
import { account, check, NETWORK, type Quote } from "./terms.ts";
import { WalletError, type WalletStage } from "./wallet-error.ts";

function walletError(error: unknown, stage: WalletStage) {
  if (error instanceof WalletError) return new WalletError(error.reason, stage);
  const { code, message } = parseError(error);
  if (/locked|unlock/i.test(message)) return new WalletError("locked", stage);
  // Only an explicit prompt can be declined while keeping the connection.
  if ((stage === "connect" || stage === "sign") && (code === -4 || /denied|declin|reject|cancel/i.test(message)))
    return new WalletError("denied", stage);
  return new WalletError("unavailable", stage);
}

function sharedAccount(value: unknown) {
  try { return account(value); }
  catch { throw new WalletError("unverified"); }
}

// A removed or unresponsive extension may never reply to a network read.
async function read<T>(request: Promise<T>) {
  let timer: number | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new WalletError("unavailable")), 5000);
    })]);
  } finally { window.clearTimeout(timer); }
}

export function createWallet() {
  const varial = new VarialModule();
  const kit = new Kit({ modules: [varial], network: Networks.TESTNET });

  async function network() {
    const { networkPassphrase } = await read(kit.getNetwork());
    if (!networkPassphrase) throw new WalletError("unavailable");
    if (networkPassphrase !== NETWORK) throw new WalletError("network");
  }

  async function current(who: string) {
    await network();
    const active = await read(varial.getAddress({ skipRequestAccess: true })).catch(error => {
      // Varial reports an empty address as -3. Only a valid, different G address proves a switch.
      const { code, message } = parseError(error);
      if (code === -3 || /not allowed/i.test(message)) throw new WalletError("unverified");
      throw error;
    });
    if (sharedAccount(active.address) !== who) throw new WalletError("account");
  }

  async function connect(signal: AbortSignal) {
    try {
      if (!await varial.isAvailable()) throw new WalletError("missing");
      signal.throwIfAborted();
      kit.setWallet(VARIAL_ID);
      await network();
      signal.throwIfAborted();
      // Kit.fetchAddress() discards the address returned by the permission prompt.
      // Bind that exact grant to a fresh, non-prompting read before publishing it.
      const result = await requestAccess();
      if (result.error) throw result.error;
      const who = sharedAccount(result.address);
      signal.throwIfAborted();
      await current(who);
      signal.throwIfAborted();
      kit.setActiveAddress(who);
    } catch (error) {
      if (!signal.aborted) await kit.disconnect();
      throw walletError(error, "connect");
    }
  }

  // This Varial module has no onChange event. Only watch a connected account.
  function watch(who: string, invalidate: (error: WalletError) => void) {
    const grant = kit.getSnapshot();
    let stopped = false, checking = false;
    async function refresh() {
      if (checking || stopped || document.hidden) return;
      checking = true;
      try { await current(who); }
      catch (error) { if (!stopped && kit.getSnapshot() === grant) invalidate(walletError(error, "watch")); }
      finally { checking = false; }
    }
    const timer = window.setInterval(refresh, 2500);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }

  // Capture this grant, so reconnecting even the same address cannot revive a
  // review or an in-flight signature from a previous connection.
  function signer() {
    const grant = kit.getSnapshot();
    async function validate(who: string, stage: "before-sign" | "after-sign") {
      check(grant.activeAddress === who && grant.selectedModuleId === VARIAL_ID &&
        kit.getSnapshot() === grant, "Reconnect Varial and review again.");
      await current(who).catch(error => { throw walletError(error, stage); });
      check(kit.getSnapshot() === grant, "Reconnect Varial and review again.");
    }

    async function authorizeDealer(q: Quote, who: string) {
      check(q.state === "OPEN" && q.terms.dealer === who, "Connect the quoted dealer.");
      const entry = verifyDraft(q);
      await validate(who, "before-sign");
      const signed = await authorizeEntry(entry, async preimage => {
        const result = await kit.signAuthEntry(preimage.toXdr("base64"), {
          address: who, networkPassphrase: NETWORK,
        }).catch(error => { throw walletError(error, "sign"); });
        check(result.signerAddress === who && result.signedAuthEntry, "Incorrect or missing dealer signature.");
        const signature = xdr.decodeBytes(result.signedAuthEntry, "base64");
        check(signature.length === 64, "Expected a 64-byte Varial signature.");
        return { signature, publicKey: who };
      }, q.terms.expiryLedger, NETWORK);
      const signedEntry = signed.toXdr("base64");
      verifySigned({ ...q, signedEntry });
      await validate(who, "after-sign");
      return signedEntry;
    }

    async function signEnvelope(tx: Transaction, who: string) {
      check(tx.networkPassphrase === NETWORK, "Testnet transaction required.");
      await validate(who, "before-sign");
      const result = await kit.signTransaction(tx.toXdr(), { address: who, networkPassphrase: NETWORK })
        .catch(error => { throw walletError(error, "sign"); });
      check(result.signerAddress === who && result.signedTxXdr, "Varial returned the wrong signer.");
      const signed = new Transaction(result.signedTxXdr, NETWORK);
      check(txId(tx) === txId(signed) && signed.signatures.length === tx.signatures.length + 1 &&
        tx.signatures.every(s => signed.signatures.some(other => other.equals(s))),
        "Varial changed the transaction or discarded a signature.");
      verifyEnvelope(signed, who);
      await validate(who, "after-sign");
      return signed;
    }

    async function authenticateRequest(challenge: Challenge, limits: Limits, who: string) {
      check(challenge.snapshot.borrower === who && challenge.snapshot.network === NETWORK &&
        challenge.validUntil * 1000 > Date.now(), "Refresh this request before signing.");
      return signMessage(requestMessage(location.origin, challenge, limits), challenge.validUntil, who);
    }

    async function authenticateAction(t: Ticket, purpose: "wallet" | "recover" | "decline", id: string, who: string) {
      checkTicket(t, purpose, id, who, Math.floor(Date.now() / 1000));
      return signMessage(actionMessage(location.origin, t), t.validUntil, who);
    }

    async function signMessage(message: string, validUntil: number, who: string) {
      await validate(who, "before-sign");
      const deadline = validUntil * 1000;
      const expired = "Request authentication expired. Review your limits and try again.";
      check(deadline > Date.now(), expired);
      let timer: number | undefined;
      const result = await Promise.race([
        kit.signMessage(message, { address: who, networkPassphrase: NETWORK })
          .catch(error => { throw walletError(error, "sign"); }),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error(expired)), deadline - Date.now());
        }),
      ]).finally(() => window.clearTimeout(timer));
      await validate(who, "after-sign");
      check(deadline > Date.now(), expired);
      check(result.signerAddress === who && typeof result.signedMessage === "string" &&
        /^[A-Za-z0-9+/]{86}==$/.test(result.signedMessage), "Missing or incorrect Varial message signature.");
      const signature = xdr.decodeBytes(result.signedMessage, "base64");
      check(signature.length === 64 && xdr.encodeBytes(signature, "base64") === result.signedMessage &&
        Keypair.fromPublicKey(who).verifyMessage(message, signature), "Varial did not return the expected message signature.");
      return { signer: who, signature: result.signedMessage };
    }

    return { authorizeDealer, signEnvelope, authenticateRequest, authenticateAction, isCurrent: () => kit.getSnapshot() === grant };
  }

  return {
    connect, watch, signer,
    available: () => varial.isAvailable(),
    address: () => kit.getSnapshot().activeAddress ?? "",
    subscribe: (notify: () => void) => kit.subscribe(notify),
    disconnect: () => kit.disconnect(),
    dispose: () => kit.dispose(),
  };
}

export type Wallet = ReturnType<typeof createWallet>;
export type SignEnvelope = ReturnType<Wallet["signer"]>["signEnvelope"];
