import mongoose, { Schema, type Model } from 'mongoose';

/** Reference to another collection. */
export const ref = (name: string, required = false) => ({ type: Schema.Types.ObjectId, ref: name, required });

/** Money in integer paise. Never floating-point rupees. */
export const paise = (def: number | null = 0) => ({
  type: Number, default: def, min: 0,
  validate: { validator: (v: number | null | undefined) => v === null || v === undefined || Number.isSafeInteger(v), message: 'Amount must be whole paise' },
});

export function define(name: string, schema: Schema<any>, collection: string): Model<any> {
  return (mongoose.models[name] as Model<any>) ?? mongoose.model<any>(name, schema, collection);
}

/** Makes a collection append-only through Mongoose. */
export function appendOnly(schema: Schema<any>, label: string) {
  const stop = () => { throw new Error(`${label} records cannot be changed or deleted`); };
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) schema.pre(op as any, stop);
  schema.pre('save', function () { if (!this.isNew) stop(); });
}
