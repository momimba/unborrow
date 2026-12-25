// Both dot fields use time spent on screen, including for pointer trails.
// Rebuilding a backing store must paint it even if no frame is scheduled.
export function animateField(canvas: HTMLCanvasElement, bounds: Element[], handlers: {
  rebuild: (moving: boolean, finePointer: boolean) => void;
  paint: (elapsed: number, delta: number, moving: boolean) => void;
  leave: () => void;
}) {
  const motion = matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)");
  const fine = matchMedia("(hover: hover) and (pointer: fine)");
  const display = window.screen instanceof EventTarget ? window.screen : undefined;
  // Polling .matches in a frame can consume the change before Chromium
  // dispatches it. Apply each preference together with its settled repaint.
  let moving = motion.matches, finePointer = fine.matches;
  let resolution: MediaQueryList | undefined;
  let visible = false, lost = false, frame = 0, elapsed = 0;
  let previous: number | undefined;
  const running = () => visible && !lost && !document.hidden && moving;
  const delta = (now: number) => previous === undefined ? 0 : Math.min(80, Math.max(0, now - previous));

  function tick(now: number) {
    if (!running()) return;
    const dt = delta(now);
    previous = now;
    elapsed += dt;
    handlers.paint(elapsed, dt, true);
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    previous = undefined;
    if (running()) frame = requestAnimationFrame(tick);
    else handlers.leave();
  }
  function redraw() {
    if (lost || !canvas.clientWidth || !canvas.clientHeight) return;
    if (!resolution?.matches) {
      resolution?.removeEventListener("change", redraw);
      resolution = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      resolution.addEventListener("change", redraw);
    }
    handlers.rebuild(moving, finePointer);
    handlers.paint(elapsed, 0, moving);
  }
  function reset() {
    handlers.leave();
    redraw();
    sync();
  }
  function changeMotion(event: MediaQueryListEvent) {
    moving = event.matches;
    reset();
  }
  function changePointer(event: MediaQueryListEvent) {
    finePointer = event.matches;
    reset();
  }
  function contextLost() {
    lost = true;
    canvas.removeAttribute("data-ready");
    sync();
  }
  function contextRestored() {
    lost = false;
    reset();
  }
  const size = new ResizeObserver(redraw);
  const theme = new MutationObserver(redraw);
  const view = new IntersectionObserver(entries => {
    // At a shared edge isIntersecting can be true with zero visible pixels.
    visible = entries[entries.length - 1].intersectionRatio >= .001;
    sync();
  }, { threshold: .001 });
  size.observe(canvas);
  bounds.forEach(element => size.observe(element));
  theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  view.observe(canvas);
  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", changeMotion);
  fine.addEventListener("change", changePointer);
  display?.addEventListener("change", redraw);
  canvas.addEventListener("contextlost", contextLost);
  canvas.addEventListener("contextrestored", contextRestored);
  return {
    pointerTime(event: PointerEvent) {
      return running() && finePointer && event.pointerType !== "touch" ?
        elapsed + delta(event.timeStamp) : null;
    },
    dispose() {
      cancelAnimationFrame(frame);
      size.disconnect();
      theme.disconnect();
      view.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", changeMotion);
      fine.removeEventListener("change", changePointer);
      display?.removeEventListener("change", redraw);
      resolution?.removeEventListener("change", redraw);
      canvas.removeEventListener("contextlost", contextLost);
      canvas.removeEventListener("contextrestored", contextRestored);
    },
  };
}
