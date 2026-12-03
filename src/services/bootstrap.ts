import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { syncIndexes } from '../config/db';
import { DEFAULT_ROLES, PERMISSIONS, SUPER_ADMIN } from '../constants/permissions';
import { Category, MessageTemplate, Permission, Role, Service, User } from '../models';

const CATALOGUE: Record<string, [string, number][]> = {
  Facials: ['Papaya Facial', 'Golden Facial', 'Mango Facial', 'Pearl Facial', 'Korean Facial', 'Insta Glow Facial', 'Organic Facial', 'Hydra Facial'].map((n) => [n, 60]),
  'Hair Care': [['Botox', 120], ['Nanoplastia', 180], ['Smoothening', 180], ['Keratin', 150], ['Frizzy Hair Treatment', 90], ['Lice Treatment', 60], ['Dandruff Treatment', 60]],
  'Hair Cutting': [['Normal Haircut', 30], ['Fashion Haircut', 45], ['Hair Colouring', 90]],
  'Body Care': [['Pedicure', 45], ['Manicure', 45], ['Threading', 15], ['Waxing', 45]],
  Bridal: [['Bridal Treatment', 240], ['Groom Treatment', 120]],
  Massage: [['Head Massage', 30], ['Foot Massage', 30], ['Relaxing Massage', 60]],
};
const TEMPLATES: [string, 'Marketing' | 'Service', string][] = [
  ['Birthday wishes', 'Marketing', 'Happy birthday, {{customer_name}}! Warm wishes from everyone at {{salon_name}}.'],
  ['Missed appointment follow-up', 'Service', 'Hello {{customer_name}}, we missed you on {{appointment_date}} for {{service_name}}. Would you like to choose another time? {{salon_name}}'],
  ['We miss you', 'Marketing', 'Hello {{customer_name}}, it has been a while since your last visit on {{last_visit_date}}. We would love to see you again at {{salon_name}}.'],
  ['After-visit thank you', 'Service', 'Thank you for visiting {{salon_name}}, {{customer_name}}. We hope you enjoyed your {{service_name}}.'],
  ['Next-visit reminder', 'Service', 'Hello {{customer_name}}, it is time for your next visit to {{salon_name}}. Reply to book a time that suits you.'],
  ['Appointment reminder', 'Service', 'Hello {{customer_name}}, a reminder of your {{service_name}} appointment on {{appointment_date}} at {{appointment_time}}. {{salon_name}}'],
  ['Special offer', 'Marketing', 'Hello {{customer_name}}, we have something special for you at {{salon_name}} this week. Reply to know more.'],
  ['Loyalty points reminder', 'Marketing', 'Hello {{customer_name}}, you have {{loyalty_points}} loyalty points waiting at {{salon_name}}.'],
  ['Feedback request', 'Service', 'Hello {{customer_name}}, how was your {{service_name}} at {{salon_name}}? Your feedback helps us improve.'],
];

/**
 * Safe to run on every start. Adds what is missing and never overwrites: existing roles, prices,
 * templates and administrator passwords are left alone.
 */
export async function bootstrap({ catalogue = true } = {}) {
  await syncIndexes();
  for (const p of PERMISSIONS) await Permission.updateOne({ key: p.key }, p, { upsert: true });
  for (const r of DEFAULT_ROLES) await Role.updateOne({ name: r.name }, { $setOnInsert: { ...r, isSystem: true } }, { upsert: true });
  if (catalogue && !(await Category.estimatedDocumentCount())) {
    let order = 0;
    for (const [name, services] of Object.entries(CATALOGUE)) {
      const c = await Category.create({ name, order: order++ });
      // Prices stay empty: the salon enters its own.
      await Service.insertMany(services.map(([n, duration], i) => ({ name: n, category: c._id, duration, order: i, price: null })));
    }
  }
  if (!(await MessageTemplate.estimatedDocumentCount())) await MessageTemplate.insertMany(TEMPLATES.map(([name, category, body]) => ({ name, category, body })));
  await seedAdmin();
}

async function seedAdmin() {
  const role = await Role.findOne({ name: SUPER_ADMIN }).lean();
  // Only when there is no super admin at all, so nothing is ever reset.
  if (await User.exists({ role: role._id })) return;
  if (!env.INITIAL_ADMIN_EMAIL || !env.INITIAL_ADMIN_PASSWORD) {
    logger.warn('No Super Admin exists. Set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD, then run the seed.');
    return;
  }
  await User.updateOne({ email: env.INITIAL_ADMIN_EMAIL.toLowerCase() }, { $setOnInsert: { name: 'Super Admin', email: env.INITIAL_ADMIN_EMAIL.toLowerCase(), passwordHash: await bcrypt.hash(env.INITIAL_ADMIN_PASSWORD, env.BCRYPT_ROUNDS), role: role._id, active: true, mustChangePassword: true } }, { upsert: true });
  logger.info('Initial Super Admin created. The password must be changed at first sign-in.');
}
