import { applyHostReady } from '@openchamber/sdk/ui';
import { isMine, type Board, type Connection, type Issue, type Page, type Work } from '../shared.ts';
import { boardView, type View } from './board.ts';
import { initialPrompt, trackTurn, transmit } from './chat.ts';
import { capture, clearDetail, detail } from './detail.ts';
import { checkConflict, createIssue } from './forms.ts';
import { button, call, close, current, dialog, el, footer, host, label, main, nav, notice, popup, report, row, select } from './ui.ts';

let site = '', planning = '';
let navigation = 0, refreshId = 0, chatRevision = 0;
let list: Page<Board> = { items: [], partial: false };
let board = '', backlog = false, mine = false;
let view: View = 'Kanban';
let work: Work | undefined;
let reading: Issue | undefined;
let back = { left: 0, top: 0, key: '' };
const chat = el('small');
const scope = el('small');
const promptKey = 'prompt';

function setup(keepDraft = false) {
  navigation++;
  current.connection = reading = work = undefined;
  board = '';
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
  board = String(list.items[0]?.id ?? '');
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
  const picker = select('Board', list.items.map(b => [String(b.id), b.name]), board);
  picker.onchange = () => {
    board = picker.value;
    view = 'Kanban';
    backlog = false;
    void load().catch(report);
  };
  const period = select('Work', [['current', 'Current work'], ['backlog', 'Backlog']], backlog ? 'backlog' : 'current');
  period.onchange = () => { backlog = period.value === 'backlog'; void load().catch(report); };
  const filter = el('input');
  filter.type = 'checkbox';
  filter.checked = mine;
  filter.onchange = () => { mine = filter.checked; renderBoard(); };
  const assigned = label('Assigned to me', filter);
  assigned.className = 'filter';
  const views = row();
  views.classList.add('views');
  for (const name of ['Kanban', 'List', 'Epics'] as const) {
    const b = button(name, () => {
      view = name;
      for (const item of views.children) item.setAttribute('aria-pressed', String(item === b));
      renderBoard();
    }, 'plain');
    b.setAttribute('aria-pressed', String(view === name));
    views.append(b);
  }
  const tools = row(picker, period, button('Refresh', manualRefresh), button('Create issue', () => createIssue(refresh, picker), 'primary end'));
  nav.replaceChildren(tools, row(views, assigned, scope));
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
  if (!work || reading) return;
  const data = work;
  const count = mine ? data.items.filter(i => isMine(i, current.connection!.user)).length : data.items.length;
  scope.textContent = [data.scope, `${count} ${count === 1 ? 'issue' : 'issues'}`, (data.partial || list.partial) && 'Partial data', data.warning].filter(Boolean).join(' · ');
  main.replaceChildren(boardView(data, view, mine, open, refresh));
  if (pos) restore(pos);
  else main.scrollTo(0, 0);
}
async function load(returning = false) {
  navigation++;
  reading = undefined;
  clearDetail();
  notice();
  scope.textContent = '';
  controls();
  if (returning && work) renderBoard(back);
  else {
    work = undefined;
    main.replaceChildren(el('p', board ? 'Loading…' : list.partial ? 'Partial board list. Try refreshing.' : 'No accessible boards'));
  }
  if (board) await refresh();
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
    if (!list.items.some(b => String(b.id) === board)) {
      board = String(list.items[0]?.id ?? '');
      return load();
    }
    if (work) renderBoard(position());
    controls();
  }
  await refresh();
}
async function refresh(created?: string) {
  if (!current.connection) return;
  const request = navigation, serial = ++refreshId;
  const issue = reading;
  const [boardResult, detailResult] = await Promise.allSettled([
    board ? call<Work>('/work', { board, backlog }) : undefined,
    issue ? call<Issue>('/issue', { key: issue.key }) : undefined,
  ]);
  if (request !== navigation || serial !== refreshId) return;
  const changed = boardResult.status === 'fulfilled' && JSON.stringify(work) !== JSON.stringify(boardResult.value);
  if (changed) work = boardResult.value;
  if (created) return open(created);
  if (!issue) {
    // Keep focus and any drag in progress across unchanged background reads.
    if (changed) renderBoard(position());
    else if (!work && boardResult.status === 'rejected') main.replaceChildren(el('p', 'Board unavailable. Select another board or refresh.'));
  } else if (detailResult.status === 'fulfilled' && detailResult.value) {
    const latest = detailResult.value;
    checkConflict(latest);
    if (JSON.stringify(issue) !== JSON.stringify(latest)) {
      const pos = position();
      reading = latest;
      clearDetail();
      main.replaceChildren(detail(latest, mine, open, refresh));
      restore(pos);
    }
  } else if (detailResult.status === 'rejected') throw detailResult.reason;
  if (boardResult.status === 'rejected') throw boardResult.reason;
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
  if (!pending && board) void refresh().catch(report);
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
