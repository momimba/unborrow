"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useEffect, useRef } from "react";
import { drawDot, grain, makeDotLight, smooth } from "./dot-light";
import { animateField } from "./field-motion";
import { newTab } from "./links";
import styles from "./footer.module.css";

export default function Footer() {
  // The desk can switch modes without leaving Home. Keep its footer in
  // the document so a shorter panel never clamps the current scroll.
  return useSelectedLayoutSegment() === null ? <HomeFooter /> : null;
}

const entryMs = 2200;
const settleMs = 600;
const beamWidth = 212;
const sweepWidth = 620;
const sweepMs = 6400;

// Align the quiet field to the existing SVG grid. Keep the links clear and
// leave plenty of contrast between the scattered ticks and the word itself.
function drawField(canvas: HTMLCanvasElement, word: SVGSVGElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const area = canvas.getBoundingClientRect(), box = word.getBoundingClientRect();
  const scale = box.width / word.viewBox.baseVal.width;
  if (!scale) return;
  const dpr = devicePixelRatio;
  canvas.width = Math.round(area.width * dpr);
  canvas.height = Math.round(area.height * dpr);
  const ox = box.left - area.left, oy = box.top - area.top;
  const step = 3.2 * scale * (matchMedia("(max-width: 700px)").matches ? 1.9 : 1);
  const dark = document.documentElement.dataset.theme === "dark";
  ctx.setTransform(dpr, 0, -.42 * dpr, dpr, 0, 0);
  ctx.fillStyle = dark ? "#d8dfe8" : "#102f55";
  const xStart = Math.floor(-ox / step), yStart = Math.floor(-oy / step);
  const xEnd = (area.width - ox) / step, yEnd = (area.height - oy) / step;
  for (let j = yStart; j < yEnd; j++) {
    const y = oy + step * (j + .5);
    const down = smooth(y / area.height);
    for (let i = xStart; i < xEnd; i++) {
      const x = ox + step * (i + .5);
      const run = grain(i >> 3, j);
      const density = (.12 + down * (.46 + .25 * x / area.width)) * (.67 + .68 * run);
      if (grain(j + 12, i) > density) continue;
      const power = down * (.08 + .21 * density) * (.55 + .52 * grain(i, j) + .43 * run);
      drawDot(ctx, step, x, y, power);
    }
  }

  const rest = ctx.createPattern(canvas, "no-repeat");
  if (!rest) return;
  const light = makeDotLight(ctx, area, step, dpr, dark, ox, oy);
  const restore = () => {
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = rest;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  };
  return {
    move: light.move,
    leave: light.leave,
    draw(now: number) {
      if (!light.dots.size) return;
      restore();
      light.paint(now);
    },
  };
}

