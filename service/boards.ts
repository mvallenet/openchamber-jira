import type { Board, BoardPage, Card, Epic, Status, Work } from '../shared.ts';
import { agile, api, check, id, invalid, Jira, key, offset } from './http.ts';
import { cards, epicField } from './read.ts';

const activeName = (name = '') => /^(todo|ready|inprogress|doing|indevelopment|needs?review|inreview|review)$/i.test(name.replace(/[\s_-]+/g, ''));

export async function boards(jira: Jira, name: unknown = '', startAt?: unknown) {
  check(typeof name === 'string' && name.length <= 255);
  const page = await jira.pages<Board>(`${agile}/board`, 'values', name ? { name } : {}, offset(startAt), 100);
  return { ...page, items: page.items.map(({ id, name, type }) => ({ id, name, type })) };
}

async function epics(jira: Jira, path: string, mine: boolean, startAt: number, cursor?: unknown) {
  const source = `${path}/${mine ? 'issue' : 'epic'}`;
  check(cursor === undefined || cursor === source, 'Board changed. Refresh to reload the first page.', 409);
  if (mine) {
    // Board epics have no assignee filter. Retain the parents of work assigned to me, too.
    const field = await epicField(jira);
    let jql = 'assignee = currentUser()';
    if (field) jql += ` AND (issuetype = Epic OR cf[${field.slice('customfield_'.length)}] is not EMPTY)`;
    const page = await cards(jira, source, field, jql, startAt, 100);
    const matches = new Map<string, Epic>();
    for (const issue of page.items) {
      if (issue.type === 'Epic') matches.set(issue.key, { key: issue.key, summary: issue.summary });
      else if (issue.epic && !matches.has(issue.epic.key)) matches.set(issue.epic.key, issue.epic);
    }
    return { items: [...matches.values()], partial: page.partial, next: page.next ? { source, startAt: page.next } : undefined };
  }
  const page = await jira.pages<{ id: number; key?: string; summary: string; name?: string; done?: boolean }>(
    source, 'values', {}, startAt, 100);
  // Older Data Center versions can omit keys from the board's Epic directory.
  const missing = page.items.filter(e => !e.key).map(e => id(e.id));
  const keys = new Map<string, string>();
  if (missing.length) {
    const refs = await jira.pages<{ id: string; key: string }>(`${api}/search`, 'issues',
      { jql: `id in (${missing})`, fields: 'key' }, 0, missing.length);
    for (const ref of refs.items) keys.set(id(ref.id), key(ref.key));
    page.partial ||= refs.partial;
  }
  const items: Epic[] = [];
  for (const epic of page.items) {
    const ref = epic.key || keys.get(String(epic.id));
    if (!ref) { page.partial = true; continue; }
    items.push({ key: key(ref), summary: epic.summary || epic.name || '', name: epic.name, done: epic.done });
  }
  return { items, partial: page.partial, next: page.next ? { source, startAt: page.next } : undefined };
}

