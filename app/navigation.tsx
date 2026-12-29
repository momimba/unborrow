"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Indicator } from "./primitives";
import { HeaderWallet, WalletProvider } from "./wallet-ui";

type NavigationProps = { active?: number };

const deskHref = "/#quote-desk";
const faqHref = "/#faq";
type HomeHref = typeof deskHref | typeof faqHref;
const OpenSection = createContext<(href: HomeHref) => void>(() => {});
export function useOpenDesk() {
  const open = useContext(OpenSection);
  return () => open(deskHref);
}

function atPageEnd() {
  return window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
}

// Keep native fragment navigation, scroll restoration and scrollIntoView on
// the same offsets, including when the mobile layout changes the top margin.
function atAnchor(element: HTMLElement) {
  const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) +
    parseFloat(getComputedStyle(element).scrollMarginTop);
  const gap = element.getBoundingClientRect().top - top;
  // A short final section can reach the end of the page before the top offset.
  return Math.abs(gap) < 1 || (gap > 0 && atPageEnd());
}

function Navigation({ active, close }: NavigationProps & { close?: () => void }) {
  const open = useContext(OpenSection);
  const pages = [
    ["Sandbox", "/sandbox"],
    ["Quote Desk", deskHref],
    ["Proofs", "/proofs"],
    ["FAQ", faqHref],
  ];
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = nav.current;
    const link = bar?.querySelector<HTMLElement>("a[aria-current]");
    if (close || !bar || !link || active === undefined) return;
    // The shared indicator moves in equal steps, but the links now fit their labels.
    const align = () => {
      const bounds = bar.getBoundingClientRect();
      const { left, width } = link.getBoundingClientRect();
      const step = bounds.width / pages.length;
      bar.style.setProperty("--nav-offset", (left - bounds.left + width / 2 - (active + .5) * step) + "px");
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(link);
    return () => observer.disconnect();
  }, [active, close, pages.length]);
  return <nav ref={nav} aria-label={close ? "Mobile" : "Main"} className={close ? undefined : "desktop-nav"}>
    {!close && active !== undefined && <Indicator index={active} />}
    {pages.map(([name, href], i) => <Link prefetch={false} key={href} href={href} aria-current={active === i ? "page" : undefined}
      onNavigate={event => {
        close?.();
        if (href === deskHref || href === faqHref) {
          event.preventDefault();
          open(href);
        }
      }}>{name}</Link>)}
  </nav>;
}

function HeaderActions(props: NavigationProps) {
  const [compact, setCompact] = useState(false);
  const panel = useRef<HTMLDialogElement>(null);
  const theme = useThemeChoice();
  const close = () => panel.current?.close();
  useLayoutEffect(() => {
    const mobile = matchMedia("(max-width: 860px)");
    function sync() {
      if (!mobile.matches) panel.current?.close();
      setCompact(mobile.matches);
    }
    sync();
    mobile.addEventListener("change", sync);
    return () => mobile.removeEventListener("change", sync);
  }, []);

  return <div className="header-actions">
    <span className="network">Testnet</span>
    {!compact && <ThemeToggle {...theme} />}
    <HeaderWallet />
    <button className="mobile-menu" type="button" aria-label="Menu" aria-haspopup="dialog"
      onClick={() => panel.current?.showModal()}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <path d="M2.5 4.5h15M2.5 10h15M2.5 15.5h15" />
      </svg>
    </button>
    {compact && <dialog ref={panel} aria-label="Menu" className="menu-panel"
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <button type="button" aria-label="Close" onClick={close}>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M4.5 4.5l11 11m0-11-11 11" />
        </svg>
      </button>
      <div className="menu-content">
        <Navigation {...props} close={close} />
        <ThemeToggle {...theme} />
      </div>
    </dialog>}
  </div>;
}

type ThemeChange = { theme: "light" | "dark"; transition?: ViewTransition };

function canRevealTheme() {
  return !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches &&
    typeof document.startViewTransition === "function" && typeof CSS.registerProperty === "function" &&
    CSS.supports("selector(::view-transition-new(root))") && CSS.supports("clip-path", "circle(0px at 0px 0px)");
}

