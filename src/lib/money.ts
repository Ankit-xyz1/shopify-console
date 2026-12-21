/**
 * Money is handled as integer paisa everywhere. Never do arithmetic on rupee floats.
 */
export type Paisa = number;

/** Parse rupees ("1237.6", 1237.6, "499") into integer paisa without float drift. */
export function toPaisa(rupees: number | string): Paisa {
  const s = typeof rupees === "number" ? rupees.toFixed(2) : String(rupees).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`Not a money amount: ${rupees}`);
  const neg = s.startsWith("-");
  const [whole, frac = ""] = s.replace("-", "").split(".");
  // round half-up on the third decimal, if any
  const frac3 = (frac + "000").slice(0, 3);
  let p = Number(whole) * 100 + Number(frac3.slice(0, 2));
  if (Number(frac3[2]) >= 5) p += 1;
  return neg ? -p : p;
}

/** 47920 -> "479.20" */
export function toRupeeString(p: Paisa): string {
  const neg = p < 0;
  const a = Math.abs(p);
  return `${neg ? "-" : ""}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

const grouped = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 259800 -> "₹2,598.00" (Indian digit grouping: ₹1,23,456.00) */
export function formatINR(p: Paisa): string {
  return `${p < 0 ? "-" : ""}₹${grouped.format(Math.abs(p) / 100)}`;
}

/** Value for the CSV `amount` column: "479.20", or "0". */
export function csvAmount(p: Paisa): string {
  return p === 0 ? "0" : toRupeeString(p);
}

/**
 * Split `total` paisa across `weights` in proportion, so that the parts always add up to
 * exactly `total` (largest-remainder method; ties go to the earlier index).
 */
export function allocate(total: Paisa, weights: number[]): Paisa[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total === 0) return weights.map(() => 0);
  const exact = weights.map(w => (total * w) / sum);
  const parts = exact.map(x => Math.floor(x));
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, r: x - Math.floor(x) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) parts[order[k].i] += 1;
  return parts;
}
