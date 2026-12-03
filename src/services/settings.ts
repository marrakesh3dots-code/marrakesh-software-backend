import { z } from 'zod';
import { BusinessSettings } from '../models';
import type { Actor } from '../types';
import { nullableId, optEmail, optPhone, optText, reqText, timeStr } from '../validators/common';
import { audit, diff } from './audit';

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const hours = z.array(z.object({ day: int(0, 6), start: timeStr, end: timeStr, off: z.boolean().default(false) }).refine((h) => h.off || h.end > h.start, 'Closing time must be after opening time')).length(7);

/** Each group is validated as a whole when saved. */
export const settingsSchemas = {
  salon: z.object({
    name: reqText('Salon name'), logo: optText(60), address: optText(400), phone: optPhone, whatsapp: optPhone, email: optEmail, website: optText(200), businessHours: hours,
  }),
  appointment: z.object({
    defaultDuration: int(5, 480), minDuration: int(5, 480), maxDuration: int(15, 960), slotInterval: int(5, 120), bufferMinutes: int(0, 120),
    maxAdvanceDays: int(1, 730), reminderMinutes: int(0, 2880), cancellationNoticeHours: int(0, 168), enforceBusinessHours: z.boolean(),
  }),
  tax: z.object({
    enabled: z.boolean(), registrationNumber: optText(20), legalName: optText(120), state: optText(60), presentation: z.enum(['CGST_SGST', 'IGST', 'SINGLE']),
    showBreakup: z.boolean(), defaultTax: nullableId,
  }).refine((t) => !t.enabled || !!t.registrationNumber, { message: 'Enter the GSTIN before charging tax', path: ['registrationNumber'] }),
  loyalty: z.object({
    enabled: z.boolean(), pointValue: int(1, 1_000_000), minRedeem: int(0, 1_000_000), maxRedeemPoints: int(0, 1_000_000), maxRedeemPercent: int(1, 100),
    expiryDays: int(0, 3650), earnOnDiscounted: z.boolean(), minVisitsToRedeem: int(0, 1000),
  }),
  retention: z.object({
    recentDays: int(1, 90), inactive1: int(1, 1000), inactive2: int(1, 1000), inactive3: int(1, 1000), dueWindowDays: int(0, 90), birthdayWindowDays: int(0, 60), missedDays: int(1, 365),
    requireOptIn: z.boolean(),
  }).refine((r) => r.inactive1 < r.inactive2 && r.inactive2 < r.inactive3, { message: 'Inactive periods must increase', path: ['inactive2'] }),
  invoice: z.object({
    prefix: z.string().trim().regex(/^[A-Za-z0-9-]{1,5}$/, 'Use 1 to 5 letters, numbers or dashes'), digits: int(3, 6), roundToRupee: z.boolean(), footer: optText(400), paymentDetails: optText(400),
    thankYou: optText(200), maxDiscountPercent: int(0, 100), shareLinkDays: int(1, 365),
  }).refine((i) => i.prefix.length + i.digits + 7 <= 16, { message: 'Invoice numbers may have at most 16 characters under GST rules. Shorten the prefix or digits.', path: ['prefix'] }),
};
export type SettingsGroup = keyof typeof settingsSchemas;
export type Settings = { [K in SettingsGroup]: z.infer<(typeof settingsSchemas)[K]> };

const week = (start: string, end: string) => Array.from({ length: 7 }, (_, day) => ({ day, start, end, off: false }));

// Name, address and phone come from the salon's own brochure. Hours are a placeholder for the admin to set.
export const DEFAULTS: Settings = {
  salon: { name: 'Marrakesh Family Salon', logo: '', address: 'BHS Tower, Opposite KSFE, Thazhe Angadi, Vengara, Kerala', phone: '+917034717071', whatsapp: '+917034717071', email: undefined, website: '', businessHours: week('09:00', '21:00') },
  appointment: { defaultDuration: 30, minDuration: 5, maxDuration: 480, slotInterval: 15, bufferMinutes: 0, maxAdvanceDays: 180, reminderMinutes: 60, cancellationNoticeHours: 0, enforceBusinessHours: true },
  tax: { enabled: false, registrationNumber: '', legalName: '', state: 'Kerala', presentation: 'CGST_SGST', showBreakup: true, defaultTax: null },
  loyalty: { enabled: false, pointValue: 100, minRedeem: 0, maxRedeemPoints: 0, maxRedeemPercent: 100, expiryDays: 0, earnOnDiscounted: true, minVisitsToRedeem: 0 },
  retention: { recentDays: 7, inactive1: 30, inactive2: 60, inactive3: 90, dueWindowDays: 7, birthdayWindowDays: 7, missedDays: 30, requireOptIn: false },
  invoice: { prefix: 'MFS', digits: 5, roundToRupee: true, footer: '', paymentDetails: '', thankYou: 'Thank you for visiting us.', maxDiscountPercent: 10, shareLinkDays: 30 },
};

/** Always read from the database so several server instances agree. */
export async function getSettings(): Promise<Settings> {
  const doc = await BusinessSettings.findById('main').lean();
  const d = doc?.data ?? {};
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, { ...(DEFAULTS as any)[k], ...d[k] }])) as Settings;
}

export async function saveSettings(group: SettingsGroup, value: unknown, actor: Actor) {
  const before = (await getSettings())[group];
  await BusinessSettings.updateOne({ _id: 'main' }, { $set: { [`data.${group}`]: value } }, { upsert: true });
  const after = (await getSettings())[group];
  await audit(actor, { action: 'settings.updated', module: 'Settings', recordId: group, recordLabel: group, ...diff(before, after) });
  return after;
}
