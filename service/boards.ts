import type { Board, Card, Status, Work } from '../shared.ts';
import { agile, api, check, id, invalid, Jira, offset } from './http.ts';
import { cards, epicField } from './read.ts';

const activeName = (name = '') => /^(todo|ready|inprogress|doing|indevelopment|needs?review|inreview|review)$/i.test(name.replace(/[\s_-]+/g, ''));

export async function boards(jira: Jira, name: unknown = '', startAt?: unknown) {
  check(typeof name === 'string' && name.length <= 255);
  const page = await jira.pages<Board>(`${agile}/board`, 'values', name ? { name } : {}, offset(startAt), 100);
  return { ...page, items: page.items.map(({ id, name, type }) => ({ id, name, type })) };
}

export async function work(jira: Jira, input: Record<string, unknown>): Promise<Work> {
  const path = `${agile}/board/${id(input.board)}`;
  const backlog = input.backlog === true, epics = input.epics === true;
  const cursor = input.cursor;
  check(cursor === undefined || (cursor && typeof cursor === 'object' && 'source' in cursor && 'startAt' in cursor));
  let startAt = offset(cursor?.startAt);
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
  const clauses: string[] = [];
  if (!epics) clauses.push('statusCategory != Done');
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

  const tiers = epics ? [] : [active, queued].filter(ids => ids.size);
  if (!tiers.length) tiers.push(new Set());
  const queries = tiers.flatMap(ids => sources.map(s => ({
    ...s, ids, source: `${s.path}:${[...ids]}`,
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
      if (!epics && issue.status.statusCategory?.key === 'done') continue;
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
