import mongoose, { Schema } from 'mongoose';

/**
 * Fields to mask, managed in the dashboard (one document). Combined with the
 * `redact` option from code: dashboard fields are added to it, and built-in
 * fields can be switched off here too.
 */
export interface IMaskSettings {
    _id: string;
    /** Extra field names to mask */
    add: string[];
    /** Built-in field or header names not to mask */
    remove: string[];
    updatedAt: Date | null;
    updatedBy: string | null;
}

const MaskSettingsSchema = new Schema<IMaskSettings>({
    _id: { type: String, default: 'mask' },
    add: { type: [String], default: [] },
    remove: { type: [String], default: [] },
    updatedAt: { type: Date, default: null },
    updatedBy: { type: String, default: null },
}, { versionKey: false });

export const MaskSettings = mongoose.model<IMaskSettings>('ApiLogsMaskSettings', MaskSettingsSchema);
