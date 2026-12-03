import { badRequest } from './errors';

// India Standard Time has a fixed +05:30 offset and no daylight saving.
export const TZ = 'Asia/Kolkata';
const OFFSET = 330 * 60_000;
export const DAY = 86_400_000;

export const istDate = (d: Date = new Date()) => new Date(d.getTime() + OFFSET).toISOString().slice(0, 10);
export const istTime = (d: Date) => new Date(d.getTime() + OFFSET).toISOString().slice(11, 16);
/** Salon wall-clock date and time to a UTC instant. */
export const fromIst = (date: string, time = '00:00') => new Date(`${date}T${time}:00.000+05:30`);
export const addDays = (date: string, n: number) => istDate(new Date(fromIst(date).getTime() + n * DAY));
/** 0 = Sunday */
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const toMin = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
export const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Indian financial year, e.g. 26-27 for any date from April 2026 to March 2027. */
export function financialYear(d: Date = new Date()) {
  const [y, m] = istDate(d).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** dd/mm/yyyy for people. */
export const showDate = (d: string | Date) => (typeof d === 'string' ? d : istDate(d)).split('-').reverse().join('/');
export const showTime = (d: Date) => {
  const m = toMin(istTime(d));
  return `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`;
};

export type Range = { from: Date; to: Date; fromDate: string; toDate: string };
/** Inclusive salon-day range; `to` is exclusive in queries. Defaults to today. */
export function range(from?: string, to?: string): Range {
  const f = from || istDate();
  const t = to || (from && from > istDate() ? from : istDate());
  if (t < f) throw badRequest('End date must be on or after the start date');
  return { from: fromIst(f), to: fromIst(addDays(t, 1)), fromDate: f, toDate: t };
}
