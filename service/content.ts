import { parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import type { Content } from '../shared.ts';

const tags = new Set('h1 h2 h3 h4 h5 h6 p br div span b strong em i u del strike s ins sub sup ul ol li dl dt dd pre code tt blockquote table caption thead tbody tr th td tfoot hr kbd'.split(' '));
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function hidden(node: Tree.Element) {
  return node.attrs.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && /^true$/i.test(a.value)) ||
    (node.tagName === 'input' && a.name === 'type' && /^(hidden|password)$/i.test(a.value)) ||
    (a.name === 'style' && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.value)));
}

// Keep wiki source intact outside hidden HTML, including unrecognized macros and code.
export function shareSource(text: string) {
  if (!text.includes('<')) return text;
  const excluded: [number, number][] = [];
  const pending = parseFragment(text, { sourceCodeLocationInfo: true }).childNodes.slice();
  while (pending.length) {
    const node = pending.pop()!;
    if ('tagName' in node && !hidden(node) && !['script', 'style', 'iframe', 'template', 'object', 'noscript'].includes(node.tagName)) {
      for (const child of node.childNodes) pending.push(child);
    } else if (!('value' in node) && node.sourceCodeLocation) {
      excluded.push([node.sourceCodeLocation.startOffset, node.sourceCodeLocation.endOffset]);
    }
  }
  let result = '', offset = 0;
  for (const [start, end] of excluded.sort((a, b) => a[0] - b[0])) {
    if (start >= offset) result += text.slice(offset, start);
    offset = Math.max(offset, end);
  }
  return result + text.slice(offset);
}

// Parse outside the browser so that even discarded nodes cannot initiate resource requests.
export function content(source: string | null, rendered: unknown, site: string): Content {
  const raw = source ?? '';
  let unsupported = false;
  const fallback = () => { unsupported = true; return ''; };
  function visit(node: Tree.ChildNode, depth: number): string {
    if ('value' in node) return escape(node.value);
    if (!('tagName' in node)) return '';
    const tag = node.tagName;
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
    if (depth > 64 || node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || hidden(node)) return fallback();
    const children = () => node.childNodes.map(n => visit(n, depth + 1)).join('');
    if (tag === 'img' || tag === 'a') {
      try {
        const value = attr(tag === 'img' ? 'src' : 'href');
        if (!value || /[\u0000-\u001f\\]/.test(value)) return fallback();
        const url = new URL(value, site + '/');
        if (url.username || url.password) return fallback();
        if (tag === 'a' && url.protocol === 'https:' &&
          ![...url.searchParams.keys()].some(k => /^(?:access_token|token|password|auth|api_key|signature)$/i.test(k)))
          return `<a href="${escape(url.href)}">${children()}</a>`;
        if (tag === 'img' && url.href.startsWith(site + '/secure/')) {
          const path = url.origin + url.pathname;
          const relative = path.slice(site.length);
          if (/^\/secure\/(?:thumbnail|attachment)\/\d+\/[^/]+$/.test(relative))
            return `<img data-attachment="${escape(relative)}" alt="${escape(attr('alt') || 'Jira attachment')}">`;
        }
      } catch { /* Invalid URL. */ }
      return fallback();
    }
    if (!tags.has(tag)) return fallback();
    if (tag === 'br' || tag === 'hr') return `<${tag}>`;
    return `<${tag}>${children()}</${tag}>`;
  }
  const html = typeof rendered === 'string' && rendered ?
    parseFragment(rendered).childNodes.map(n => visit(n, 0)).join('') :
    raw ? `<small>Source only · Open in Jira for formatting</small><pre>${escape(raw)}</pre>` : '';
  return { source: raw, html: html + (unsupported ? '<p class="fallback">Unsupported content · Open in Jira</p>' : '') };
}