function HomeFooter() {
  const field = useRef<HTMLCanvasElement>(null);
  const wordmark = useRef<SVGSVGElement>(null);
  const primary = useRef<SVGRectElement>(null);
  const secondary = useRef<SVGRectElement>(null);

  useEffect(() => {
    const canvas = field.current!, surface = wordmark.current!;
    const footer = surface.parentElement!;
    const left = primary.current!, right = secondary.current!;
    const width = surface.viewBox.baseVal.width;
    const center = width * .49;
    let desktop = false;
    let dots: ReturnType<typeof drawField>;
    let pointer: number | null = null, offset = 0, settled = false;

    function paint(elapsed: number, dt: number, moving: boolean) {
      if (!desktop) {
        // One broad pass through the existing dot mask. Wrap only after
        // the trailing edge (including the slant) has cleared the last W.
        const progress = (elapsed / sweepMs + .09) % 1;
        const x = moving ? progress * (width + sweepWidth + 48) - sweepWidth - 24 : center - sweepWidth / 2;
        left.setAttribute("x", String(x));
        return;
      }

      if (!elapsed) return;
      const t = Math.min(1, elapsed / entryMs);
      const converge = smooth(t);
      const idle = Math.max(0, elapsed - entryMs);
      const drift = Math.sin(idle * 2 * Math.PI / 16800) * width * .455;
      const position = center + drift;
      // The clock keeps running under the pointer. Ease only the light's offset.
      const influence = .08 * converge + .87 * Math.min(1, idle / 720);
      const target = pointer === null ? 0 : (pointer - position) * influence;
      offset += (target - offset) * (1 - Math.exp(-dt / (pointer === null ? 280 : 145)));

      const first = position - (center + 16) * (1 - converge) + offset;
      left.setAttribute("x", String(first - beamWidth / 2));
      if (!settled) {
        const second = center + (width - center + 16) * (1 - converge) + offset;
        right.setAttribute("x", String(second - beamWidth / 2));
        right.setAttribute("opacity", String(Math.min(1, (1 - t) * 7)));
        left.setAttribute("opacity", String(1 - .24 * smooth(idle / settleMs)));
        settled = idle >= settleMs;
      }
      dots?.draw(elapsed);
    }
    function release() {
      pointer = null;
      dots?.leave();
    }
    const loop = animateField(canvas, [surface], {
      rebuild(moving, finePointer) {
        dots = drawField(canvas, surface);
        desktop = finePointer && moving;
        settled = false;
        left.setAttribute("x", String(-beamWidth));
        left.setAttribute("width", String(desktop ? beamWidth : sweepWidth));
        left.setAttribute("opacity", desktop ? ".76" : "1");
        right.setAttribute("opacity", "0");
      },
      paint, leave: release,
    });
    function follow(event: PointerEvent) {
      const time = loop.pointerTime(event);
      if (time === null) return;
      const bounds = surface.getBoundingClientRect();
      pointer = (event.clientX - bounds.left) * width / bounds.width;
      const area = footer.getBoundingClientRect();
      dots?.move(event.clientX - area.left, event.clientY - area.top, time);
    }
    footer.addEventListener("pointermove", follow);
    footer.addEventListener("pointerleave", release);
    return () => {
      loop.dispose();
      footer.removeEventListener("pointermove", follow);
      footer.removeEventListener("pointerleave", release);
    };
  }, []);

  return <footer className={styles.footer}>
    <canvas className={styles.field} ref={field} aria-hidden="true" />
    <div className={styles.utilities}>
      <a href="https://stellar.org/" {...newTab}>
        <span className={styles.stellar} role="img" aria-label="Stellar" />
      </a>
      <Link href="/proofs" prefetch={false}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 21H5.75A1.75 1.75 0 0 1 4 19.25V4.75C4 3.78 4.78 3 5.75 3H14l5 5v3" />
          <path d="M8 8h4m-4 4h6m-2 5.5 3 3 6-7" />
        </svg>
        Proofs
      </Link>
      <a href="https://github.com/momimba/unborrow" {...newTab}>
        {/* GitHub Octicons, mark-github-16 from https://github.com/primer/octicons */}
        <svg width="19" height="19" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
        </svg>
        GitHub
      </a>
    </div>
    <svg ref={wordmark} className={styles.wordmark} role="img" aria-label="Unborrow"
      viewBox="0 0 1106 138" width="1106" height="138" focusable="false">
      <defs>
        {/* Only the dots are painted. The original type provides the clipping contour. */}
        <clipPath id="footer-type">
          <text x="-3" y="130" fontSize="200" fontWeight="500" letterSpacing="-.035em"
            textLength="1104" lengthAdjust="spacingAndGlyphs">UNBORROW</text>
        </clipPath>
        <pattern id="footer-ink" patternUnits="userSpaceOnUse" width="6.4" height="6.4">
          <path d="M2.14 .32l-1.08 2.56 M5.3 .42l-1 2.36 M2.08 3.64l-.96 2.3 M5.34 3.52l-1.08 2.56"
            fill="none" stroke="white" strokeWidth="1.42" />
        </pattern>
        <pattern id="footer-ink-small" href="#footer-ink" patternTransform="scale(1.9)" />
        <mask id="footer-dots" maskUnits="userSpaceOnUse" x="0" y="0" width="1106" height="138">
          <rect width="1106" height="138" fill="url(#footer-ink)" className={styles.fine} />
          <rect width="1106" height="138" fill="url(#footer-ink-small)" className={styles.coarse} />
        </mask>
        <linearGradient id="footer-face" x2="0" y2="1">
          <stop stopColor="var(--face-top)" />
          <stop offset="1" stopColor="var(--face-bottom)" />
        </linearGradient>
        <linearGradient id="footer-accent" x2="0" y2="1">
          <stop stopColor="var(--accent)" stopOpacity="var(--light-top, .16)" />
          <stop offset=".5" stopColor="var(--accent)" stopOpacity="var(--light-mid, .44)" />
          <stop offset="1" stopColor="var(--accent)" />
        </linearGradient>
        <linearGradient id="footer-light">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".18" stopColor="white" stopOpacity=".14" />
          <stop offset=".5" stopColor="white" />
          <stop offset=".82" stopColor="white" stopOpacity=".14" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="footer-pass" maskUnits="userSpaceOnUse" x="0" y="0" width="1106" height="138">
          <g transform="translate(22 0) skewX(-12)" fill="url(#footer-light)">
            <rect ref={primary} x={-beamWidth} width={beamWidth} height="138" />
            <rect ref={secondary} x="1106" width={beamWidth} height="138" />
          </g>
        </mask>
      </defs>
      <g clipPath="url(#footer-type)" aria-hidden="true">
        <g mask="url(#footer-dots)">
          <rect className={styles.face} width="1106" height="138" fill="url(#footer-face)" />
          <rect className={styles.engraving} width="1106" height="138"
            fill="url(#footer-accent)" mask="url(#footer-pass)" />
        </g>
      </g>
    </svg>
  </footer>;
}
