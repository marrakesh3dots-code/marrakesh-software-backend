const P = {
  Dashboard: { 'dashboard.view': 'View dashboard' },
  Leads: { 'leads.view': 'View leads', 'leads.create': 'Create leads', 'leads.edit': 'Edit, archive and convert leads', 'leads.assign': 'Assign leads' },
  Customers: { 'customers.view': 'View customers', 'customers.create': 'Create customers', 'customers.edit': 'Edit and archive customers', 'customers.merge': 'Merge duplicate customers', 'customers.export': 'Export customers' },
  Appointments: {
    'appointments.view': 'View all appointments', 'appointments.view_own': 'View own appointments only', 'appointments.create': 'Create appointments',
    'appointments.edit': 'Edit, reschedule and check in', 'appointments.cancel': 'Cancel appointments', 'appointments.assign_staff': 'Assign staff',
  },
  Visits: { 'visits.view': 'View all visits', 'visits.view_own': 'View own visits only', 'visits.create': 'Create visits', 'visits.edit': 'Update and complete visits', 'visits.update_own': 'Update own service progress' },
  Staff: { 'staff.view': 'View staff', 'staff.manage': 'Manage staff and schedules' },
  Services: { 'services.view': 'View services', 'services.manage': 'Manage services and prices' },
  Billing: { 'billing.view': 'Open POS', 'billing.create': 'Create invoices', 'billing.discount': 'Apply discounts up to the limit', 'billing.discount_unlimited': 'Exceed the discount limit', 'billing.price_override': 'Override service prices' },
  Invoices: { 'invoices.view': 'View invoices', 'invoices.cancel': 'Cancel invoices' },
  Payments: { 'payments.view': 'View payments', 'payments.record': 'Record payments', 'payments.refund': 'Issue refunds' },
  Loyalty: { 'loyalty.view': 'View loyalty', 'loyalty.adjust': 'Adjust points' },
  Retention: { 'retention.view': 'View segments and communication', 'retention.send': 'Prepare WhatsApp messages', 'retention.templates': 'Manage message templates' },
  Reports: { 'reports.view': 'View reports', 'reports.export': 'Export reports' },
  Administration: { 'users.manage': 'Manage users', 'roles.manage': 'Manage roles', 'settings.manage': 'Manage settings', 'audit_logs.view': 'View audit logs' },
} as const;

export const PERMISSIONS = Object.entries(P).flatMap(([group, items]) => Object.entries(items).map(([key, label]) => ({ key, label: label as string, group })));
export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);
export const SUPER_ADMIN = 'Super Admin';

const all = (...groups: (keyof typeof P)[]): string[] => groups.flatMap((g) => Object.keys(P[g]));
const without = (list: string[], ...drop: string[]) => list.filter((p) => !drop.includes(p));
const OWN = ['appointments.view_own', 'visits.view_own', 'visits.update_own'];

export const DEFAULT_ROLES: { name: string; description: string; permissions: string[] }[] = [
  { name: SUPER_ADMIN, description: 'Full access to everything', permissions: ['*'] },
  { name: 'Manager', description: 'Runs the salon day to day', permissions: without(PERMISSION_KEYS, 'users.manage', 'roles.manage', 'settings.manage', ...OWN) },
  {
    name: 'Receptionist', description: 'Front desk: enquiries, bookings and billing',
    permissions: ['dashboard.view', ...all('Leads'), 'customers.view', 'customers.create', 'customers.edit', ...without(all('Appointments'), ...OWN),
      'visits.view', 'visits.create', 'visits.edit', 'staff.view', 'services.view', 'billing.view', 'billing.create', 'billing.discount',
      'invoices.view', 'payments.view', 'payments.record', 'loyalty.view', 'retention.view', 'retention.send'],
  },
  {
    name: 'Billing Staff', description: 'Creates bills and records payments',
    permissions: ['dashboard.view', 'customers.view', 'customers.create', 'services.view', 'staff.view', 'visits.view', 'billing.view', 'billing.create', 'billing.discount', 'invoices.view', 'payments.view', 'payments.record', 'loyalty.view'],
  },
  { name: 'Salon Staff', description: 'Sees and updates only their own work', permissions: [...OWN, 'services.view'] },
  { name: 'Marketing Staff', description: 'Enquiries and customer retention', permissions: ['dashboard.view', ...all('Leads'), 'customers.view', 'services.view', ...all('Retention'), 'reports.view'] },
];
