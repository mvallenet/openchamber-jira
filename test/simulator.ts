import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { User } from '../shared.ts';

export const me = { key: 'u1', name: 'alex', displayName: 'Alex Lee' };
const sam = { key: 'u2', name: 'sam', displayName: 'Sam Reed' };
export const statuses = ['Ready', 'In development', 'In review', 'Done', 'Backlog', 'To Do', 'In Progress', 'Need Review'].map((name, i) => ({
  id: String(10 + i), name, statusCategory: { key: ['new', 'indeterminate', 'indeterminate', 'done', 'new', 'new', 'indeterminate', 'indeterminate'][i] },
}));
export const summary = 'Check the release checklist';
export const source = 'Verify the deployment window.';
export const wikiLink = 'https://wiki.example.test/confluence/display/OPS/Runbook?view=full#check';
export const rich = `h2. Release review\n${source}\n* Review the alert rules.\n* Check dashboards.\n||Region||Owner||\n|West|Alex|\n{panel:title=Health}\n{code}\ncheck --ready\n{code}\n{panel}\n[Runbook|${wikiLink}]\n!chart.png!\n{unfamiliar:keep=this}`;
export const edited = 'Verify the deployment window and rollback time.';
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function render(text: string) {
  if (!text.startsWith('h2. Release review')) return `<p>${escape(text)}</p>`;
  return `<h2>Release review</h2><p>${escape(text.split('\n')[1])}</p>
    <ul><li>Review the alert rules.</li><li>Check dashboards.</li></ul>
    <table><tr><th>Region</th><th>Owner</th></tr><tr><td>West</td><td>Alex</td></tr></table>
    <div><strong>Health</strong><pre><code>check --ready</code></pre></div>
    <a href="${wikiLink}">Runbook</a>
    <img alt="Chart" src="/jira/secure/attachment/88/chart.png">
    <img alt="Restricted" src="/jira/secure/attachment/89/private.png">
    <img src="https://tracking.example.test/pixel"><iframe src="https://tracking.example.test/"></iframe>
    <script>HIDDEN-SCRIPT</script><div hidden>HIDDEN-TEXT</div><a href="javascript:alert(1)">Unsafe</a>`;
}
const boards = [
  { id: 1, name: 'Domain Board', type: 'scrum' }, { id: 2, name: 'Doctoring', type: 'kanban' },
  { id: 3, name: 'Between sprints', type: 'scrum' }, { id: 4, name: 'Restricted', type: 'kanban' },
  { id: 5, name: 'Empty', type: 'kanban' }, { id: 6, name: 'Unavailable', type: 'kanban' },
  { id: 7, name: 'Large board', type: 'kanban' },
];
const priorities = ['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((name, i) => ({ id: String(i + 1), name }));
const components = [{ id: '60', name: 'Platform' }, { id: '61', name: 'Design' }];
const types = [{ id: '1', name: 'Story' }, { id: '2', name: 'Epic' }, { id: '3', name: 'Incident' }];
const link = 'customfield_17891', epicName = 'customfield_17892', epicStatus = 'customfield_17893';
const meta = (fieldId: string, name: string, type = 'string', required = false, extra: object = {}) =>
  ({ name, fieldId, schema: { type }, required, operations: ['set'], ...extra });
const epicLink = meta(link, 'Epic Link', 'any', false, { schema: { type: 'any', custom: 'com.pyxis.greenhopper.jira:gh-epic-link' } });
function fields(project: string, type: string) {
  const rows = [
    meta('summary', 'Summary', 'string', true),
    type === '2' ? meta(epicName, 'Epic Name', 'string', true, { schema: { type: 'string', custom: 'com.pyxis.greenhopper.jira:gh-epic-label' } }) : epicLink,
    meta('description', 'Description'), meta('assignee', 'Assignee', 'user'),
    meta('priority', 'Priority', 'priority', true, { defaultValue: priorities[2], allowedValues: priorities }),
    meta('components', 'Components', 'array', false, { allowedValues: components }), meta('labels', 'Labels', 'array'),
  ];
  if (project === 'DOC') rows.push(meta('customfield_17654', 'Audience', 'option', true,
    { allowedValues: [{ id: '4', value: 'Editors' }, { id: '5', value: 'Authors' }] }));
  if (type === '3') rows.push(meta('customfield_17001', 'Incident location', 'geo', true));
  return rows;
}
function transitions(status: string) {
  const options = [
    { id: '54', name: 'Start', to: statuses[1], fields: {} },
    { id: '55', name: 'Request review', to: statuses[2], fields: {} },
    { id: '56', name: 'Resolve', to: statuses[3], fields: { resolution: meta('resolution', 'Resolution', 'resolution', true,
      { allowedValues: [{ id: '7', name: 'Fixed' }, { id: '9', name: 'Duplicate' }] }) } },
    { id: '57', name: 'Close without release', to: statuses[3], fields: {} },
    { id: '58', name: 'Return to queue', to: statuses[0], fields: {} },
  ];
  return options.filter(t => t.to.id !== status);
}
type Message = { id: string; author: User; body: string; renderedBody: string; updated: string; visibility?: { type: string; value: string } };
const message = (id: string, body: string, author = me): Message => ({ id, author, body, renderedBody: `<p>${escape(body)}</p>`, updated: '2026-10-12' });
function sample(key: string, title: string, status = 0, owner: User | null = sam, type = '1', parent = '') {
  return {
    id: String((key.startsWith('DOM') ? 100 : 200) + Number(key.split('-')[1])), key,
    fields: {
      summary: title, description: source, priority: priorities[1], assignee: owner,
      project: { key: key.split('-')[0] }, status: statuses[status], issuetype: { ...types.find(t => t.id === type)!, subtask: false },
      labels: ['release'], components: [components[0]], updated: '2026-10-12', [link]: parent || null, [epicName]: type === '2' ? title : '',
      [epicStatus]: type === '2' ? { value: status === 3 ? 'Done' : 'To Do' } : null,
      attachment: [] as { id: string; filename: string }[], issuelinks: [] as object[], subtasks: [] as object[],
    },
  };
}
type Row = ReturnType<typeof sample>;

export async function simulator(single = false) {
  const requests: { method: string; path: string; query: string; body: any }[] = [];
  const config = { revoked: false, redirect: false, incomplete: '', denied: false, rejectMove: false, dropResponse: false,
    rateLimit: false, omitLink: false, offline: false, pause: undefined as ((path: string) => Promise<void>) | undefined };
  const issue = sample('DOM-1', summary, 1, me, '1', single ? '' : 'DOM-10');
  const rows = new Map<string, Row>();
  const large = new Map<string, Row>();
  const extraSprint: Row[] = [];
  const extraBoards: typeof boards = [];
  const messages = new Map<string, Message[]>();
  rows.set(issue.key, issue);
  if (!single) {
    issue.fields.description = rich;
    issue.fields.attachment = [{ id: '88', filename: 'chart.png' }];
    issue.fields.issuelinks = [{ type: { outward: 'blocks' }, outwardIssue: { key: 'DOC-1', fields: { summary: 'Publish the runbook' } } }];
    issue.fields.subtasks = [{ key: 'DOM-9', fields: { summary: 'Check the footer' } }];
    for (const row of [
      sample('DOM-10', 'Release readiness', 1, sam, '2'), sample('DOM-11', 'Empty Epic', 0, sam, '2'),
      sample('DOM-12', 'Migrate the customer portal', 3, me, '2'),
      sample('DOM-2', 'Update the service map', 3, me, '1', 'DOM-10'), sample('DOM-3', 'Verify rollback', 3, sam, '1', 'DOM-10'),
      sample('DOM-4', 'Publish metrics', 3, sam, '1', 'DOM-10'), sample('DOM-5', 'Audit the test plan', 3, sam, '1', 'DOM-10'),
      sample('DOM-6', 'Archive the previous release', 3, sam, '1', 'DOM-10'), sample('DOM-7', 'Sign off builds', 3, sam, '1', 'DOM-10'),
      sample('DOM-8', 'Test failover', 0, sam, '1', 'DOM-10'), sample('DOM-9', 'Check the footer', 0, sam, '1', 'DOM-10'),
      sample('DOM-50', 'Long migration notes', 2), sample('DOM-51', 'Backlog item', 0, me, '1', 'DOM-12'), sample('DOM-52', 'Future sprint item'),
      sample('DOC-1', 'Publish the runbook'), sample('DOC-2', 'Review incident taxonomy', 2), sample('DOC-3', 'Write style guide', 3),
    ]) rows.set(row.key, row);
    rows.get('DOM-9')!.fields.issuetype.subtask = true;
    rows.get('DOM-50')!.fields.description = 'Large issue 🚀\n'.repeat(1450);
    rows.get('DOM-10')!.fields.labels.push('2026Q4');
    rows.get('DOM-12')!.fields[epicName] = 'Customer portal';
    messages.set('DOM-1', [
      { ...message('301', 'Check *staging* first.'), renderedBody: `<p>Check <strong>staging</strong> first.</p><a href="${wikiLink}">Runbook</a>`,
        visibility: { type: 'role', value: 'Developers' } },
      message('302', 'Confirm the timezone.', sam), message('303', 'The release is scheduled.', sam),
    ]);
    messages.set('DOM-50', [message('350', 'Migration started.'), message('351', 'Second batch complete.'), message('352', 'Archive available.')]);
  }
  let version = 0;
  const touch = (row: Row) => { row.fields.updated = `2026-10-12T10:${String(++version).padStart(2, '0')}:00Z`; };
  const change = (text: string) => { issue.fields.description = text; touch(issue); };
  const select = (...keys: string[]) => keys.map(k => rows.get(k)!).filter(Boolean);
  const cards = (items: Row[]) => items.map(({ id, key, fields: f }) => {
    const parent = f[link] && rows.get(f[link]);
    const epic = parent ? { key: parent.key, summary: parent.fields.summary, done: parent.fields[epicStatus]?.value === 'Done' } : null;
    return { id, key, fields: { ...f, description: undefined, epic } };
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const path = url.pathname.replace(/^\/jira\/rest\/(api\/2|agile\/1\.0)/, '');
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== `Bearer ${token}` || config.revoked) return json({}, 401);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw && JSON.parse(raw);
    const method = req.method!;
    requests.push({ method, path, query: url.search, body });
    if (config.pause) await config.pause(path);
    if (config.offline) return res.destroy();
    if (config.redirect) return res.writeHead(302, { location: 'https://outside.example.test/' }).end();
    if (config.rateLimit) return res.writeHead(429, { 'retry-after': '60' }).end();
    if (config.denied) return json({}, 403);
    const jql = url.searchParams.get('jql') ?? '';
    const page = (items: unknown[], field = 'values', cap = 2) => {
      const startAt = Number(url.searchParams.get('startAt'));
      const maxResults = Math.min(cap, Number(url.searchParams.get('maxResults') ?? cap));
      const values = config.incomplete === path && startAt ? [] : items.slice(startAt, startAt + maxResults);
      if (path.startsWith('/issue/createmeta/'))
        return json({ start: startAt, size: values.length, last: startAt + values.length === items.length, values });
      return json({ startAt, total: items.length, maxResults, [field]: values });
    };
    const issues = (items: Row[], cap = 100) => {
      if (jql.includes('cf[17891] is not EMPTY'))
        items = items.filter(i => (i.fields.issuetype.name === 'Epic' && i.fields.status.statusCategory.key !== 'done') || i.fields[link]);
      else if (jql.includes('statusCategory != Done')) items = items.filter(i => i.fields.status.statusCategory.key !== 'done');
      if (jql.includes('issuetype != Epic')) items = items.filter(i => i.fields.issuetype.name !== 'Epic');
      if (jql.includes('assignee = currentUser()')) items = items.filter(i => i.fields.assignee?.key === me.key);
      const ids = /status in \(([\d,]+)\)/.exec(jql)?.[1].split(',');
      if (ids) items = items.filter(i => ids.includes(i.fields.status.id));
      return page(cards(items), 'issues', cap);
    };
    const epics = (items: Row[], omitKey = false) => page(items.filter(i => i.fields.issuetype.name === 'Epic')
      .map(({ id, key, fields: f }) => ({ id: Number(id), key: omitKey ? undefined : key,
        summary: f.summary, name: f[epicName], done: f[epicStatus]?.value === 'Done' }))
      .filter(e => !url.searchParams.has('done') || String(e.done) === url.searchParams.get('done')), 'values', 100);
    const success = (data?: unknown) => {
      if (config.dropResponse) return res.destroy();
      if (!data) return res.writeHead(204).end();
      return json(data, 201);
    };
    const reject = (name: string, text: string) => json({ errors: { [name]: text } }, 400);
    switch (path) {
      case '/myself': return json(me);
      case '/serverInfo': return json({ version: '9.12.0' });
      case '/status': return json(statuses);
      case '/field': return json([{ ...epicLink, id: link }, { id: epicStatus, schema: { custom: 'com.pyxis.greenhopper.jira:gh-epic-status' } }]);
      case '/project': return json([{ key: 'DOM', name: 'Domain' }, { key: 'DOC', name: 'Documentation' }]);
      case '/user/assignable/search': return json([me, sam].filter(u => u.name.includes(url.searchParams.get('username') || '')));
      case '/mypermissions': return json({ permissions: { ADD_COMMENTS: { havePermission: true }, EDIT_OWN_COMMENTS: { havePermission: true } } });
      case '/board': {
        const name = url.searchParams.get('name')?.toLowerCase() ?? '';
        const choices = single ? boards.slice(0, 1) : [...boards, ...extraBoards];
        return page(choices.filter(b => b.name.toLowerCase().includes(name)));
      }
      case '/board/2': return json(boards[1]);
      case '/board/1/epic': return epics([...rows.values()]);
      case '/board/2/epic': return epics(select('DOM-10'));
      case '/board/3/epic': return epics(select('DOM-11'), true);
      case '/board/5/epic': return epics([]);
      case '/board/1/issue': return issues([...rows.values()]);
      case '/board/3/sprint': return page([]);
      case '/board/1/sprint': return page(url.searchParams.get('state') === 'future' ? [{ id: 43, name: 'Sprint 43' }] :
        [{ id: 42, name: 'Sprint 42' }, ...single ? [] : [{ id: 44, name: 'Operations' }, { id: 45, name: 'Docs' }]]);
      case '/board/1/sprint/42/issue': return issues([...select('DOM-1', 'DOM-2', 'DOM-3', 'DOM-10', 'DOM-8'), ...extraSprint]);
      case '/board/1/sprint/43/issue': return issues(select('DOM-52'));
      case '/board/1/sprint/44/issue': return issues(select('DOM-2', 'DOM-4', 'DOM-5', 'DOM-50'));
      case '/board/1/sprint/45/issue': return issues(select('DOC-1', 'DOC-2'));
      case '/board/1/backlog': return issues([...select('DOM-51', 'DOM-11'), ...[...rows.values()].filter(r => Number(r.id) > 500)]);
      case '/board/3/backlog': case '/board/2/backlog': return issues(select('DOM-51'));
      case '/board/5/issue': return issues([]);
      case '/board/2/issue':
        if (!jql.includes('issuetype = Epic') && !jql.includes('(fixVersion in unreleasedVersions() OR fixVersion is EMPTY)')) return json({}, 400);
        return issues(select('DOC-1', 'DOC-2', 'DOC-3', 'DOM-1', 'DOM-6', 'DOM-7', 'DOM-8', 'DOM-50'));
      case '/board/7/epic':
      case '/board/7/issue':
      case '/board/7/backlog':
        if (!large.size) for (let i = 1; i <= 5000; i++) {
          const item = sample(`BIG-${i}`, `Large board issue ${i}`, i <= 4654 ? 3 : i <= 4875 ? 4 : 5 + i % 3,
            sam, i >= 4654 && i <= 4755 ? '2' : '1');
          large.set(item.key, item);
        }
        if (path.endsWith('/epic')) return epics([...large.values()]);
        return issues([...large.values()].filter(r => path.endsWith('issue') || r.fields.status.id === '14'));
      case '/jira/secure/attachment/88/chart.png':
        return res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
      case '/jira/secure/attachment/89/private.png': return json({}, 403);
      case '/search': {
        const refs = /^(id|key) in \(([\w,-]+)\)$/.exec(jql);
        if (refs) {
          const values = new Set(refs[2].split(','));
          const matches = [...rows.values(), ...large.values()].filter(r => values.has(refs[1] === 'id' ? r.id : r.key));
          const fields = url.searchParams.get('fields')!.split(',');
          return page(matches.map(({ id, key, fields: f }) => ({ id, key,
            fields: Object.fromEntries(Object.entries(f).filter(([field]) => fields.includes(field))) })), 'issues', 100);
        }
        if (url.searchParams.get('maxResults') !== '0') return json({ issues: [...rows.values()] });
        const parent = /^cf\[17891\] = (\w+-\d+) AND issuetype in standardIssueTypes\(\)/.exec(jql)?.[1];
        if (!parent) return json({}, 400);
        const members = [...rows.values()].filter(r => r.fields[link] === parent && !r.fields.issuetype.subtask);
        return json({ total: members.filter(r => !jql.includes('statusCategory = Done') || r.fields.status.id === '13').length, issues: [] });
      }
    }
    const configId = /^\/board\/(\d+)\/configuration$/.exec(path)?.[1];
    if (configId) {
      if (configId === '4' || configId === '6') return json({}, configId === '4' ? 403 : 503);
      const board = boards[Number(configId) - 1];
      return json({ ...board, type: configId === '2' ? undefined : board.type,
        subQuery: { query: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY' },
        columnConfig: { columns: (configId === '7' ? [
          { name: 'Backlog', statuses: [statuses[4]] }, { name: 'Current', statuses: statuses.slice(5) },
          { name: 'Done', statuses: [statuses[3]] },
        ] : [
          { name: 'Ready', statuses: [statuses[0]] }, { name: 'Doing', statuses: statuses.slice(1, 3) },
          { name: 'Done', statuses: [statuses[3]] },
        ]).map(c => ({ ...c, statuses: c.statuses.map(({ id }) => ({ id })) })) } });
    }
    const epic = /^\/epic\/([\w-]+)\/issue$/.exec(path)?.[1];
    if (epic) {
      const members = [...rows.values()].filter(r => r.fields[link] === epic);
      return issues(members.length ? [...members, members[0]] : [], members.length > 100 ? 100 : 2);
    }
    const create = /^\/issue\/createmeta\/(\w+)\/issuetypes(?:\/(\d+))?$/.exec(path);
    if (create) return page(create[2] ? fields(create[1], create[2]) : types);
    const apply = (row: Row, values: any) => {
      const f = row.fields;
      if ('priority' in values) values.priority = priorities.find(p => p.id === values.priority.id);
      if ('assignee' in values) values.assignee = [me, sam].find(u => u.name === values.assignee?.name) ?? null;
      if ('components' in values) values.components = components.filter(c => values.components.some((v: { id: string }) => v.id === c.id));
      Object.assign(f, values);
      touch(row);
    };
    if (path === '/issue' && method === 'POST') {
      const { project, issuetype, ...values } = body.fields;
      if (!values.summary || (issuetype.id === '2' && !values[epicName])) return reject('summary', 'Summary and Epic Name are separate.');
      if (project.key === 'DOC' && !values.customfield_17654) return reject('Audience', 'Choose an audience.');
      const row = sample(`${project.key}-${500 + rows.size}`, values.summary, 0, null, issuetype.id);
      row.fields.description = '';
      row.fields.labels = [];
      row.fields.components = [];
      apply(row, values);
      rows.set(row.key, row);
      return success({ id: row.id, key: row.key });
    }
    const match = /^\/issue\/([\w-]+)(?:\/(\w+)(?:\/(\d+))?)?$/.exec(path);
    const row = match && (rows.get(match[1]) ?? large.get(match[1]));
    if (!match || !row) return json({}, 404);
    const f = row.fields;
    switch (match[2]) {
      case 'editmeta': return json({ fields: Object.fromEntries(fields(f.project.key, f.issuetype.id)
        .filter(m => !config.omitLink || m.fieldId !== link).map(m => [m.fieldId, m])) });
      case 'transitions': {
        const moves = transitions(f.status.id);
        if (method === 'GET') return json({ transitions: moves });
        const move = moves.find(t => t.id === body.transition.id);
        if (!move || config.rejectMove) return reject('status', 'Workflow validator rejected this move.');
        if (move.id === '56' && !body.fields.resolution?.id) return reject('resolution', 'Resolution is required.');
        f.status = move.to;
        touch(row);
        return success();
      }
      case 'comment': {
        const list = messages.get(row.key) || [];
        if (method === 'GET') return page(list, 'comments');
        if (method === 'POST') {
          const item = message(String(400 + list.length), body.body);
          list.push(item);
          messages.set(row.key, list);
          touch(row);
          return success(item);
        }
        const item = list.find(m => m.id === match[3]);
        if (!item || item.author !== me || JSON.stringify(body.visibility) !== JSON.stringify(item.visibility)) return json({}, 403);
        touch(row);
        Object.assign(item, { body: body.body, renderedBody: render(body.body), updated: f.updated });
        return success(item);
      }
      case undefined:
        if (method === 'GET') return json({ ...row, renderedFields: { description: render(f.description ?? '') } });
        if (method === 'PUT') {
          apply(row, structuredClone(body.fields));
          return success();
        }
    }
    return json({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const token = `loopback:${port}:${randomUUID()}`;
  const site = `http://127.0.0.1:${port}/jira`;
  return { token, site, config, requests, issue, rows, extraSprint, extraBoards, messages, change, writes: () => requests.filter(r => r.method !== 'GET'),
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
