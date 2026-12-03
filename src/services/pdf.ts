import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { FileAsset } from '../models';
import { showDate, showTime } from '../utils/dates';

const require = createRequire(import.meta.url);
const FONTS = {
  regular: require.resolve('@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf'),
  bold: require.resolve('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf'),
  ml: require.resolve('@expo-google-fonts/noto-sans-malayalam/400Regular/NotoSansMalayalam_400Regular.ttf'),
};
const C = { green: '#174C3C', gold: '#C7A66A', text: '#252A27', muted: '#737B75', line: '#E8E9E3', tint: '#F8F7F2' };
export const inr = (p: number) => `${p < 0 ? '-' : ''}₹${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function make(opts: any) {
  const doc = new PDFDocument({ size: 'A4', margin: 44, bufferPages: true, ...opts });
  doc.registerFont('regular', FONTS.regular); doc.registerFont('bold', FONTS.bold); doc.registerFont('ml', FONTS.ml);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  return { doc, done };
}
/** Inter has no Malayalam, so text containing it uses Noto Sans Malayalam. */
const face = (s: string, base = 'regular') => (/[ഀ-ൿ]/.test(s) ? 'ml' : base);

export async function invoicePdf(inv: any, payments: any[], refunds: any[]): Promise<Buffer> {
  const { doc, done } = make({ info: { Title: `Invoice ${inv.number}`, Author: inv.businessSnapshot?.name } });
  const b = inv.businessSnapshot ?? {};
  const L = 44; const R = doc.page.width - 44; const W = R - L;
  const t = (s: string, x: number, y: number, o: any = {}) => { doc.font(face(s, o.bold ? 'bold' : 'regular')).fontSize(o.size ?? 9).fillColor(o.color ?? C.text).text(s, x, y, { width: o.width, align: o.align, lineBreak: o.wrap ?? true }); return doc.y; };
  const rule = (y: number, color = C.line) => doc.moveTo(L, y).lineTo(R, y).lineWidth(0.7).strokeColor(color).stroke();

  doc.rect(0, 0, doc.page.width, 6).fill(C.green);
  let x = L;
  const logo = b.logo ? await FileAsset.findById(b.logo).catch(() => null) : null;
  if (logo && /png|jpeg/.test(logo.mime)) { try { doc.image(logo.data, L, 34, { fit: [54, 54] }); x = L + 66; } catch { /* unreadable image: print without it */ } }
  let y = t(b.name ?? '', x, 34, { bold: true, size: 16, color: C.green, width: 280 });
  if (b.legalName && b.legalName !== b.name) y = t(b.legalName, x, y + 1, { color: C.muted, width: 280 });
  y = t([b.address, [b.phone, b.email].filter(Boolean).join('  |  '), b.website, b.gstin ? `GSTIN: ${b.gstin}${b.state ? `  |  State: ${b.state}` : ''}` : ''].filter(Boolean).join('\n'), x, y + 2, { color: C.muted, width: 280, size: 8.5 });
  t(b.gstin ? 'TAX INVOICE' : 'INVOICE', R - 190, 34, { width: 190, align: 'right', bold: true, size: 14 });
  t(inv.number, R - 190, 54, { width: 190, align: 'right', bold: true, color: C.green, size: 11 });
  t(`${showDate(inv.date)}  ${showTime(inv.date)}`, R - 190, 70, { width: 190, align: 'right', color: C.muted });
  t(inv.status, R - 190, 84, { width: 190, align: 'right', bold: true, color: inv.status === 'Cancelled' ? '#A33A2C' : C.muted });
  y = Math.max(y, 100) + 12;
  rule(y, C.gold); y += 12;
  t('BILLED TO', L, y, { size: 7.5, color: C.muted, bold: true });
  y = t(inv.customerSnapshot.name, L, y + 12, { bold: true, size: 11, width: W });
  y = t([inv.customerSnapshot.phone, inv.customerSnapshot.email, inv.customerSnapshot.address].filter(Boolean).join('\n'), L, y + 1, { color: C.muted, width: W }) + 14;

  const col = { d: L + 8, q: R - 270, p: R - 232, o: R - 152, a: R - 78 };
  const head = () => {
    doc.rect(L, y, W, 20).fill(C.green);
    const h = (s: string, px: number, w: number, align = 'right') => t(s, px, y + 6, { width: w, align, color: '#FFFFFF', size: 8, bold: true });
    h('SERVICE', col.d, 200, 'left'); h('QTY', col.q, 30); h('RATE', col.p, 74); h('DISCOUNT', col.o, 68); h('AMOUNT', col.a, 70);
    y += 26;
  };
  head();
  for (const i of inv.items) {
    if (y > doc.page.height - 150) { doc.addPage(); y = 44; head(); }
    const top = y;
    let ny = t(i.description + (i.variantName ? ` (${i.variantName})` : ''), col.d, y, { bold: true, width: col.q - col.d - 6 });
    const sub = [i.staffName && `By ${i.staffName}`, i.taxSnapshot && `${i.taxSnapshot.sac ? `SAC ${i.taxSnapshot.sac}, ` : ''}${i.taxSnapshot.name} ${i.taxSnapshot.rate}%${i.taxSnapshot.inclusive ? ' incl.' : ''}`].filter(Boolean).join('  |  ');
    if (sub) ny = t(sub, col.d, ny + 1, { size: 7.5, color: C.muted, width: col.q - col.d - 6 });
    t(String(i.qty), col.q, top, { width: 30, align: 'right' }); t(inr(i.unitPrice), col.p, top, { width: 74, align: 'right' });
    const off = i.discount + i.billDiscount + i.loyaltyDiscount;
    t(off ? inr(off) : '-', col.o, top, { width: 68, align: 'right' }); t(inr(i.gross - off), col.a, top, { width: 70, align: 'right' });
    y = ny + 6; rule(y); y += 7;
  }
  const rows: [string, string, boolean?][] = [['Subtotal', inr(inv.subtotal)]];
  if (inv.itemDiscount + inv.billDiscount) rows.push(['Discount', `- ${inr(inv.itemDiscount + inv.billDiscount)}`]);
  if (inv.loyaltyDiscount) rows.push([`Loyalty (${inv.pointsRedeemed} points)`, `- ${inr(inv.loyaltyDiscount)}`]);
  if (inv.taxBreakup?.length && b.showBreakup !== false) {
    rows.push(['Taxable amount', inr(inv.taxable)]);
    for (const g of inv.taxBreakup) for (const c of g.components) rows.push([`${c.label} ${c.rate}%`, inr(c.amount)]);
  } else if (inv.tax) rows.push(['Tax', inr(inv.tax)]);
  if (inv.roundOff) rows.push(['Round off', inr(inv.roundOff)]);
  rows.push(['Total', inr(inv.total), true], ['Amount paid', inr(inv.amountPaid)]);
  if (inv.amountRefunded) rows.push(['Refunded', inr(inv.amountRefunded)]);
  if (inv.status !== 'Refunded' && inv.status !== 'Cancelled') rows.push(['Balance due', inr(inv.balance), inv.balance > 0]);
  if (y + rows.length * 16 > doc.page.height - 110) { doc.addPage(); y = 44; }
  const boxY = y;
  for (const [k, v, strong] of rows) {
    if (strong) doc.rect(R - 220, y - 3, 220, 18).fill(C.tint);
    t(k, R - 212, y, { width: 120, bold: strong, color: strong ? C.green : C.muted }); t(v, R - 108, y, { width: 100, align: 'right', bold: strong, color: strong ? C.green : C.text });
    y += strong ? 20 : 16;
  }
  let py = boxY;
  if (payments.length) {
    t('PAYMENTS', L, py, { size: 7.5, color: C.muted, bold: true }); py += 13;
    for (const p of payments) { py = t(`${showDate(p.date)}   ${p.method}${p.reference ? ` (${p.reference})` : ''}   ${inr(p.amount)}`, L, py, { width: W - 240 }) + 2; }
    for (const p of refunds) { py = t(`${showDate(p.date)}   Refund, ${p.method}   ${inr(p.amount)}`, L, py, { width: W - 240, color: '#A33A2C' }) + 2; }
  }
  if (b.paymentDetails) { py += 8; py = t(b.paymentDetails, L, py, { color: C.muted, width: W - 240 }); }
  if (inv.pointsEarned - inv.pointsReversed > 0) py = t(`Loyalty points earned: ${inv.pointsEarned - inv.pointsReversed}`, L, py + 8, { color: C.green, bold: true, width: W - 240 });
  if (inv.cancelReason) py = t(`Cancelled: ${inv.cancelReason}`, L, py + 8, { color: '#A33A2C', width: W - 240 });
  y = Math.max(y, py) + 18;
  if (y > doc.page.height - 90) { doc.addPage(); y = 44; }
  rule(y, C.gold);
  if (b.thankYou) y = t(b.thankYou, L, y + 12, { width: W, align: 'center', bold: true, color: C.green, size: 10 });
  if (b.footer) t(b.footer, L, y + 6, { width: W, align: 'center', color: C.muted, size: 8 });
  doc.end();
  return done;
}

/** Generic landscape table used by report exports. */
export async function tablePdf(o: { title: string; subtitle: string; summary: { label: string; value: string }[]; columns: { label: string; right?: boolean }[]; rows: string[][] }): Promise<Buffer> {
  const { doc, done } = make({ layout: 'landscape', margin: 36, info: { Title: o.title } });
  const L = 36; const W = doc.page.width - 72;
  const put = (s: string, x: number, y: number, opt: any = {}) => doc.font(face(s, opt.bold ? 'bold' : 'regular')).fontSize(opt.size ?? 8.5).fillColor(opt.color ?? C.text).text(s, x, y, { width: opt.width, align: opt.align, height: opt.height, ellipsis: true });
  put(o.title, L, 30, { bold: true, size: 15, color: C.green, width: W });
  put(o.subtitle, L, 50, { color: C.muted, width: W });
  let y = 70;
  if (o.summary.length) { const w = W / Math.min(6, o.summary.length); o.summary.slice(0, 6).forEach((s, i) => { put(s.label, L + i * w, y, { size: 7.5, color: C.muted, width: w - 6 }); put(s.value, L + i * w, y + 11, { bold: true, size: 11, width: w - 6 }); }); y += 36; }
  const lens = o.columns.map((c, i) => Math.min(40, Math.max(c.label.length, ...o.rows.slice(0, 300).map((r) => (r[i] ?? '').length), 5)));
  const tot = lens.reduce((a, b) => a + b, 0);
  const ws = lens.map((l) => (l / tot) * W);
  const line = (cells: string[], head = false) => {
    if (head) doc.rect(L, y, W, 18).fill(C.green);
    let x = L;
    cells.forEach((c, i) => { put(c, x + 4, y + 5, { width: ws[i] - 8, height: 11, size: 8, align: o.columns[i].right ? 'right' : 'left', bold: head, color: head ? '#FFFFFF' : C.text }); x += ws[i]; });
    y += 18;
    if (!head) doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.5).strokeColor(C.line).stroke();
  };
  const head = () => line(o.columns.map((c) => c.label), true);
  head();
  for (const r of o.rows) { if (y > doc.page.height - 60) { doc.addPage(); y = 36; head(); } line(r); }
  if (!o.rows.length) put('No records in this period', L, y + 8, { color: C.muted });
  doc.end();
  return done;
}
