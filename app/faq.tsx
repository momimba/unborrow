"use client";

import { useState } from "react";
import styles from "./faq.module.css";

const questions = [
  {
    question: "Why can't I repay using my own collateral?",
    answer: "Blend requires your position to stay sufficiently collateralized, so withdrawing enough XLM upfront to repay your debt may be blocked. With Unborrow, your chosen dealer supplies the USDC to close the loan in one atomic transaction — you still need XLM for network fees.",
  },
  {
    question: "How does the dealer get paid?",
    answer: "Dealers quote a fixed XLM collateral payout in exchange for repaying your USDC debt. You choose the offer before signing, the Guard transfers that exact payout on settlement, and your remaining collateral stays in Blend.",
  },
  {
    question: "How does Unborrow differ from a flash loan?",
    answer: "Pool flash loans depend on pool status and available liquidity. Unborrow uses external dealer liquidity instead, with the collateral payout fixed before signing. In a separate Testnet experiment, a restricted Blend pool (On Ice) rejected its own flash loan route, while a dealer-funded close succeeded.",
  },
  {
    question: "Does Unborrow hold my funds?",
    answer: "No. The non-custodial Soroban Guard enforces the agreed payout, repayment cap, and zero remaining debt in one atomic settlement. If any check fails, the entire transaction reverts and your debt and collateral remain unchanged, though a network fee may still apply.",
  },
  {
    question: "Which markets and networks are supported today?",
    answer: "Unborrow supports eligible Blend V2.1 positions on Stellar Testnet. Try the wallet-free Sandbox or connect a funded Testnet wallet in the Quote Desk. Legacy V2 and On Ice experiments remain available as historical proofs. Mainnet is not live yet.",
  },
];

const dots = [2, 5, 8, 11, 14, 17, 20, 23, 26];

function DotToggle() {
  return <svg className={styles.mark} aria-hidden="true" width="20" height="20" viewBox="0 0 28 28" fill="currentColor">
    {dots.map(x => <circle key={x} cx={x} cy="14" r="1.15" />)}
    <g>{dots.map(y => y !== 14 && <circle key={y} cx="14" cy={y} r="1.15" />)}</g>
  </svg>;
}

export default function Faq() {
  const [active, setActive] = useState<number | null>(null);
  return <section id="faq" className={styles.faq} aria-labelledby="faq-title">
    <h2 id="faq-title" tabIndex={-1}>FAQ</h2>
    <div>
      {questions.map(({ question, answer }, index) => {
        const open = active === index;
        const id = "faq-answer-" + index;
        return <div key={question} className={styles.item}>
          <h3>
            <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setActive(open ? null : index)}>
              <span>{question}</span>
              <DotToggle />
            </button>
          </h3>
          <div id={id} className="fold" aria-hidden={!open} inert={!open}>
            <div><p>{answer}</p></div>
          </div>
        </div>;
      })}
    </div>
  </section>;
}
