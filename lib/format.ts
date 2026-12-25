import { amount, UNIT } from "./terms.ts";

// Round for the two large display figures only. The signed and settled rows
// always use the full seven places, including one-stroop values.
export function headline(raw: string | bigint) {
  const value = BigInt(raw);
  const step = UNIT / 100n;
  const rounded = (value + step / 2n) / step * step;
  const [whole, fraction] = amount(rounded).split(".");
  return {
    approximate: value !== rounded,
    text: whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + fraction.slice(0, 2),
  };
}
