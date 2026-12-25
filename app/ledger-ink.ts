import { drawDot, grain, makeDotLight, smooth } from "./dot-light";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const cycle = 14_000;

// The SVG is the stencil. Sample its perimeter once to join the two passes
// of ink, including when a turn squeezes the stencil down to a single column.
export function stencil(paths: NodeListOf<SVGPathElement>) {
  const shape = new Path2D();
  const contours = Array.from(paths, path => {
    shape.addPath(new Path2D(path.getAttribute("d")!));
    const length = path.getTotalLength(), steps = Math.ceil(length * 8);
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      const point = path.getPointAtLength(length * i / steps);
      return { x: point.x - 12, y: point.y - 12 };
    });
    // Drop intermediate points on straight runs, retaining the curved corners.
    return points.filter((p, i) => {
      const a = points[i - 1], b = points[i + 1];
      return !a || !b || Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > .00001;
    });
  });
  return { shape, contours };
}

function stamp(mark: ReturnType<typeof stencil>, unit: number, x: number, y: number, time: number) {
  const phase = (time % cycle) / cycle * 2 * Math.PI - .68;
  const angle = phase - .14 * Math.sin(2 * phase) - .055 * Math.sin(phase);
  const c = Math.cos(angle), s = Math.sin(angle);
  const tilt = .19 + .055 * c;
  const sx = unit * c, skew = -unit * s * tilt;
  const dx = 1.8 * unit * s * Math.sign(c), dy = 1.8 * unit * tilt * Math.abs(c);
  function print(offset: number) {
    const path = new Path2D();
    path.addPath(mark.shape, new DOMMatrix([
      sx, skew, 0, unit, x + dx * offset - 12 * sx, y + dy * offset - 12 * (unit + skew),
    ]));
    return path;
  }
  const face = print(1), back = print(-1);
  const band = new Path2D(face);
  band.addPath(back);
  for (const points of mark.contours) {
    let a = x + sx * points[0].x, b = y + skew * points[0].x + unit * points[0].y;
    for (let i = 1; i < points.length; i++) {
      const p = points[i];
      const u = x + sx * p.x, v = y + skew * p.x + unit * p.y;
      // Keep the winding of the SVG so overlapping strips fill as one.
      if (((u - a) * dy - (v - b) * dx) * c > 0) {
        band.moveTo(a - dx, b - dy);
        band.lineTo(u - dx, v - dy);
        band.lineTo(u + dx, v + dy);
        band.lineTo(a + dx, b + dy);
        band.closePath();
      }
      a = u;
      b = v;
    }
  }
  return { face, back, band, facing: smooth(Math.abs(c) * 6) };
}