// While the root is captured, some engines hit-test the page as <html>. Keep
// only the toggle's original hit area active, respecting the dialog's focus trap.
function keepToggleInteractive(button: HTMLButtonElement, box: DOMRect) {
  const root = document.documentElement;
  const events = new AbortController();
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (fine && button.matches(":hover")) button.setAttribute("data-hover", "");
  function handle(event: MouseEvent) {
    if (event.target !== root || (document.querySelector("dialog[open]") && !button.closest("dialog[open]"))) return;
    const inside = event.clientX >= box.left && event.clientX < box.right &&
      event.clientY >= box.top && event.clientY < box.bottom;
    if (fine && event.type === "mousemove") button.toggleAttribute("data-hover", inside);
    if (!inside) return;
    if (event.type === "pointerdown" && event instanceof PointerEvent && event.button === 0) {
      event.preventDefault();
      // The press can outlast the snapshot. Deliver its release to the button.
      button.setPointerCapture(event.pointerId);
    }
    if (event.type === "click") button.click();
  }
  for (const type of ["mousemove", "pointerdown", "click"] as const) {
    root.addEventListener(type, handle, { signal: events.signal });
  }
  return events;
}

function useThemeChoice() {
  const [dark, setDark] = useState(true);
  const active = useRef<ThemeChange | null>(null);
  const releaseHover = useRef<(() => void) | null>(null);

  // CSS already shows the right icon before hydration. Sync its accessible name without animating.
  useLayoutEffect(() => { setDark(document.documentElement.dataset.theme === "dark"); }, []);

  async function toggle({ currentTarget }: React.MouseEvent<HTMLButtonElement>) {
    const root = document.documentElement;
    // A second click can arrive before the first snapshot's update callback.
    const previous = active.current;
    const next = (previous?.theme ?? root.dataset.theme) === "dark" ? "light" : "dark";
    const change: ThemeChange = { theme: next };
    active.current = change;
    releaseHover.current?.();
    previous?.transition?.skipTransition();
    try {
      document.cookie = `cq_theme=${next}; Path=/; SameSite=Lax; Max-Age=31536000`;
    } catch { /* The current page still works when cookies are blocked. */ }

    function apply(mode: "reveal" | "instant") {
      if (active.current !== change) return;
      root.dataset.switching = mode;
      root.dataset.theme = next;
      setDark(next === "dark");
    }

    if (!previous && canRevealTheme()) {
      const box = currentTarget.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      root.dataset.switching = "capture";
      root.style.setProperty("--theme-origin", `${x}px ${y}px`);
      root.style.setProperty("--theme-radius", `${Math.ceil(radius)}px`);
      const events = keepToggleInteractive(currentTarget, box);
      try {
        const transition = document.startViewTransition(() => apply("reveal"));
        change.transition = transition;
        await Promise.all([transition.ready, transition.finished]);
      } catch {
        // A skipped or failed capture may still invoke its callback later.
      } finally {
        events.abort();
      }
    }

    if (active.current !== change) return;
    if (root.dataset.theme !== next) {
      apply("instant");
      // Resolve the new palette with hover transitions disabled before restoring them.
      void root.offsetWidth;
    }
    active.current = null;
    delete root.dataset.switching;
    root.style.removeProperty("--theme-origin");
    root.style.removeProperty("--theme-radius");

    // WebKit can take ~200ms to restore :hover under a stationary pointer.
    if (currentTarget.hasAttribute("data-hover")) {
      const release = () => {
        clearTimeout(timer);
        window.removeEventListener("pointermove", release);
        releaseHover.current = null;
        if (!active.current) currentTarget.removeAttribute("data-hover");
      };
      const timer = setTimeout(release, 250);
      releaseHover.current = release;
      window.addEventListener("pointermove", release);
    }
  }

  return { dark, toggle };
}

function ThemeToggle({ dark, toggle }: ReturnType<typeof useThemeChoice>) {
  return <button type="button" className="theme-toggle" onClick={toggle}
    aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}>
    <svg className="moon" aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15.9 10.1A7.1 7.1 0 0 1 7.9 2.1a7 7 0 1 0 8 8Z" />
    </svg>
    <svg className="sun" aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="9" r="3.3" />
      <path d="M9 1v2m0 12v2M1 9h2m12 0h2M3.35 3.35l1.4 1.4m8.5 8.5 1.4 1.4M3.35 14.65l1.4-1.4m8.5-8.5 1.4-1.4" />
    </svg>
  </button>;
}

