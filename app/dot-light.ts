type Dot = { x: number; y: number; start: number; last: number; strength: number; seed: number };
type Sample = { x: number; y: number; time: number; speed: number };

export function grain(col: number, row: number) {
  const n = Math.imul(col, 0x165667b1) + Math.imul(row, 0x27d4eb2f);
  const mix = Math.imul(n ^ (n >>> 13), 0x4bf19f61);
  return ((mix ^ (mix >>> 16)) >>> 0) / 0x100000000;
}

export function smooth(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

// The canvas has a -.42 horizontal shear. Undo it for each mark's center
// so the strokes lean but the rows and columns stay aligned.
export function drawDot(
  ctx: CanvasRenderingContext2D, step: number, x: number, y: number, power: number, size = power,
) {
  const w = step * (.22 + .21 * size), h = step * (.4 + .44 * size);
  ctx.globalAlpha = power;
  ctx.fillRect(x + .42 * y - w / 2, y - h / 2, w, h);
}

export function makeDotLight(
  ctx: CanvasRenderingContext2D, area: DOMRect, step: number, dpr: number,
  dark: boolean, ox = 0, oy = 0,
) {
  const xStart = Math.floor(-ox / step), yStart = Math.floor(-oy / step);
  const xEnd = (area.width - ox) / step, yEnd = (area.height - oy) / step;
  const dots = new Map<number, Dot>();
  const stride = Math.ceil(xEnd) - xStart;
  let last: Sample | undefined;

  // The field already has plenty of silver at the lower right. Ease into
  // a quieter steel there, using the same slant as the drawing transform.
  let ink: string | CanvasGradient = "#145af4";
  if (dark) {
    const { width, height } = area;
    ink = ctx.createLinearGradient(.65 * width + .42 * .42 * height, .42 * height, width + .42 * height, height);
    ink.addColorStop(0, "#96caff");
    ink.addColorStop(1, "#82a4c4");
  }

  function light(px: number, py: number, radius: number, now: number) {
    const fromX = Math.max(xStart, Math.floor((px - ox - radius) / step));
    const fromY = Math.max(yStart, Math.floor((py - oy - radius) / step));
    const toX = Math.min(xEnd, (px - ox + radius) / step);
    const toY = Math.min(yEnd, (py - oy + radius) / step);
    for (let j = fromY; j < toY; j++) {
      const y = oy + (j + .5) * step;
      const dy = (y - py) ** 2;
      for (let i = fromX; i < toX; i++) {
        const x = ox + (i + .5) * step;
        const distance2 = (x - px) ** 2 + dy;
        if (distance2 >= radius * radius || grain(j, i) < .16) continue;
        const seed = grain(i + 103, j);
        const strength = Math.min(1, 1.18 - Math.sqrt(distance2) * 1.51 / radius + (seed - .5) * .8);
        if (strength < .07) continue;
        const key = i + stride * j;
        const dot = dots.get(key);
        if (dot && now - dot.last < 240) {
          dot.strength = Math.max(strength, dot.strength * Math.exp((dot.last - now) / 125));
          dot.last = now;
        } else {
          dots.set(key, { x, y, seed, strength, start: now, last: now });
        }
      }
    }
  }

  return {
    dots,
    move(px: number, py: number, now: number) {
      // Measure CSS pixels per millisecond, independent of DPR and mouse polling rate.
      // A sweep opens up quickly and settles a little more gently as the hand slows.
      const prev = last && now - last.time < 120 ? last : undefined;
      const dt = prev ? Math.max(1, now - prev.time) : 1;
      const dx = px - (prev?.x ?? px), dy = py - (prev?.y ?? py);
      const distance = Math.hypot(dx, dy);
      const instant = distance / dt, prior = prev?.speed ?? 0;
      const ease = 1 - Math.exp(-dt / (instant > prior ? 38 : 76));
      const speed = Math.min(2.2, prior + (instant - prior) * ease);
      last = { x: px, y: py, time: now, speed };
      if (prev && !distance) return;
      const radius = 26 + 90 * smooth((speed - .04) / 1.72);
      // Bridge sparse events on fast flicks, without adding any moving particles.
      const steps = Math.max(1, Math.min(5, Math.ceil(distance / (.55 * radius))));
      for (let i = 0; i < steps; i++) {
        light(px - dx * i / steps, py - dy * i / steps, radius, now);
      }
    },
    leave() { last = undefined; },
    paint(now: number) {
      if (!dots.size) return;
      ctx.save();
      ctx.setTransform(dpr, 0, -.42 * dpr, dpr, 0, 0);
      ctx.fillStyle = ink;
      for (const [key, dot] of dots) {
        // Pointer events can be newer than the current frame timestamp.
        const age = Math.max(0, now - dot.last);
        const lifetime = 440 + dot.seed * 285;
        if (age >= lifetime) { dots.delete(key); continue; }
        const rise = smooth((now - dot.start + 18) / (48 + dot.seed * 68));
        const fade = smooth(1 - age / lifetime);
        const power = rise * fade * fade * dot.strength * (.48 + .45 * dot.seed);
        if (power < .008) continue;
        drawDot(ctx, step, dot.x, dot.y, power, .35 + .65 * power);
      }
      ctx.restore();
    },
  };
}
