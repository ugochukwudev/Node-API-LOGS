import { matchesPattern, pathOf, RoutePattern } from './filter';

/** What to keep of a body: everything (masked), nothing, or only these fields. */
export type BodyKeep = 'all' | 'none' | string[];

export interface BodyRule {
    /** Routes this rule covers: exact paths, prefixes ending in '*', or RegExps. */
    routes: RoutePattern[];
    /** Request body. Default 'all'. */
    request?: BodyKeep;
    /** Response body. Default 'all'. */
    response?: BodyKeep;
}

export const NOT_KEPT = '[not kept for this route]';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    Object.prototype.toString.call(value) === '[object Object]';

const isEmpty = (value: unknown) =>
    value === undefined || value === null || value === '' ||
    (isPlainObject(value) && !Object.keys(value).length) || (Array.isArray(value) && !value.length);

/** `data.user.id` out of a body; arrays are walked element by element. */
const pick = (value: unknown, path: string[]): unknown => {
    if (!path.length) return value;
    if (Array.isArray(value)) return value.map(v => pick(v, path));
    if (!isPlainObject(value) || !Object.prototype.hasOwnProperty.call(value, path[0])) return undefined;
    return pick(value[path[0]], path.slice(1));
};

const merge = (into: Record<string, unknown>, path: string[], value: unknown) => {
    if (value === undefined) return;
    if (path.length === 1) {
        into[path[0]] = value;
        return;
    }
    const child = isPlainObject(into[path[0]]) ? into[path[0]] as Record<string, unknown> : {};
    into[path[0]] = child;
    merge(child, path.slice(1), value);
};

export const keepBody = (keep: BodyKeep | undefined, value: unknown): unknown => {
    if (!keep || keep === 'all' || isEmpty(value)) return value;
    if (keep === 'none') return NOT_KEPT;
    const only = (item: unknown): unknown => {
        if (!isPlainObject(item)) return NOT_KEPT;
        const out: Record<string, unknown> = {};
        for (const field of keep) {
            const path = field.split('.');
            merge(out, path, pick(item, path));
        }
        return out;
    };
    return Array.isArray(value) ? value.map(only) : only(value);
};

const validKeep = (keep: unknown, where: string) => {
    if (keep === undefined || keep === 'all' || keep === 'none') return;
    if (Array.isArray(keep) && keep.every(k => typeof k === 'string' && /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(k))) return;
    throw new Error(`node-api-logs: ${where} must be 'all', 'none' or a list of field names like ['status', 'data.id']`);
};

/** First matching rule wins. Throws at startup on a malformed rule. */
export const createBodyPolicy = (rules: BodyRule[] = []) => {
    rules.forEach((rule, i) => {
        if (!rule || !Array.isArray(rule.routes) || !rule.routes.length) {
            throw new Error(`node-api-logs: bodies[${i}].routes must list at least one route`);
        }
        validKeep(rule.request, `bodies[${i}].request`);
        validKeep(rule.response, `bodies[${i}].response`);
    });
    return (url: string): BodyRule | undefined => {
        if (!rules.length) return undefined;
        const path = pathOf(url);
        return rules.find(rule => rule.routes.some(p => matchesPattern(path, p)));
    };
};
