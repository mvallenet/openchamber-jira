import type { Board, Card, Page, Status, Work } from '../shared.ts';
import { agile, api, check, id, invalid, Jira } from './http.ts';
import { cards, epicField } from './read.ts';

export async function boards(jira: Jira) {
  const page = await jira.pages<Board>(`${agile}/board`, 'values');
  return { ...page, items: page.items.map(({ id, name, type }) => ({ id, name, type })) };
}

export async function work(jira: Jira, board: unknown, backlog: boolean): Promise<Work> {
  const path = `${agile}/board/${id(board)}`;
  const [config, all, field] = await Promise.all([
    jira.get(`${path}/configuration`), jira.get(`${api}/status`), epicField(jira),
  ]);
  check(Array.isArray(config.columnConfig?.columns) && Array.isArray(all), invalid, 502);
  const statuses = new Map<string, Status>();
  const available = new Map<string, Status>(all.map(s => [s.id, s]));
  const queued = new Set<string>();
  for (const column of config.columnConfig.columns) {
    for (const s of column.statuses) {
      const status = available.get(id(s.id)) ?? s;
      if (column.isBacklog || column.type === 'backlog') queued.add(status.id);
      if (backlog || !queued.has(status.id)) statuses.set(status.id, status);
    }
  }
  const unique = new Map<string, Card>();
  let partial = false;
  let scope = backlog ? 'Backlog' : 'Current work';
  let warning: string | undefined;
  function add(page: Page<Card>, sprint?: string) {
    partial ||= page.partial;
    for (const issue of page.items) {
      if (!backlog && queued.has(issue.status.id)) continue;
      if (!unique.has(issue.id)) unique.set(issue.id, { ...issue, sprint });
      statuses.set(issue.status.id, issue.status);
    }
  }
  const type = config.type ?? (await jira.get(path)).type;
  if (backlog) add(await cards(jira, `${path}/backlog`, field));
  if (type === 'scrum') {
    const sprints = await jira.pages<{ id: number; name: string }>(`${path}/sprint`, 'values', { state: backlog ? 'future' : 'active' });
    partial ||= sprints.partial;
    for (const sprint of sprints.items)
      add(await cards(jira, `${path}/sprint/${id(sprint.id)}/issue`, field), sprint.name);
    const names = sprints.items.map(s => s.name).join(' · ');
    scope = backlog ? ['Backlog', names].filter(Boolean).join(' · ') : names || 'No active sprint. Open Backlog to plan work.';
  } else if (!backlog) {
    const jql = config.subQuery?.query ?? config.subQuery?.jql ?? (typeof config.subQuery === 'string' ? config.subQuery : '');
    add(await cards(jira, `${path}/issue`, field, jql));
    // Data Center does not always identify a separate Kanban backlog column.
    if (!queued.size) warning = 'Jira may include backlog work in these board results.';
  }
  return { items: [...unique.values()], statuses: [...statuses.values()], partial, scope, warning };
}
