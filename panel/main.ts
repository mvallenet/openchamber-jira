import { applyHostReady } from '@openchamber/sdk/ui';
import { isMine, type Board, type Connection, type Issue, type Page, type Work } from '../shared.ts';
import { boardView, type View } from './board.ts';
import { initialPrompt, trackTurn, transmit } from './chat.ts';
import { capture, clearDetail, detail } from './detail.ts';
import { checkConflict, createIssue } from './forms.ts';
import { boardPicker } from './picker.ts';
import { button, call, close, current, dialog, el, footer, host, label, main, nav, notice, popup, report, row, select } from './ui.ts';

let site = '', planning = '';
let navigation = 0, refreshId = 0, chatRevision = 0;
let list: Page<Board> = { items: [], partial: false };
let board: Board | undefined;
let backlog = false, mine = false;
let view: View = 'Kanban';
const pages: Work[] = [];
let reading: Issue | undefined;
let back = { left: 0, top: 0, key: '' };
const chat = el('small');
const scope = el('small');
scope.setAttribute('role', 'status');
const more = button('Load more', async () => {
  notice();
  more.textContent = 'Loading…';
  try { await refresh(undefined, pages.length); }
  finally { more.textContent = 'Load more'; }
});
const promptKey = 'prompt';

function setup(keepDraft = false) {
  navigation++;
  current.connection = reading = board = undefined;
  pages.length = 0;
  list = { items: [], partial: false };
  mine = backlog = false;
  view = 'Kanban';
  clearDetail();
  if (keepDraft && dialog.open) {
    dialog.querySelector('button.primary')?.replaceWith(el('small', 'Copy your input before reconnecting.'));
  } else close();
  nav.replaceChildren(el('strong', 'Jira Software Data Center'));
  footer.replaceChildren();
  notice();
  main.replaceChildren(el('h1', 'Connect to Jira'), el('p', 'Set the site URL and personal access token in Settings → Extensions → Jira.'),
    el('p', /[@?#]/.test(site) ? 'Remove credentials, query and fragment.' : site || 'Site not configured'),
    button('Connect', () => connect(true), 'primary'));
}
async function connect(explicit: boolean) {
  const request = ++navigation;
  let connection: Connection;
  try { connection = await call<Connection>(explicit ? '/connect' : '/status', { site }); }
  catch (e) { if (explicit && request === navigation) report(e); return; }
  if (request !== navigation) return;
  current.connection = connection;
  const boards = await call<Page<Board>>('/boards');
  if (request !== navigation) return;
  list = boards;
  board = list.items[0];
  await load();
}

async function globalPrompt() {
  const request = navigation;
  const saved = await host.storage.get(promptKey);
  if (request !== navigation || dialog.open) return;
  const input = el('textarea');
  input.rows = 7;
  input.value = typeof saved === 'string' ? saved : initialPrompt;
  const body = el('div');
  body.append(label('Global prompt', input), el('small', 'Shared by both layouts and every Jira project. The saved issue follows on the next line.'));
  popup('Send to agent', body, button('Save prompt', async () => {
    if (!input.value.trim() || input.value.trim().length > 16_000) throw new Error('Enter a prompt of up to 16,000 characters.');
    await host.storage.set(promptKey, input.value.trim());
    close();
    notice('Global prompt saved.');
  }, 'primary'));
}
function controls() {
  const picker = boardPicker(list, board, async choice => {
    board = choice;
    view = 'Kanban';
    backlog = false;
    await load();
  });
  const period = select('Work', [['current', 'Current work'], ['backlog', 'Backlog']], backlog ? 'backlog' : 'current');
  period.onchange = () => { backlog = period.value === 'backlog'; void load().catch(report); };
  const filter = el('input');
  filter.type = 'checkbox';
  filter.checked = mine;
  filter.onchange = () => { mine = filter.checked; void load().catch(report); };
  const assigned = label('Assigned to me', filter);
  assigned.className = 'filter';
  const views = row();
  views.classList.add('views');
  for (const name of ['Kanban', 'List', 'Epics'] as const) {
    const b = button(name, () => {
      const reload = (name === 'Epics') !== (view === 'Epics');
      view = name;
      if (reload) return load();
      for (const item of views.children) item.setAttribute('aria-pressed', String(item === b));
      renderBoard();
    }, 'plain');
    b.setAttribute('aria-pressed', String(view === name));
    views.append(b);
  }
  const tools = row(picker, period, button('Refresh', manualRefresh), button('Create issue', () => createIssue(refresh, picker), 'primary end'));
  nav.replaceChildren(tools, row(views, assigned, scope, more));
  const c = current.connection!;
  footer.replaceChildren(el('small', `${c.user.displayName} · Jira ${c.version}`),
    button('Global prompt', globalPrompt, 'plain end'), button('Reconnect', setup, 'plain'));
}
function position() {
  return { left: main.scrollLeft, top: main.scrollTop, key: (document.activeElement as HTMLElement)?.dataset.issue ?? '' };
}
function restore(pos: typeof back) {
  main.scrollTo(pos.left, pos.top);
  if (pos.key) main.querySelector<HTMLElement>(`[data-issue="${CSS.escape(pos.key)}"]`)?.focus({ preventScroll: true });
}
function renderBoard(pos?: typeof back) {
  if (!pages.length || reading) return;
  const data = { ...pages[0], next: pages.at(-1)?.next, partial: pages.some(p => p.partial),
    items: [...new Map(pages.flatMap(p => p.items.map(i => [i.id, i] as const))).values()],
    statuses: [...new Map(pages.flatMap(p => p.statuses.map(s => [s.id, s] as const))).values()] };
  const count = mine ? data.items.filter(i => isMine(i, current.connection!.user)).length : data.items.length;
  more.hidden = !data.next;
  scope.textContent = [data.scope, `${count} ${count === 1 ? 'issue' : 'issues'}${data.next ? ' loaded' : ''}`,
    (data.partial || list.partial) && 'Partial data', data.warning].filter(Boolean).join(' · ');
  main.replaceChildren(boardView(data, view, mine, open, key => refresh(undefined, pageFor(key))));
  if (pos) restore(pos);
  else main.scrollTo(0, 0);
}
function pageFor(key: string) {
  return Math.max(0, pages.findIndex(page => page.items.some(i => i.key === key)));
}
async function load(returning = false) {
  navigation++;
  reading = undefined;
  clearDetail();
  notice();
  scope.textContent = '';
  more.hidden = true;
  controls();
  if (returning && pages.length) renderBoard(back);
  else {
    pages.length = 0;
    main.replaceChildren(el('p', board ? `Loading ${board.name}…` : list.partial ? 'Partial board list. Try refreshing.' : 'No accessible boards', 'empty'));
  }
  if (board) await refresh(undefined, returning ? pageFor(back.key) : 0);
}
async function open(key: string) {
  const request = ++navigation;
  const pos = reading ? back : { ...position(), key };
  const issue = await call<Issue>('/issue', { key });
  if (request !== navigation || dialog.open) return;
  // Invalidate handoffs started while the previous issue was still on screen.
  navigation++;
  back = pos;
  reading = issue;
  notice();
  clearDetail();
  nav.replaceChildren(button('Back', () => load(true)), el('strong', key, 'key'), button('Refresh', manualRefresh),
    button('Open in Jira', () => host.openUrl(issue.url), 'plain end'));
  main.replaceChildren(detail(issue, mine, open, refresh));
  main.scrollTo(0, 0);
  main.focus({ preventScroll: true });
  footer.replaceChildren(button('Send to agent', send, 'primary'), chat, button('Global prompt', globalPrompt, 'plain end'),
    el('small', 'Sends this issue and readable comments to your configured AI provider immediately.', 'wide'));
}
async function manualRefresh() {
  notice();
  if (!reading) {
    const request = navigation;
    const boards = await call<Page<Board>>('/boards');
    if (request !== navigation) return;
    list = boards;
    board = list.items.find(b => b.id === board?.id) ?? (list.next || list.partial ? board : list.items[0]);
    return load();
  }
  await refresh();
}
async function refresh(created?: string, page = 0) {
  if (!current.connection) return;
  if (created) return open(created);
  const request = navigation, serial = ++refreshId;
  const issue = reading;
  const stale = () => request !== navigation || serial !== refreshId;
  try {
    if (!issue) {
      if (!board) return;
      const cursor = pages[page - 1]?.next;
      const latest = await call<Work>('/work', { board: board.id, backlog, epics: view === 'Epics', mine, cursor });
      if (stale() || JSON.stringify(pages[page]) === JSON.stringify(latest)) return;
      if (JSON.stringify(pages[page]?.next) !== JSON.stringify(latest.next)) pages.length = page;
      pages[page] = latest;
      renderBoard(position());
      return;
    }
    const latest = await call<Issue>('/issue', { key: issue.key });
    if (stale()) return;
    checkConflict(latest);
    if (JSON.stringify(issue) !== JSON.stringify(latest)) {
      const pos = position();
      reading = latest;
      clearDetail();
      main.replaceChildren(detail(latest, mine, open, refresh));
      restore(pos);
    }
  } catch (e) {
    if (stale()) return;
    if (!issue && !pages.length) main.replaceChildren(el('p', 'Board unavailable. Select another board or refresh.'));
    throw e;
  }
}

async function send() {
  const issue = reading!;
  const cli = await transmit(issue, () => ({ revision: navigation + chatRevision, session: current.session?.id,
    directory: current.directory, busy: current.session?.busy }), async () => {
    const prompt = await host.storage.get(promptKey);
    const fresh = await call<Issue>('/handoff', { key: issue.key });
    return { fresh, prompt: typeof prompt === 'string' ? prompt : initialPrompt };
  }, text => host.prompt({ text, send: true }));
  notice(cli ? 'Sent a Jira CLI retrieval request.' : 'Sent to agent.');
}

let visible = false, activity = Date.now();
const active = () => visible && !document.hidden && Date.now() - activity < 120_000;
let pending = false;
function update() {
  pending = !active();
  if (!pending && board && !more.disabled) void refresh().catch(report);
}
function touch() {
  activity = Date.now();
  if (pending && active()) update();
}
new IntersectionObserver(entries => {
  visible = entries[0].isIntersecting;
  if (visible) touch();
}).observe(document.body);
for (const event of ['pointerdown', 'keydown', 'wheel', 'focusin', 'input']) document.addEventListener(event, touch, { passive: true });
document.onvisibilitychange = () => { if (!document.hidden) touch(); };
document.onselectionchange = () => capture(reading);
main.onscroll = () => capture(reading);
setInterval(update, 60_000);
const turn = trackTurn(() => {
  activity = Date.now();
  update();
});
window.addEventListener('disconnect', () => setup(true));
host.onReady(ctx => {
  applyHostReady(ctx, document.documentElement);
  current.page = ctx.surface === 'page';
  document.body.dataset.surface = ctx.surface;
});
host.onDirectory(directory => {
  if ((directory || '') !== current.directory) chatRevision++;
  current.directory = directory || '';
});
host.onSession(session => {
  const previous = current.session;
  if (previous?.id !== session?.id) turn(session?.id, '', 'reset');
  if (previous?.id !== session?.id || previous?.agent !== session?.agent || previous?.model !== session?.model) chatRevision++;
  current.session = session;
  chat.textContent = session ? [session.title || session.id, session.agent, session.model, session.busy && 'Busy'].filter(Boolean).join(' · ') : 'No chat';
});
host.onSessionLifecycle(({ sessionId, phase }) => turn(current.session?.id, sessionId, phase));
host.onServiceEvent(({ topic, data }) => {
  if (topic === 'changed' && data && typeof data === 'object' && 'connection' in data &&
    data.connection === current.connection?.id && data.sender !== current.sender) update();
});
host.onSettings(settings => {
  const next = settings.site?.trim() || '', projects = settings.planning ?? '';
  if (site === next && planning === projects && nav.childElementCount) return;
  site = next;
  planning = projects;
  setup(dialog.open);
  if (site && !dialog.open) void connect(false).catch(report);
});
