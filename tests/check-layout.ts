import { expect, type Page } from "@playwright/test";
import { join } from "node:path";

const root = process.env.CLOSE_QUOTE_SCREENSHOT_DIR ?? ".local/run1/qa/";

export async function capture(page: Page, scene: string, group = process.env.CLOSE_QUOTE_PUBLIC_URL ? "public" : "local") {
  await page.evaluate(() => document.fonts.ready);
  const width = page.viewportSize()!.width;
  if (root) await page.screenshot({ path: join(root, group, width + "-" + scene + ".png"),
    fullPage: true, animations: "disabled" });
  await checkLayout(page, scene);
}

export async function checkLayout(page: Page, scene: string) {
  const width = page.viewportSize()!.width;
  const errors = await page.evaluate(() => {
    const issues: string[] = [];
    const size = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > size) issues.push("horizontal scroll");
    function overflows(element: HTMLElement) {
      if (!element.clientWidth || element.scrollWidth <= element.clientWidth + 1) return false;
      // Traveling highlights can extend past their masks. Keep viewport and
      // bounding-box checks intact, then remeasure content without empty overlays.
      if (element.closest('[aria-hidden="true"]')?.textContent === "") return false;
      // The stationary Sandbox link wraps its moving button face.
      const layer = element.querySelector<HTMLElement>(':scope > [aria-hidden="true"], :scope > .button > [aria-hidden="true"]');
      if (!layer || layer.textContent || getComputedStyle(layer).position !== "absolute") return true;
      const display = layer.style.display;
      layer.style.display = "none";
      const clipped = element.scrollWidth > element.clientWidth + 1;
      layer.style.display = display;
      return clipped;
    }
    for (const element of document.querySelectorAll<HTMLElement>("header, nav a, main *, footer")) {
      if (element.closest("svg") || element.closest("details:not([open])") && !element.closest("summary")) continue;
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const name = element.tagName + "." + element.className;
      if (box.left < -1 || box.right > size + 1) issues.push(name + " outside viewport");
      if (overflows(element)) issues.push(name + " width");
      if (element.matches("textarea,button,dd,code,.explorer,.digits,.raw,.amount,[role=status]") &&
        element.clientHeight && element.scrollHeight > element.clientHeight + 1) issues.push(name + " height");
      if (element.matches("code,dd,.explorer,.digits")) {
        const parent = element.closest(".sheet")?.getBoundingClientRect();
        if (parent && (box.left < parent.left || box.right > parent.right)) issues.push(name + " clipped");
        if (getComputedStyle(element).textOverflow === "ellipsis") issues.push(name + " truncated");
      }
    }
    return issues;
  });
  expect.soft(errors, scene + " at " + width + "px").toEqual([]);
}
