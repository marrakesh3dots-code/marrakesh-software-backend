import nodemailer from 'nodemailer';
import { env } from '../config/env';
import { logger } from '../config/logger';

export const mailEnabled = () => !!(env.SMTP_HOST && env.MAIL_FROM);

let transport: ReturnType<typeof nodemailer.createTransport> | undefined;

/** Returns false when email is not configured or sending failed. */
export async function sendMail(msg: { to: string; subject: string; text: string; attachments?: { filename: string; content: Buffer }[] }) {
  if (!mailEnabled()) return false;
  transport ??= nodemailer.createTransport({
    host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_PORT === 465, auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  } as any);
  try {
    await transport.sendMail({ from: env.MAIL_FROM, ...msg });
    return true;
  } catch (err) {
    logger.error({ err }, 'Email failed');
    return false;
  }
}
