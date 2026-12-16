import { IncomingMessage } from 'http';
import net from 'net';

/** Set by the Fastify adapter: Fastify's proxy-aware ip, for the raw request the dashboard sees. */
export const CLIENT_IP = Symbol.for('node-api-logs.clientIp');

/** `::ffff:1.2.3.4` (IPv4 seen through an IPv6 socket) -> `1.2.3.4`. */
export const cleanIp = (ip: string | undefined) => (ip ? ip.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1') : ip);

/**
 * The client's address as your framework sees it. With Express this is `req.ip`,
 * which follows your `trust proxy` setting: the address your own proxies saw,
 * not the first (client-supplied, easily faked) X-Forwarded-For value.
 */
export const clientIp = (req: IncomingMessage & { ip?: string }): string =>
    cleanIp((req as any)[CLIENT_IP] || req.ip || req.socket?.remoteAddress) || 'unknown';

/** The whole X-Forwarded-For chain, kept as evidence; never trusted for decisions. */
export const forwardedChain = (req: IncomingMessage): string | null => {
    const value = req.headers['x-forwarded-for'];
    const chain = Array.isArray(value) ? value.join(', ') : value;
    return chain ? chain.slice(0, 500) : null;
};

export const DASHBOARD_IPS_ENV = 'node_api_logger_dashboardIps';

/**
 * Only these addresses may open the dashboard: single IPs or CIDR ranges,
 * IPv4 or IPv6. Returns null when there's no allowlist. Throws on a bad entry.
 */
export const createIpAllowlist = (explicit?: string[]) => {
    const list = explicit ?? (process.env[DASHBOARD_IPS_ENV] ? process.env[DASHBOARD_IPS_ENV]!.split(',') : undefined);
    const entries = (list || []).map(s => String(s).trim()).filter(Boolean);
    if (!entries.length) return null;
    const blocks = new net.BlockList();
    for (const entry of entries) {
        const [addr, bits] = entry.split('/');
        const type = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
        const prefix = bits === undefined ? null : Number(bits);
        if (!type || (prefix !== null && (!Number.isInteger(prefix) || prefix < 0 || prefix > (type === 'ipv4' ? 32 : 128)))) {
            throw new Error(`node-api-logs: "${entry}" in dashboardIps isn't an IP address or CIDR range`);
        }
        if (prefix === null) blocks.addAddress(addr, type);
        else blocks.addSubnet(addr, prefix, type);
    }
    return (ip: string) => {
        const type = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null;
        return !!type && blocks.check(ip, type);
    };
};