export async function work(jira: Jira, input: Record<string, unknown>): Promise<BoardPage> {
  const path = `${agile}/board/${id(input.board)}`;
  const backlog = input.backlog === true, view = input.view ?? 'Kanban';
  const cursor = input.cursor;
  check(cursor === undefined || (cursor && typeof cursor === 'object' && 'source' in cursor && 'startAt' in cursor));
  let startAt = offset(cursor?.startAt);
  if (view === 'Epics') return epics(jira, path, input.mine === true, startAt, cursor?.source);
  check(view === 'Kanban' || view === 'List');
  const [config, all, field] = await Promise.all([
    jira.get(`${path}/configuration`), jira.get(`${api}/status`), epicField(jira),
  ]);
  check(Array.isArray(config.columnConfig?.columns) && Array.isArray(all), invalid, 502);
  const statuses = new Map<string, Status>();
  const available = new Map<string, Status>(all.map(s => [s.id, s]));
  const active = new Set<string>();
  const queued = new Set<string>();
  for (const column of config.columnConfig.columns) {
    const isBacklog = column.isBacklog || column.type === 'backlog' || /^backlog$/i.test(column.name?.trim());
    for (const s of column.statuses) {
      const statusId = id(s.id);
      const status = available.get(statusId) ?? s;
      statuses.set(statusId, status);
      if (status.statusCategory?.key === 'done') continue;
      if (isBacklog || /^backlog$/i.test(status.name?.trim())) queued.add(statusId);
      else if (activeName(status.name) || activeName(column.name)) active.add(statusId);
    }
  }
  // Use Jira categories on boards with entirely custom or translated workflow names.
  if (!active.size) for (const [statusId, status] of statuses) {
    if (!queued.has(statusId) && status.statusCategory?.key !== 'done') active.add(statusId);
  }
  const sources: { path: string; sprint?: string }[] = [];
  let partial = false;
  let scope = backlog ? 'Backlog' : 'Current work';
  let warning: string | undefined;
  const clauses = ['statusCategory != Done'];
  if (view === 'Kanban') clauses.push('issuetype != Epic');
  if (input.mine === true) clauses.push('assignee = currentUser()');
  const type = config.type ?? (await jira.get(path)).type;
  if (backlog) sources.push({ path: `${path}/backlog` });
  if (type === 'scrum') {
    const sprints = await jira.pages<{ id: number; name: string }>(`${path}/sprint`, 'values', { state: backlog ? 'future' : 'active' });
    partial ||= sprints.partial;
    for (const sprint of sprints.items)
      sources.push({ path: `${path}/sprint/${id(sprint.id)}/issue`, sprint: sprint.name });
    const names = sprints.items.map(s => s.name).join(' · ');
    scope = backlog ? ['Backlog', names].filter(Boolean).join(' · ') : names || 'No active sprint. Open Backlog to plan work.';
  } else if (!backlog) {
    const sub = config.subQuery?.query ?? config.subQuery?.jql ?? (typeof config.subQuery === 'string' ? config.subQuery : '');
    if (sub) clauses.push(`(${sub})`);
    sources.push({ path: `${path}/issue` });
    // Data Center does not always identify a separate Kanban backlog column.
    if (!queued.size) warning = 'Jira may include backlog work in these board results.';
  }

  const tiers = [active, queued].filter(ids => ids.size);
  if (!tiers.length) tiers.push(new Set());
  const queries = tiers.flatMap(ids => sources.map(s => ({
    ...s, ids, source: `${view}:${s.path}:${[...ids]}`,
    jql: [...clauses, ids.size && `status in (${[...ids]})`].filter(Boolean).join(' AND '),
  })));
  const first = cursor ? queries.findIndex(q => q.source === cursor.source) : 0;
  check(first >= 0, 'Board changed. Refresh to reload the first page.', 409);
  const unique = new Map<string, Card>();
  let remaining = 100;
  let next: Work['next'];
  for (const q of queries.slice(first)) {
    if (!remaining) { next = { source: q.source, startAt: 0 }; break; }
    const page = await cards(jira, q.path, field, q.jql, startAt, remaining);
    remaining -= page.items.length;
    for (const issue of page.items) {
      if (issue.status.statusCategory?.key === 'done' || (view === 'Kanban' && issue.type === 'Epic')) continue;
      if (q.ids.size && !q.ids.has(issue.status.id)) continue;
      if (!unique.has(issue.id)) unique.set(issue.id, { ...issue, sprint: q.sprint });
      statuses.set(issue.status.id, issue.status);
    }
    partial ||= page.partial;
    if (page.next) { next = { source: q.source, startAt: page.next }; break; }
    startAt = 0;
  }
  const items = [...unique.values()];
  const ordered = [...statuses.values()].filter(s => !queued.has(s.id) || items.some(i => i.status.id === s.id))
    .sort((a, b) => Number(queued.has(a.id)) - Number(queued.has(b.id)));
  return { items, statuses: ordered, partial, next, scope, warning };
}
