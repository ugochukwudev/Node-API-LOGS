import mongoose from 'mongoose';
import { MaskSettings } from '../models/masksettings.model';
import { getRedactOptions, getRedactSources, setDashboardRedact } from '.';
import { internalWarn } from './capture';
import {
    createFieldMatcher, DEFAULT_SENSITIVE_FIELDS, DEFAULT_SENSITIVE_HEADERS, maskedFieldNames, maskedHeaderNames, normalizeField, parseFieldNames,
} from './redact';

/** How often each server picks up changes saved on another server. */
export const MASK_REFRESH_MS = 30 * 1000;

/** Read the dashboard's mask settings and use them for new logs. */
export const loadMaskSettings = async () => {
    const doc = await MaskSettings.findById('mask').lean();
    setDashboardRedact({ add: doc?.add || [], remove: doc?.remove || [] });
    return doc;
};

let timer: NodeJS.Timeout | null = null;

export const startMaskSettingsRefresh = () => {
    if (timer) return;
    timer = setInterval(() => {
        if (mongoose.connection.readyState !== 1) return;
        loadMaskSettings().catch(err => internalWarn('mask settings:', err));
    }, MASK_REFRESH_MS);
    timer.unref();
};

const BUILT_IN = [...DEFAULT_SENSITIVE_FIELDS, ...DEFAULT_SENSITIVE_HEADERS];
const isBuiltIn = (name: string) => BUILT_IN.some(b => normalizeField(b) === normalizeField(name));

/** Everything the Masked fields card shows. */
export const maskOverview = async () => {
    const doc = await MaskSettings.findById('mask').lean();
    const { code } = getRedactSources();
    const effective = getRedactOptions();
    return {
        builtInFields: DEFAULT_SENSITIVE_FIELDS,
        builtInHeaders: DEFAULT_SENSITIVE_HEADERS,
        code: { add: code.add || [], remove: code.remove || [] },
        dashboard: { add: doc?.add || [], remove: doc?.remove || [] },
        masked: { fields: maskedFieldNames(effective), headers: maskedHeaderNames(effective) },
        updatedAt: doc?.updatedAt || null,
        refreshSeconds: MASK_REFRESH_MS / 1000,
    };
};

export class MaskSettingsError extends Error {}

/**
 * Save the dashboard's fields. Anything that would be masked can be switched
 * off: a built-in name (`pin`, which also stops `transactionPin`), or one field
 * caught by a word (`tokenType`). Fields set in code stay as code says.
 */
export const saveMaskSettings = async (input: { add?: unknown; remove?: unknown }, updatedBy: string | null) => {
    let add: string[];
    let remove: string[];
    try {
        add = parseFieldNames(input.add ?? [], { max: 200 });
        remove = parseFieldNames(input.remove ?? [], { max: 200 });
    } catch (err) {
        throw new MaskSettingsError((err as Error).message);
    }
    const { code } = getRedactSources();
    const inCode = (list: string[] | undefined, name: string) => (list || []).some(c => normalizeField(c) === normalizeField(name));
    const fromCode = remove.find(r => inCode(code.add, r));
    if (fromCode) throw new MaskSettingsError(`"${fromCode}" is masked by the redact option in your code, so it can't be switched off here.`);
    const wouldMask = createFieldMatcher({ add: [...(code.add || []), ...add] });
    const notMasked = remove.find(r => !isBuiltIn(r) && !wouldMask(r.split('.').pop()!, r.split('.').slice(0, -1)));
    if (notMasked) throw new MaskSettingsError(`"${notMasked}" isn't masked, so there's nothing to switch off. To stop masking a field you added, remove it from your fields.`);
    // Adding a built-in field is a no-op; adding a field code already adds is fine but pointless.
    add = add.filter(a => !isBuiltIn(a) && !inCode(code.add, a));

    await MaskSettings.updateOne(
        { _id: 'mask' },
        { $set: { add, remove, updatedAt: new Date(), updatedBy } },
        { upsert: true }
    );
    setDashboardRedact({ add, remove });
    return maskOverview();
};
