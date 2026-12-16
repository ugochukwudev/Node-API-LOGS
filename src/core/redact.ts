export const MASK = '********';

export const DEFAULT_SENSITIVE_FIELDS = [
    'password', 'passwd', 'pwd', 'passcode', 'passphrase', 'secret', 'token', 'apiKey', 'authorization', 'cookie',
    'otp', 'totp', 'pin', 'cvv', 'cardNumber', 'ssn', 'privateKey', 'mnemonic', 'seedPhrase',
];

export const DEFAULT_SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

export interface RedactOptions {
    /** Extra field names to mask, e.g. ['bvn', 'nin'] */
    add?: string[];
    /** Default field names to stop masking, e.g. ['pin'] */
    remove?: string[];
}

export interface Redactor {
    body: (value: unknown) => unknown;
    headers: (headers: Record<string, unknown> | undefined) => Record<string, unknown>;
    url: (url: string) => string;
    /** Masks secrets in free text (console output). */
    text: (text: string) => string;
}

// accessToken, access_token and Access-Token all normalise to "accesstoken".
export const normalizeField = (key: string) => key.toLowerCase().replace(/[_\-\s]/g, '');
const normalize = normalizeField;

/** Field names typed by a person: `bvn, nin` or an array. Throws a readable error for bad ones. */
export const parseFieldNames = (value: unknown, { max = 50 } = {}): string[] => {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    const names = list.map(v => String(v).trim()).filter(Boolean);
    const bad = names.find(n => !/^[A-Za-z0-9_.-]{1,64}$/.test(n));
    if (bad) throw new Error(`"${bad}" isn't a field name. Use letters, numbers, _ - and dots, separated by commas.`);
    if (names.length > max) throw new Error(`At most ${max} fields at a time`);
    // One entry per normalised name: passCode and pass_code are the same field.
    const seen = new Set<string>();
    return names.filter(n => !seen.has(normalize(n)) && seen.add(normalize(n)));
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    Object.prototype.toString.call(value) === '[object Object]';

// Empty stays empty so you can still tell "not sent" from "sent".
// A yes/no (`hasPin: true`) can't leak a secret, and is useful when debugging.
const maskValue = (value: unknown) =>
    value === '' || value === null || value === undefined || typeof value === 'boolean' ? value : MASK;

const MAX_DEPTH = 50;

/** The field names a redactor with these options masks (as configured, not normalised). */
export const maskedFieldNames = ({ add = [], remove = [] }: RedactOptions = {}) => {
    const removed = new Set(remove.map(normalize));
    return Array.from(new Set([...DEFAULT_SENSITIVE_FIELDS, ...add])).filter(f => !removed.has(normalize(f)));
};

/** The headers a redactor with these options masks. */
export const maskedHeaderNames = ({ remove = [] }: RedactOptions = {}) => {
    const removed = new Set(remove.map(normalize));
    return DEFAULT_SENSITIVE_HEADERS.filter(h => !removed.has(normalize(h)));
};

/**
 * The words in a field name: `newPassword` -> new, password; `transaction_pin` ->
 * transaction, pin; `signedURL` -> signed, url; `x-api-key` -> x, api, key.
 */
export const fieldWords = (key: string) =>
    key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);

const CACHE_LIMIT = 5000;

/**
 * Decides whether a field is a secret. A configured name matches a field when it
 * is one or more whole words of the field's name: `password` matches
 * `newPassword` and `password_confirm`, `pin` matches `transactionPin` and
 * `pins`, but not `shipping` or `spinner`. A name with dots
 * (`deviceInfo.uniqueId`) matches that exact path. Names in `remove` are never
 * masked, so a single field can be switched off without dropping its word.
 */
export const createFieldMatcher = ({ add = [], remove = [] }: RedactOptions = {}) => {
    const removed = new Set(remove.map(normalize));
    const words = new Set<string>();
    const paths: string[][] = [];
    for (const name of [...DEFAULT_SENSITIVE_FIELDS, ...add]) {
        if (name.includes('.')) {
            const parts = name.split('.').map(normalize).filter(Boolean);
            if (parts.length && !removed.has(normalize(name))) paths.push(parts);
        } else if (!removed.has(normalize(name))) {
            words.add(normalize(name));
        }
    }
    const longest = Math.max(0, ...Array.from(words, w => w.length));
    const cache = new Map<string, boolean>();

    const byWords = (key: string) => {
        const cached = cache.get(key);
        if (cached !== undefined) return cached;
        let hit = false;
        if (!removed.has(normalize(key))) {
            const parts = fieldWords(key);
            outer: for (let i = 0; i < parts.length; i++) {
                let run = '';
                for (let j = i; j < parts.length; j++) {
                    run += parts[j];
                    if (run.length > longest + 1) break;
                    // `pins`, `tokens`, `passwords`
                    if (words.has(run) || (run.length > 3 && run.endsWith('s') && words.has(run.slice(0, -1)))) {
                        hit = true;
                        break outer;
                    }
                }
            }
        }
        // Field names come from request bodies: only short ones are remembered.
        if (key.length <= 64) {
            if (cache.size >= CACHE_LIMIT) cache.clear();
            cache.set(key, hit);
        }
        return hit;
    };

    /** `path` is the names of the parent objects, outermost first. */
    return (key: string, path: string[] = []) => {
        if (byWords(key)) return true;
        if (!paths.length || removed.has(normalize(key))) return false;
        const full = [...path, key].map(normalize);
        return paths.some(p => p.length <= full.length && p.every((part, i) => part === full[full.length - p.length + i]));
    };
};

