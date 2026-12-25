import { repaymentWindow } from "../lib/exit/limits.ts";
import { amount } from "../lib/terms.ts";
import { fillExample } from "./direct";
import { borrower, snapshot } from "./market";
import { dealer, direct, owner, receipt } from "./scenes";
import { secondDealer } from "./wallet";

// Enter through the actual UI so the fixture continues to respond to clicks.
// This only runs after the in-memory client has been installed.
export async function openScreen(scene: string, signal: AbortSignal) {
  async function find(selector: string, title?: string) {
    for (let i = 0; i < 250; i++) {
      signal.throwIfAborted();
      const node = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(el =>
        !el.matches(":disabled, [aria-disabled=true]") && !el.closest("[inert]") &&
        (!title || el.textContent?.trim().startsWith(title)));
      if (node) return node;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error("Missing demo control: " + (title ?? selector));
  }
  async function click(selector: string, title?: string) {
    const node = await find(selector, title);
    signal.throwIfAborted();
    node.click();
  }
  async function fill(selector: string, value: string) {
    const el = await find(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  async function connect(parent = "main") {
    await click(parent + " button[aria-haspopup=dialog].primary");
    if (scene !== "01b") await click("dialog[open] [aria-busy=false]");
  }
  if (scene.startsWith("/") || scene === "01a" || scene === "direct") return;
  if (Object.hasOwn(direct, scene)) {
    if (["10b", "10c", "10e"].includes(scene)) {
      await connect();
      if (scene !== "10e") {
        await find("#quote-desk [data-action-label]");
        fillExample();
        if (scene === "10c") await click("main button", "Create quote");
      }
    }
    return;
  }
  if (Object.hasOwn(receipt, scene)) {
    if (scene !== "09d") {
      const button = await find("main .accordion > button");
      if (button.getAttribute("aria-expanded") !== "true") button.click();
      const target = scene === "09e" ? await find("main table") : await find("main h2", "Verification");
      await new Promise(resolve => setTimeout(resolve, 360));
      if (!signal.aborted) window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top - 105, behavior: "instant" });
    }
    return;
  }
  if (Object.hasOwn(dealer, scene)) {
    if (scene === "05b") await click("main details summary");
    if (scene === "05a" || scene === "05b") return;
    await connect();
    if (["short", "denied", "no-line", "05c"].includes(scene)) return;
    await fill("#dealer-payout", secondDealer(scene) ? "25.0000000" : "25.2000000");
    if (scene === "decline" || scene === "decline-recorded") {
      await click("form button", "Decline");
      if (scene === "decline-recorded") await click("form button", "Sign decline");
    } else if (!["06a", "06c"].includes(scene)) {
      await click("form button", "Preview offer");
      if (scene === "recorded" || scene === "dealer-unknown") await click("form button", "Sign offer");
    }
    return;
  }
  if (scene.startsWith("direct-")) {
    if (scene !== "direct-faucet") {
      await click("#quote-desk [role=tab]:first-of-type");
      await find("#quote-desk [role=tab]:first-of-type[aria-selected=true]");
    }
    if (scene !== "direct-borrower") await connect("#quote-desk");
    return;
  }
  if (scene === "dealer") return click("#quote-desk [role=tab]:last-of-type");
  await connect("#quote-desk");
  if (Object.hasOwn(owner, scene)) {
    if (["07b", "07c", "over-limit", "declined", "none", "unknown", "mixed", "unavailable"].includes(scene)) {
      await click("#quote-desk button", "Compare offers");
      if (scene === "unknown") await click("#quote-desk button", "Select offer");
    }
    const expand: Record<string, string> = {
      "08b": "Transaction details", "09b": "Dealer balance observations", "09c": "Private off-chain comparison",
    };
    if (expand[scene]) {
      await find("#quote-desk [data-desk-card=end]:not([data-moving]) #request-action");
      const summary = await find("#quote-desk [data-desk-card=end] summary", expand[scene]);
      if (!summary.closest("details")?.open) summary.click();
    }
    return;
  }
  if (scene === "04c") await click(".connect[aria-expanded=false]");
  if (scene === "02b") await click("#quote-desk [data-paired] > :not([data-moving]) details summary");
  if (!["03a", "04a", "stale", "expired", "partial"].includes(scene)) return;
  const base = snapshot(borrower);
  const cap = ["stale", "expired"].includes(scene) ? amount(repaymentWindow(base, base.asOf + 600).minimum) : "10.0500000";
  await fill("#exit-payout", scene === "partial" ? "35" : "25.2000000");
  await fill("#exit-cap", scene === "partial" ? "15" : cap);
  if (scene !== "partial") await fill("#exit-fee", "0.5000000");
  if (scene === "04a") await click("#quote-desk form button[type=submit].primary");
}