export function makeField(
  ctx: CanvasRenderingContext2D, mark: ReturnType<typeof stencil>,
  area: DOMRect, stage: DOMRect, copy: DOMRect, dark: boolean, dpr: number,
) {
  const { width, height } = area;
  const left = stage.left - area.left, top = stage.top - area.top, size = stage.width;
  const cx = left + size / 2, cy = top + size / 2;
  const stacked = stage.top >= copy.bottom;
  const spread = stacked ? Math.min(width * .85, 520) : Math.min(width * .48, 710);
  const pitch = Math.max(2, Math.round(Math.min(4, spread / 148) * dpr)) / dpr;
  const ink = dark ? "#d8dfe8" : "#102f55";

  // All three inks share the original slanted grid. Snapshot each once so
  // a turn only repaints the area covered by the U and the active cells.
  function screen(kind: "field" | "face" | "band") {
    const field = kind === "field";
    const copyBottom = copy.bottom - area.top;
    const focusX = stacked ? width / 2 : width - copy.left - spread / 2;
    const focusY = stacked ? copyBottom + (height - copyBottom) * .52 : height * .64;
    // The two mark textures tile. Only the background needs a full-size snapshot.
    const endX = field ? width / pitch : 64;
    const endY = field ? height / pitch : 64;
    ctx.canvas.width = Math.round(endX * pitch * dpr);
    ctx.canvas.height = Math.round(endY * pitch * dpr);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = ink;
    ctx.save();
    ctx.transform(1, 0, -.42, 1, 0, 0);
    for (let j = 0; j < endY; j++) {
      const y = pitch * (j + .5), down = y / height;
      for (let i = 0; i < endX; i++) {
        const x = pitch * (i + .5), across = x / width;
        const seed = grain(i, j);
        if (!field) {
          const dense = kind === "band";
          if (seed > (dense ? .96 : .82)) continue;
          drawDot(ctx, pitch, x, y, (dense ? .78 : .59) + .21 * seed);
          continue;
        }
        const run = grain(i >> 3, j);
        const focus = Math.exp(-3 * ((x - focusX) / spread) ** 2 - .65 * ((y - focusY) / (.18 * spread)) ** 2);
        const density = stacked
          ? .13 + smooth((y - copyBottom) / (height - copyBottom) * 1.42) * (.28 + .35 * across) + .23 * focus
          : .1 + (.22 + .59 * down) * across ** 2 + .22 * down ** 2 + .31 * focus;
        if (grain(j + 12, i) >= density * (.67 + .68 * run)) continue;
        const space = stacked ? smooth((y - copyBottom + 90) / 210) : smooth(Math.max(
          (x - copy.right + area.left + 190) / 400, (y - copyBottom + 95) / 260, (copy.top - area.top - y) / 240,
        ));
        const power = (.24 + .76 * space) * (.15 + .34 * density) * (.53 + .46 * seed + .47 * run);
        drawDot(ctx, pitch, x, y, clamp(power));
      }
    }
    ctx.restore();
    const pattern = ctx.createPattern(ctx.canvas, field ? "no-repeat" : "repeat");
    pattern?.setTransform(new DOMMatrix().scale(1 / dpr));
    return pattern;
  }
  const faceInk = screen("face"), bandInk = screen("band"), paper = screen("field");
  if (!faceInk || !bandInk || !paper) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const light = makeDotLight(ctx, area, pitch, dpr, dark);
  return {
    light: light.move,
    leave: light.leave,
    draw(time: number) {
      let x0 = left, x1 = left + size, y0 = top, y1 = top + size;
      for (const dot of light.dots.values()) {
        x0 = Math.min(x0, dot.x - pitch); x1 = Math.max(x1, dot.x + pitch);
        y0 = Math.min(y0, dot.y - pitch); y1 = Math.max(y1, dot.y + pitch);
      }
      const x = (Math.floor(x0 * dpr) - 2) / dpr, y = (Math.floor(y0 * dpr) - 2) / dpr;
      const w = (Math.ceil(x1 * dpr) + 2) / dpr - x, h = (Math.ceil(y1 * dpr) + 2) / dpr - y;
      ctx.clearRect(x, y, w, h);
      ctx.fillStyle = paper;
      ctx.fillRect(x, y, w, h);

      const { face, back, band, facing } = stamp(mark, size / 22, cx, cy, time);
      const dash = [pitch * .63, pitch * .6];
      ctx.setLineDash(dash);
      ctx.lineWidth = Math.max(.8, pitch * .27);
      ctx.strokeStyle = ink;
      ctx.fillStyle = bandInk;
      ctx.fill(band);
      ctx.globalAlpha = .42 * facing;
      ctx.stroke(back);
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = facing;
      ctx.fillStyle = ink;
      ctx.fill(face);
      ctx.setLineDash([]);
      ctx.lineWidth = pitch * 1.5;
      ctx.globalAlpha = .76 * facing;
      ctx.stroke(face);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = faceInk;
      ctx.globalAlpha = facing;
      ctx.fill(face);
      ctx.lineWidth = Math.max(.88, pitch * .28);
      ctx.setLineDash(dash);
      ctx.globalAlpha = .74 * facing;
      ctx.stroke(face);
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;

      if (time === 0) light.dots.clear();
      else light.paint(time);
    },
  };
}
