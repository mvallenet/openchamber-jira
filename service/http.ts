import { request as http } from 'node:http';
import { request as https } from 'node:https';
import * as tls from 'node:tls';
import { KEY, type Page } from '../shared.ts';

export class Problem extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
export function check(value: unknown, message = 'Invalid Jira request.', status = 400): asserts value {
  if (!value) throw new Problem(message, status);
}
export function id(value: unknown) {
  check(/^\d+$/.test(String(value)) && (typeof value === 'string' || typeof value === 'number'));
  return String(value);
}
export function offset(value: unknown = 0) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647);
  return value;
}
export function key(value: unknown) {
  check(typeof value === 'string' && KEY.test(value), 'Invalid issue key.');
  return value;
}
export const invalid = 'Unexpected Jira response. Check the site URL and permissions.';
const badSite = 'Set the canonical HTTPS Jira URL including its context path, without credentials, query or fragment.';
const roots = typeof tls.getCACertificates === 'function' ?
  [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] : undefined;

export function destination(raw: string, pat: string) {
  check(raw && pat && /^[!-~]+$/.test(pat), 'Set the Jira site and personal access token in Settings → Extensions → Jira.', 401);
  check(/^https?:\/\/[^/?#\\@\s%]+(?:\/[\w.~!-]+)*\/?$/.test(raw) && !/\/\.{1,2}(?:\/|$)/.test(raw), badSite);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Problem(badSite); }
  // Only an ephemeral, port-bound loopback fixture credential may use plain HTTP.
  if (url.protocol !== 'https:') check(raw.startsWith(`http://127.0.0.1:${url.port}/`) && url.port &&
    pat.startsWith(`loopback:${url.port}:`) && /^loopback:\d+:[a-f0-9-]{36}$/.test(pat), badSite);
  return url.href.replace(/\/$/, '');
}

function failure(status: number, data: Buffer) {
  if (status === 400 || status === 422) {
    try {
      const { errorMessages = [], errors = {} } = JSON.parse(data.toString());
      const detail = [...errorMessages, ...Object.entries(errors).map(([k, v]) => `${k}: ${v}`)].join(' ');
      if (detail) return new Problem(`Jira rejected the change: ${detail.slice(0, 1500)}`, status);
    } catch { /* Non-JSON proxy error. */ }
  }
  const messages: Record<number, string> = {
    400: 'Jira rejected the request. Check the fields and workflow.',
    401: 'Invalid or revoked Jira token. Set a new token and reconnect.',
    403: 'Access denied. Check your Jira permissions.',
    404: 'Missing or restricted in Jira. Check the destination and permissions.',
    409: 'Conflict: Jira changed. Reload before editing again.',
    429: 'Jira rate limit reached. Wait before refreshing.',
  };
  return new Problem(messages[status] ?? (status >= 300 && status < 400 ?
    'Jira redirected the request. Check the canonical URL and authentication.' : 'Jira is unavailable.'), status);
}

export const api = '/rest/api/2';
export const agile = '/rest/agile/1.0';
type Query = Record<string, string>;
type Response = { data: Buffer; type: string };

export class Jira {
  site: string;
  #pat: string;
  #resume = 0;
  #reads = new Map<string, Promise<Response>>();
  constructor(site: string, pat: string) {
    this.site = destination(site, pat);
    this.#pat = pat;
  }
  invalidate() { this.#reads.clear(); }
  checkSafe(data: unknown) { check(!JSON.stringify(data).includes(this.#pat), invalid, 502); }
  async #request(path: string, method: string, payload?: object, image = false): Promise<Response> {
    const url = new URL(this.site + path);
    check(url.href.startsWith(this.site + '/'));
    if (Date.now() < this.#resume) throw failure(429, Buffer.alloc(0));
    const request = url.protocol === 'https:' ? https : http;
    const body = payload && Buffer.from(JSON.stringify(payload));
    const limit = image ? 4_000_000 : 12_000_000;
    try {
      // No redirect handling and no pooled socket retries, including for writes.
      return await new Promise<Response>((resolve, reject) => {
        const req = request(url, {
          agent: false, ca: roots, rejectUnauthorized: true, signal: AbortSignal.timeout(12_000), method,
          headers: { authorization: `Bearer ${this.#pat}`, accept: image ? 'image/*' : 'application/json',
            ...(body && { 'content-type': 'application/json', 'content-length': body.length }) },
        }, res => {
          const status = res.statusCode ?? 500;
          if (status === 429) {
            const after = res.headers['retry-after'] ?? '60';
            const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
            this.#resume = Math.max(this.#resume, until || Date.now() + 60_000);
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('error', reject);
          res.on('data', chunk => {
            size += chunk.length;
            if (size > limit) {
              reject(new Problem('Jira response exceeds the local size limit.', 413));
              res.destroy();
            } else chunks.push(chunk);
          });
          res.on('end', () => {
            const data = Buffer.concat(chunks);
            if (data.includes(this.#pat)) return reject(new Problem(invalid, 502));
            if (status < 200 || status >= 300) {
              const error = failure(status, data);
              return reject(error.message.includes(this.#pat) ? new Problem(invalid, 502) : error);
            }
            resolve({ data, type: (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() });
          });
        });
        req.on('error', reject);
        req.end(body);
      });
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem('Cannot reach Jira. Check the network, VPN and trusted TLS roots.', 503);
    }
  }
  #get(path: string, image = false) {
    const pending = this.#reads.get(path);
    if (pending) return pending;
    const read = this.#request(path, 'GET', undefined, image).finally(() => {
      if (this.#reads.get(path) === read) this.#reads.delete(path);
    });
    this.#reads.set(path, read);
    return read;
  }
  #json({ data, type }: Response) {
    if (!data.length) return null;
    check(type === 'application/json', invalid, 502);
    try {
      const parsed = JSON.parse(data.toString());
      this.checkSafe(parsed);
      return parsed;
    } catch { throw new Problem(invalid, 502); }
  }
  async get(path: string, query: Query = {}) {
    const data = this.#json(await this.#get(`${path}?${new URLSearchParams(query)}`));
    check(data && typeof data === 'object', invalid, 502);
    return data;
  }
  async write(path: string, method: 'PUT' | 'POST', payload: object) {
    try { return this.#json(await this.#request(path, method, payload)); }
    finally { this.invalidate(); }
  }
  async image(path: string) {
    check(/^\/secure\/(?:thumbnail|attachment)\/\d+\/(?!\.{1,2}$)[^\\/?#\x00-\x1f]+$/.test(path) && !/%(?:2e|2f|5c|25)/i.test(path));
    const { data, type } = await this.#get(path, true);
    check((type === 'image/png' && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
      (type === 'image/jpeg' && data.subarray(0, 3).toString('hex') === 'ffd8ff') ||
      (type === 'image/gif' && /^GIF8[79]a$/.test(data.subarray(0, 6).toString())) ||
      (type === 'image/webp' && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP'));
    return { type, base64: data.toString('base64') };
  }
  async pages<T>(path: string, field: string, query: Query = {}, startAt = 0, limit = Infinity): Promise<Page<T>> {
    const items: T[] = [];
    let total: number | undefined;
    for (let page = 0; page < 200; page++) {
      try {
        const start = startAt + items.length;
        const size = Math.min(100, limit - items.length);
        const data = await this.get(path, { ...query, startAt: String(start), maxResults: String(size) });
        const rows = data[field];
        check(Array.isArray(rows) && rows.length <= limit - items.length, invalid, 502);
        // Scoped create metadata uses start/last; Agile pages use startAt/isLast.
        const offset = data.startAt ?? data.start;
        const last = data.isLast ?? data.last;
        if ((offset !== undefined && offset !== start) || (total !== undefined && data.total !== total)) break;
        if (Number.isInteger(data.total)) total = data.total;
        items.push(...rows);
        const end = startAt + items.length;
        if (total !== undefined && end >= total)
          return { items, partial: end !== total || last === false };
        if (last === true) return { items, partial: total !== undefined && total > end };
        if (!rows.length) break;
        // Respect a lower site page size on large collections instead of chasing every page.
        if (items.length === limit || (limit < Infinity && (total === undefined || total > startAt + limit)))
          return { items, partial: false, next: end };
        if (total === undefined && last !== false) break;
      } catch (e) {
        if (!items.length || (e instanceof Problem && [401, 403, 429].includes(e.status))) throw e;
        break;
      }
    }
    return { items, partial: true };
  }
}
