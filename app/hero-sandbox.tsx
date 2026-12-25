"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import styles from "./home.module.css";

export default function HeroSandbox() {
  const link = useRef<HTMLAnchorElement>(null);
  // Touch can defer :active until release and synthesize a sticky :hover on hybrid devices.
  const [pointer, setPointer] = useState<"hover" | "touch">();
  const clear = () => setPointer(undefined);

  useEffect(() => {
    const target = link.current!;
    let inView = false;
    function sync() {
      target.toggleAttribute("data-running", inView && !document.hidden);
    }
    const observer = new IntersectionObserver(entries => {
      inView = entries[entries.length - 1].isIntersecting;
      sync();
    });
    observer.observe(target);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return <Link ref={link} prefetch={false} className={styles.sandbox} href="/sandbox"
    data-pointer={pointer}
    onPointerEnter={e => { if (e.pointerType !== "touch") setPointer("hover"); }}
    onPointerDown={e => { if (e.pointerType === "touch") setPointer("touch"); }}
    onPointerUp={e => { if (e.pointerType === "touch") clear(); }}
    onPointerCancel={clear} onPointerLeave={clear}>
    <span className={"button primary " + styles.sandboxFace}>
      Try Sandbox
      <span aria-hidden="true" className={styles.reflections}>
        <span className={styles.sheen} />
        <span className={styles.rimLight}><span /></span>
        <i /><i /><i /><i /><i /><i />
      </span>
    </span>
  </Link>;
}
