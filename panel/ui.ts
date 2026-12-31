import { connectHost, type SessionSnapshot } from '@openchamber/sdk';
import { MAX_INPUT, type Connection } from '../shared.ts';

export const host = connectHost();
export const current = {
  connection: undefined as Connection | undefined,
  session: null as SessionSnapshot | null, directory: '', page: false, saving: false,
  sender: crypto.randomUUID(),
};
export const main = document.querySelector('main')!;
export const nav = document.querySelector('nav')!;
export const footer = document.querySelector('footer')!;
export const dialog = document.querySelector('dialog')!;
const status = document.querySelector<HTMLElement>('#notice')!;

export function el<T extends keyof HTMLElementTagNameMap>(tag: T, value = '', cls = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = value;
  return node;
}
export function row(...children: HTMLElement[]) {
  const node = el('div', '', 'row');
  node.append(...children);
  return node;
}
export function notice(text = '', error = false) {
  const dest = dialog.open ? dialog.querySelector<HTMLElement>('[role=alert]')! : status;
  dest.textContent = text;
  dest.className = error ? 'error' : '';
  dest.hidden = !text;
}
export function report(error: unknown) {
  notice(error instanceof Error ? error.message : 'Operation failed.', true);
}
export function button(text: string, run: () => unknown, cls = '') {
  const node = el('button', text, cls);
  node.type = 'button';
  node.onclick = async () => {
    if (node.disabled) return;
    node.disabled = true;
    try { await run(); } catch (e) { report(e); } finally { node.disabled = false; }
  };
  return node;
}
export function select(name: string, options: [string, string][], value?: string) {
  const node = el('select');
  node.setAttribute('aria-label', name);
  for (const [v, label] of options) node.add(new Option(label, v));
  if (value !== undefined) node.value = value;
  return node;
}
export function label(text: string, control: HTMLElement) {
  const wrapper = el('label', text);
  control.setAttribute('aria-label', text);
  wrapper.append(control);
  return wrapper;
}
let dirty = false;
function mark(value: boolean) {
  dirty = value;
  if (current.page) host.reportPageDirty({ dirty, reason: 'Jira has unsaved input.' });
}
function cancel() {
  if (current.saving) return;
  if (!dirty) return close();
  const discard = dialog.querySelector<HTMLButtonElement>('.discard')!;
  discard.hidden = false;
  notice('Discard your changes or continue editing.');
}
export function close() {
  mark(false);
  dialog.close();
  dialog.replaceChildren();
}
dialog.oncancel = e => { e.preventDefault(); cancel(); };
dialog.oninput = () => {
  mark(true);
  dialog.querySelector<HTMLButtonElement>('.discard')!.hidden = true;
  const alert = dialog.querySelector('[role=alert]')!;
  if (current.connection && !alert.textContent?.startsWith('Conflict:') && !alert.textContent?.includes('unconfirmed')) notice();
};
export function popup(title: string, body: HTMLElement, action: HTMLButtonElement, url?: string) {
  const heading = el('h2', title);
  heading.id = 'dialog-title';
  const alert = el('div', '', 'error');
  alert.setAttribute('role', 'alert');
  const discard = button('Discard changes', close, 'discard');
  discard.hidden = true;
  const actions = row(action, button('Cancel', cancel), discard);
  if (url) actions.append(button('Open in Jira', () => host.openUrl(url), 'plain end'));
  mark(false);
  dialog.replaceChildren(heading, body, alert, actions);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  body.querySelector<HTMLElement>('input,textarea,select')?.focus();
}
export async function call<T>(path: string, input: object = {}): Promise<T> {
  const connection = current.connection?.id;
  const body = JSON.stringify({ connection, ...input });
  const bytes = new TextEncoder().encode(body);
  if (bytes.length > MAX_INPUT) throw new Error('Request too large. Open in Jira.');
  const res = await host.serviceRequest({ method: 'POST', path, ...(body.length > 64_000 ? { bytes } : { body }) })
    .catch(() => { throw new Error(path === '/save' ? 'Outcome unconfirmed. Check Jira before making another change.' :
      'Local service unavailable. Check extension permissions and reconnect.'); });
  if (connection !== current.connection?.id) throw new Error('Jira connection changed.');
  let data;
  try { data = JSON.parse(res.body); }
  catch { throw new Error(path === '/save' ? 'Outcome unconfirmed. Check Jira before making another change.' : 'Invalid service response.'); }
  if (res.status !== 200) {
    if (res.status === 401 && connection) window.dispatchEvent(new Event('disconnect'));
    throw new Error(data.error || 'Jira operation failed.');
  }
  return data;
}
