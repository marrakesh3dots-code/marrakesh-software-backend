/** Pure bill arithmetic. Every amount is integer paise and rates are integer basis points, so nothing drifts. */
export type TaxRule = { name: string; sac?: string; rate: number; inclusive: boolean };
export type CalcLine = { unitPrice: number; qty: number; discount: number; tax: TaxRule | null };
export type CalcInput = { lines: CalcLine[]; billDiscount: number; loyaltyDiscount: number; presentation: 'CGST_SGST' | 'IGST' | 'SINGLE'; roundToRupee: boolean };

export const percentOf = (amount: number, percent: number) => Math.round((amount * Math.round(percent * 100)) / 10_000);

/** Splits an amount in proportion to weights so the parts add up exactly, and no part exceeds its weight. */
export function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total || !amount) return weights.map(() => 0);
  const raw = weights.map((w) => (amount * w) / total);
  const out = raw.map(Math.floor);
  let left = amount - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length) {
    const i = order[k][1];
    if (out[i] < weights[i]) { out[i]++; left--; }
  }
  return out;
}

export function calculate(i: CalcInput) {
  const base = i.lines.map((l) => {
    const gross = l.unitPrice * l.qty;
    return { ...l, gross, afterItem: gross - Math.min(l.discount, gross) };
  });
  const billParts = allocate(i.billDiscount, base.map((b) => b.afterItem));
  const afterBill = base.map((b, n) => b.afterItem - billParts[n]);
  const loyParts = allocate(i.loyaltyDiscount, afterBill);
  const lines = base.map((b, n) => {
    const net = afterBill[n] - loyParts[n];
    const bps = b.tax ? Math.round(b.tax.rate * 100) : 0;
    const taxable = b.tax?.inclusive ? Math.round((net * 10_000) / (10_000 + bps)) : net;
    const tax = b.tax?.inclusive ? net - taxable : Math.round((net * bps) / 10_000);
    return { gross: b.gross, discount: b.gross - b.afterItem, billDiscount: billParts[n], loyaltyDiscount: loyParts[n], net, taxable, tax, total: taxable + tax };
  });
  const groups = new Map<string, { name: string; sac?: string; rate: number; taxable: number; tax: number }>();
  lines.forEach((l, n) => {
    const t = i.lines[n].tax;
    if (!t) return;
    const k = `${t.name}|${t.sac ?? ''}|${t.rate}`;
    const g = groups.get(k) ?? { name: t.name, sac: t.sac, rate: t.rate, taxable: 0, tax: 0 };
    g.taxable += l.taxable; g.tax += l.tax;
    groups.set(k, g);
  });
  const taxBreakup = [...groups.values()].map(({ tax, ...g }) => {
    const half = Math.round(tax / 2);
    const components = i.presentation === 'CGST_SGST'
      ? [{ label: 'CGST', rate: g.rate / 2, amount: half }, { label: 'SGST', rate: g.rate / 2, amount: tax - half }]
      : [{ label: i.presentation === 'IGST' ? 'IGST' : g.name, rate: g.rate, amount: tax }];
    return { ...g, components };
  });
  const sum = (k: keyof (typeof lines)[number]) => lines.reduce((a, l) => a + l[k], 0);
  const exact = sum('total');
  const total = i.roundToRupee ? Math.round(exact / 100) * 100 : exact;
  return {
    lines, subtotal: sum('gross'), itemDiscount: sum('discount'), billDiscount: sum('billDiscount'), loyaltyDiscount: sum('loyaltyDiscount'),
    taxable: sum('taxable'), tax: sum('tax'), taxBreakup, roundOff: total - exact, total,
  };
}
