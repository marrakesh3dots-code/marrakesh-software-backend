export const LEAD_SOURCES = ['Website', 'Walk-in', 'Phone', 'WhatsApp', 'Instagram', 'Referral', 'Other'] as const;
export const LEAD_STATUSES = ['New', 'Contacted', 'Interested', 'Follow-up Required', 'Appointment Scheduled', 'Converted', 'Lost'] as const;
export const OPEN_LEAD_STATUSES = LEAD_STATUSES.filter((s) => s !== 'Converted' && s !== 'Lost');
export const CONSENT = ['Opted In', 'Opted Out', 'Unknown'] as const;
export const APPT_SOURCES = ['Website', 'Existing customer', 'Receptionist', 'Repeat customer', 'Lead conversion'] as const;
export const APPT_STATUSES = ['Requested', 'Pending Confirmation', 'Confirmed', 'Checked In', 'In Progress', 'Completed', 'Cancelled', 'Rescheduled', 'No Show'] as const;
/** Statuses that hold a staff member's time. */
export const APPT_BLOCKING = ['Requested', 'Pending Confirmation', 'Confirmed', 'Rescheduled', 'Checked In', 'In Progress'];
export const APPT_UPCOMING = ['Requested', 'Pending Confirmation', 'Confirmed', 'Rescheduled'];
/** Status moves offered to users. Rescheduled is only reached through the reschedule action. */
export const APPT_TRANSITIONS: Record<string, string[]> = {
  Requested: ['Pending Confirmation', 'Confirmed', 'Checked In', 'Cancelled', 'No Show'],
  'Pending Confirmation': ['Confirmed', 'Checked In', 'Cancelled', 'No Show'],
  Confirmed: ['Checked In', 'Cancelled', 'No Show'],
  Rescheduled: ['Confirmed', 'Checked In', 'Cancelled', 'No Show'],
  'Checked In': ['In Progress', 'Completed', 'Cancelled'],
  'In Progress': ['Completed', 'Cancelled'],
  'No Show': ['Checked In'],
  Completed: [],
  Cancelled: [],
};
export const VISIT_STATUSES = ['Open', 'In Progress', 'Completed', 'Cancelled'] as const;
export const LINE_STATUSES = ['Pending', 'In Progress', 'Completed'] as const;
export const INVOICE_STATUSES = ['Draft', 'Issued', 'Partially Paid', 'Paid', 'Cancelled', 'Refunded'] as const;
/** Invoices that count as sales. */
export const SALE_STATUSES = ['Issued', 'Partially Paid', 'Paid', 'Refunded'];
export const PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Other'] as const;
export const LOYALTY_TYPES = ['Earned', 'Redeemed', 'Reversed', 'Expired', 'Admin Adjustment'] as const;
export const MESSAGE_STATUSES = ['Prepared', 'WhatsApp Opened', 'Manually Confirmed Sent', 'Failed', 'Unknown'] as const;
export const TEMPLATE_CATEGORIES = ['Marketing', 'Service'] as const;
export const TEMPLATE_VARS = ['customer_name', 'salon_name', 'service_name', 'appointment_date', 'appointment_time', 'loyalty_points', 'last_visit_date'] as const;
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