function Header({ path, navigating }: { path: string; navigating: boolean }) {
  const [hidden, setHidden] = useState(false);
  const [homeIndex, setHomeIndex] = useState<number>();
  const active = path === "/" ? homeIndex : path === "/sandbox" ? 0 : path.startsWith("/quote/") || path.startsWith("/request/") ? 1 :
    path === "/proofs" || path.startsWith("/proofs/") ? 2 : undefined;

  useEffect(() => {
    let last = window.scrollY, distance = 0;
    function onScroll() {
      const y = Math.max(0, window.scrollY);
      const delta = y - last;
      last = y;
      const desk = path === "/" ? document.getElementById("quote-desk") : null;
      const faq = path === "/" ? document.getElementById("faq") : null;
      const threshold = innerHeight * .42;
      const section = faq && (faq.getBoundingClientRect().top <= threshold || atPageEnd()) ? faq :
        desk && desk.getBoundingClientRect().top <= threshold ? desk : null;
      setHomeIndex(section ? section === faq ? 3 : 1 : undefined);
      // Accumulate small trackpad events, but discard them on a reversal.
      if (distance * delta < 0) distance = 0;
      distance += delta;
      if (navigating || y < 48 || distance < -6 || distance > 8) {
        // Back/Forward can restore the fragment in a single scroll event.
        const restored = section && location.hash === "#" + section.id && atAnchor(section);
        setHidden(!navigating && !restored && y >= 48 && distance > 8);
        distance = 0;
      }
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [path, navigating]);

  return <header className="site-header" data-hidden={hidden}>
    <div className="site-bar">
      <Link prefetch={false} className="wordmark" href="/" aria-label="Unborrow">
        <img src="/icon.svg" width="20" height="20" alt="" style={{ padding: "1.5px" }} />
        <span>Unborrow</span>
      </Link>
      <Navigation active={active} />
      <HeaderActions active={active} />
    </div>
  </header>;
}

export default function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [destination, setDestination] = useState<HomeHref>();

  function openSection(href: HomeHref) {
    // The standalone desk can switch to Marketplace in place. In that case
    // there is no Home hero to wait for above the already mounted heading.
    const standalone = document.querySelector<HTMLElement>("#quote-desk[data-standalone=true] #desk-title");
    if (href === deskHref && path === "/" && standalone) {
      standalone.focus({ preventScroll: true });
      standalone.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      return;
    }
    // Let the browser restore previous entries. Re-activating the current
    // fragment still scrolls, without adding a duplicate history entry.
    if (path !== "/" || standalone) router.push(href, { scroll: false });
    else if (location.search || location.hash !== href.slice(1)) history.pushState(null, "", href);
    setDestination(href);
  }

  useLayoutEffect(() => {
    if (!destination) return;
    const stop = () => setDestination(undefined);
    const events = new AbortController();
    const { signal } = events;
    window.addEventListener("popstate", stop, { signal });
    for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) {
      window.addEventListener(type, stop, { passive: true, signal });
    }
    if (path !== "/") return () => events.abort();

    // The legacy desk has the same fragment. Wait for the Home layout,
    // including the hero above it, before measuring the destination.
    const main = document.getElementById("main")!;
    const mounted = new MutationObserver(settle);
    function settle() {
      const heading = main.querySelector<HTMLElement>(destination === faqHref ? "#faq-title" : "#overview ~ #quote-desk #desk-title");
      if (!heading?.getClientRects().length) return;
      mounted.disconnect();
      heading.focus({ preventScroll: true });
      if (matchMedia("(prefers-reduced-motion: reduce)").matches || atAnchor(heading)) {
        heading.scrollIntoView({ block: "start", behavior: "instant" });
        stop();
        return;
      }
      // The final scroll event can land a frame before scrollend. Restore
      // ordinary header behavior immediately for the next scroll gesture.
      document.addEventListener("scroll", () => { if (atAnchor(heading)) stop(); }, { signal });
      window.addEventListener("scrollend", stop, { signal });
      heading.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    mounted.observe(main, { childList: true, subtree: true });
    settle();
    return () => { mounted.disconnect(); events.abort(); };
  }, [destination, path]);

  return <WalletProvider>
    <OpenSection.Provider value={openSection}>
      <Header path={path} navigating={!!destination} />
      <main id="main" data-scrolling-to={destination}>{children}</main>
    </OpenSection.Provider>
  </WalletProvider>;
}