// Console text: `password=abc`, `"token": "abc"`, `{ pin: '1234' }`.
// Every repeat is bounded, so a hostile line can't make masking slow (lines are also capped at 16 KB).
// A quoted value may be cut off by that cap; it is still masked.
const KEY_VALUE = /(?<![\w$.-])(["'`]?)([A-Za-z_$][\w$.-]{0,63})\1([ \t]{0,8}[:=][ \t]{0,8})("(?:[^"\\]|\\.){0,4096}(?:"|$)|'(?:[^'\\]|\\.){0,4096}(?:'|$)|[^\s,;&{}[\]()'"`]{1,4096})/g;
const URL_CREDENTIALS = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,20}:\/\/[^\s:@/]{1,256}:)([^\s@/]{1,512})@/gi;
const AUTH_SCHEME = /\b(Bearer|Basic)[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,4096}/g;
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,4096}\.[A-Za-z0-9_-]{5,8192}\.[A-Za-z0-9_-]{0,4096}/g;
const LITERALS = new Set(['true', 'false', 'null', 'undefined']);

export const createRedactor = ({ add = [], remove = [] }: RedactOptions = {}): Redactor => {
    const removed = new Set(remove.map(normalize));
    const headerNames = new Set(
        DEFAULT_SENSITIVE_HEADERS.filter(h => !removed.has(normalize(h)))
    );
    const isSensitive = createFieldMatcher({ add, remove });

    const body = (value: unknown, path: string[] = []): unknown => {
        if (path.length > MAX_DEPTH) return value;
        if (Array.isArray(value)) return value.map(v => body(v, path));
        if (!isPlainObject(value)) return value;
        const out: Record<string, unknown> = {};
        for (const [key, v] of Object.entries(value)) {
            out[key] = isSensitive(key, path) ? maskValue(v) : body(v, [...path, key]);
        }
        return out;
    };

    const headers = (input: Record<string, unknown> | undefined) => {
        const out: Record<string, unknown> = {};
        for (const [key, v] of Object.entries(input || {})) {
            out[key] = headerNames.has(key.toLowerCase()) || isSensitive(key) ? maskValue(v) : v;
        }
        return out;
    };

    // Rebuilt by hand rather than with URLSearchParams so untouched params keep
    // their original encoding.
    const url = (input: string) => {
        const q = input.indexOf('?');
        if (q === -1) return input;
        const params = input.slice(q + 1).split('&').map(pair => {
            const eq = pair.indexOf('=');
            if (eq === -1) return pair;
            const key = pair.slice(0, eq);
            const value = pair.slice(eq + 1);
            let decodedKey = key;
            try { decodedKey = decodeURIComponent(key); } catch { /* keep raw */ }
            return isSensitive(decodedKey) && value !== '' ? `${key}=${MASK}` : pair;
        });
        return `${input.slice(0, q)}?${params.join('&')}`;
    };

    /** Free text such as console output: best effort, by pattern. */
    const text = (input: string) => {
        if (!input) return input;
        return input
            .replace(URL_CREDENTIALS, `$1${MASK}@`)
            .replace(AUTH_SCHEME, `$1 ${MASK}`)
            .replace(JWT, MASK)
            .replace(KEY_VALUE, (all, quote: string, key: string, sep: string, value: string) => {
                if (!isSensitive(key.split('.').pop()!, key.split('.').slice(0, -1)) || LITERALS.has(value) || value === MASK) return all;
                const q = /^["'`]/.test(value) ? value[0] : '';
                if (q && value.length === 2 && value[1] === q) return all;
                const closed = q && value.length > 1 && value.endsWith(q);
                return `${quote}${key}${quote}${sep}${q}${MASK}${closed ? q : ''}`;
            });
    };

    return { body: v => body(v), headers, url, text };
};
