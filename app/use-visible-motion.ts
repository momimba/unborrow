import { useEffect, useLayoutEffect, useRef } from "react";

// A change of motion preference can stop a recorded step, but must never
// replay it or advance it. Only a new step can start a new animation.
export function useReplayMotion(step: string) {
  const ref = useVisibleMotion<HTMLElement>();
  useLayoutEffect(() => {
    const node = ref.current!;
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    node.toggleAttribute("data-animate", motion.matches);
    if (!motion.matches) return;
    const stop = () => node.removeAttribute("data-animate");
    motion.addEventListener("change", stop, { once: true });
    return () => motion.removeEventListener("change", stop);
  }, [ref, step]);
  return ref;
}

// Keep the CSS timeline (including its current phase) local to the visible
// surface. No per-frame React updates or timers while the page is hidden.
export function useVisibleMotion<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current!;
    let visible = false;
    const update = () => node.toggleAttribute("data-in-view", visible && !document.hidden);
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].intersectionRatio > 0;
      update();
    }, { threshold: .001 });
    observer.observe(node);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return ref;
}
