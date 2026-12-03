import { Schema } from 'mongoose';
import { appendOnly, define, ref } from './base';

const audit = new Schema({
  user: ref('User'), username: String, action: { type: String, required: true }, module: { type: String, required: true },
  recordId: String, recordLabel: String, old: Schema.Types.Mixed, new: Schema.Types.Mixed, reason: String, ip: String,
  createdAt: { type: Date, default: Date.now, immutable: true },
});
audit.index({ createdAt: -1 });
audit.index({ module: 1, createdAt: -1 });
audit.index({ user: 1, createdAt: -1 });
audit.index({ recordId: 1 });
appendOnly(audit, 'Audit');
export const AuditLog = define('AuditLog', audit, 'auditLogs');

export const BusinessSettings = define('BusinessSettings', new Schema({ _id: String, data: Schema.Types.Mixed }, { timestamps: true, minimize: false }), 'businessSettings');
export const Counter = define('Counter', new Schema({ _id: String, seq: { type: Number, default: 0 } }), 'counters');

const jobRun = new Schema({ _id: String, at: { type: Date, default: Date.now } });
jobRun.index({ at: 1 }, { expireAfterSeconds: 90 * 86400 });
export const JobRun = define('JobRun', jobRun, 'jobRuns');

/** Small re-encoded images kept in the database, so hosts with temporary disks do not lose them. */
export const FileAsset = define('FileAsset', new Schema({ mime: String, data: Buffer, size: Number, uploadedBy: ref('User') }, { timestamps: true }), 'files');
