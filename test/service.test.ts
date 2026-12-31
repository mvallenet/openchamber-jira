import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { operations } from '../service/operations.ts';
import { destination } from '../service/http.ts';
import { planLabels, type Board, type Children, type Connection, type Epic, type Form, type Issue, type Page, type Saved, type Work } from '../shared.ts';
import { simulator, statuses } from './simulator.ts';

async function setup(t: TestContext) {
  const sim = await simulator();
  const dir = mkdtempSync(join(tmpdir(), 'jira-service-'));
  t.after(async () => { await sim.close(); rmSync(dir, { recursive: true, force: true }); });
  const settings = { site: sim.site, pat: sim.token, planning: 'DOM' };
  const restart = () => operations(dir, async () => ({ ...settings }));
  const execute = restart();
  const connection = await execute('/connect', { site: sim.site }) as Connection;
  const call = <T>(path: string, input: object = {}) => execute(path, { ...input, connection: connection.id }) as Promise<T>;
  const issue = (key = 'DOM-1') => call<Issue>('/issue', { key });
  const save = (input: object) => call<Saved>('/save', input);
  return { sim, dir, settings, restart, connection, call, save, issue };
}

test('only canonical HTTPS destinations and port-bound test credentials are accepted', () => {
  assert.equal(destination('https://JIRA.EXAMPLE.test:443/tools/jira/', 'opaque'), 'https://jira.example.test/tools/jira');
  for (const invalid of ['https://u:p@jira.test', 'https://jira.test/../a', 'https://jira.test/%2e', 'https://jira.test?url=1',
    'https://jira.test/#fragment', 'http://jira.test/', 'http://127.0.0.1:99/jira', 'https://jira.test/a\\b']) {
    assert.throws(() => destination(invalid, 'opaque'));
  }
  assert.throws(() => destination('http://127.0.0.1:99/jira', `loopback:100:${randomUUID()}`));
});

test('connection survives restart, rejects a changed context, does not persist or expose the token', async t => {
  const { sim, settings, dir, restart, connection } = await setup(t);
  assert.equal(connection.user.name, 'alex');
  assert.equal(connection.version, '9.12.0');
  const path = join(dir, 'connection.json');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert(!readFileSync(path, 'utf8').includes(sim.token));
  assert(!JSON.stringify(connection).includes(sim.token));
  assert.deepEqual(await restart()('/status', { site: sim.site }), connection);
  const reads = sim.requests.length;
  settings.site += '/elsewhere';
  await assert.rejects(restart()('/connect', { site: settings.site }), /pinned/);
  assert.equal(sim.requests.length, reads);
  settings.site = sim.site;
  settings.pat = sim.token.slice(0, -36) + randomUUID();
  await assert.rejects(restart()('/connect', { site: sim.site }), /Invalid or revoked/);
});

test('the first connection uses the site actually confirmed after a settings change', async t => {
  const sim = await simulator();
  const dir = mkdtempSync(join(tmpdir(), 'jira-confirm-'));
  t.after(async () => { await sim.close(); rmSync(dir, { recursive: true, force: true }); });
  let site = sim.site + '/previous';
  const run = operations(dir, async () => ({ site, pat: sim.token }));
  await assert.rejects(run('/status', { site }), /connect/);
  assert.equal(sim.requests.length, 0);
  site = sim.site;
  assert.equal((await run('/connect', { site }) as Connection).site, site);
  assert(sim.requests.every(r => ['/myself', '/serverInfo'].includes(r.path)));
});

test('settings changes invalidate in-flight reads and the token cannot be echoed back', async t => {
  const { sim, settings, call, issue } = await setup(t);
  sim.issue.fields.description = sim.token;
  await assert.rejects(issue(), /Unexpected Jira response/);
  const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  sim.config.pause = async path => {
    if (path === '/board') { started.resolve(); await finish.promise; }
  };
  const pending = call('/boards');
  await started.promise;
  settings.site += '/other';
  finish.resolve();
  await assert.rejects(pending, /pinned/);
});

test('unauthorized paths, attachment escapes, redirects, access failures, loss and revocation', async t => {
  const { sim, call, issue } = await setup(t);
  const count = sim.requests.length;
  await assert.rejects(call('/request', { url: 'https://other.example.test', method: 'PUT' }), /Unknown/);
  await assert.rejects(issue('DOM-1/../secret'));
  await assert.rejects(call('/image', { attachment: '/secure/attachment/88/%2e%2e' }));
  await assert.rejects(call('/image', { attachment: 'https://outside.test/secure/attachment/88/a' }));
  assert.equal(sim.requests.length, count);
  await assert.rejects(call('/image', { attachment: '/secure/attachment/89/private.png' }), /Access denied/);
  sim.config.redirect = true;
  await assert.rejects(call('/boards'), /redirected/);
  sim.config.redirect = false;
  sim.config.offline = true;
  await assert.rejects(call('/boards'), /Cannot reach/);
  sim.config.offline = false;
  sim.config.revoked = true;
  await assert.rejects(call('/boards'), /revoked/);
  sim.config.revoked = false;
  await assert.rejects(call('/boards'), /Connection changed/);
});

test('board and Epic reads paginate, deduplicate, handle parallel sprints and expose partial coverage', async t => {
  const { sim, call, issue } = await setup(t);
  assert.equal((await call<Page<Board>>('/boards')).items.length, 7);
  const current = await call<Work>('/work', { board: 1 });
  assert.equal(current.items.length, 5);
  assert(!current.items.some(i => i.status.statusCategory.key === 'done' || i.type === 'Epic'));
  assert.deepEqual((await call<Work>('/work', { board: 1, mine: true })).items.map(i => i.key), ['DOM-1']);
  assert.deepEqual(current.statuses.map(s => s.id), ['10', '11', '12', '13']);
  assert.equal(current.scope, 'Sprint 42 · Operations · Docs');
  const backlog = await call<Work>('/work', { board: 1, backlog: true });
  assert.deepEqual(backlog.items.map(i => i.key), ['DOM-51', 'DOM-52']);
  assert(sim.requests.filter(r => r.path.endsWith('/backlog') || r.path.endsWith('/43/issue'))
    .every(r => new URLSearchParams(r.query).get('jql')?.includes('statusCategory != Done')));
  assert((await call<Work>('/work', { board: 2 })).items.some(i => i.key === 'DOM-1'));
  assert(sim.requests.filter(r => r.path.endsWith('/issue') || r.path.endsWith('/backlog'))
    .every(r => new URLSearchParams(r.query).get('jql')?.includes('issuetype != Epic')));
  const list = (backlog: boolean) => call<Work>('/work', { board: 1, view: 'List', backlog });
  assert((await list(false)).items.some(i => i.key === 'DOM-10'));
  assert((await list(true)).items.some(i => i.key === 'DOM-11'));
  const children = (await issue('DOM-10')).children!;
  assert.equal(children.partial, false);
  assert.equal(children.items.length, 8);
  const done = () => issue('DOM-10').then(i => i.children!.items.filter(c => c.status.statusCategory.key === 'done').length);
  assert.equal(await done(), 6);
  sim.issue.fields.status = statuses[3];
  assert.equal(await done(), 7);
  sim.config.incomplete = '/epic/DOM-10/issue';
  assert.equal((await issue('DOM-10')).children!.partial, true);
  sim.config.incomplete = '/issue/DOM-1/comment';
  assert.equal((await issue()).comments.partial, true);
  sim.config.incomplete = '/board';
  assert.equal((await call<Page<Board>>('/boards')).partial, true);
  assert.equal(sim.writes().length, 0);
});

test('the Epic directory skips completed Epics before paging and keeps Done children in detail', async t => {
  const { sim, call, issue } = await setup(t);
  const directory = (board: number, mine = false) => call<Page<Epic>>('/work', { board, view: 'Epics', mine });
  const start = sim.requests.length;
  const all = await directory(1);
  assert.deepEqual(all.items.map(e => e.key), ['DOM-10', 'DOM-11']);
  assert.equal(all.items[0].name, 'Release readiness');
  assert.deepEqual(sim.requests.slice(start).map(r => r.path), ['/board/1/epic', '/search']);
  assert.equal(new URLSearchParams(sim.requests[start].query).get('done'), 'false');
  assert.equal(new URLSearchParams(sim.requests[start + 1].query).get('jql'), 'id in (110,111)');
  assert.deepEqual((await directory(1, true)).items, [{ key: 'DOM-10', summary: 'Release readiness' }]);
  sim.rows.get('DOM-11')!.fields.assignee = sim.issue.fields.assignee;
  assert.deepEqual((await directory(1, true)).items.map(e => e.key), ['DOM-10', 'DOM-11']);
  assert.equal((await directory(2)).items.length, 1);
  assert.equal((await directory(3)).items[0].key, 'DOM-11');
  assert.deepEqual((await directory(5)).items, []);
  assert(!sim.requests.some(r => r.path.startsWith('/epic/')));
  assert.equal((await issue('DOM-10')).children?.items.length, 8);
});

test('Epic Status and workflow completion each hide an Epic, including under Assigned to me', async t => {
  const { sim, call } = await setup(t);
  const directory = async (mine: boolean) => (await call<Page<Epic>>('/work', { board: 1, view: 'Epics', mine })).items.map(e => e.key);
  const direct = sim.rows.get('DOM-11')!.fields;
  direct.assignee = sim.issue.fields.assignee;
  direct.customfield_17893!.value = 'Done';
  sim.issue.fields.assignee = null; // Only a completed child of DOM-10 is assigned to me.
  assert.deepEqual(await directory(false), ['DOM-10']);
  assert.deepEqual(await directory(true), ['DOM-10']);
  sim.rows.get('DOM-10')!.fields.status = statuses[3];
  assert.deepEqual(await directory(false), []);
  assert.deepEqual(await directory(true), []);
  assert.equal(sim.writes().length, 0);
});

test('5,000 issues: filter before paging, spend 100 rows at most, and continue into backlog last', async t => {
  const { sim, call } = await setup(t);
  const read = (cursor?: Work['next']) => call<Work>('/work', { board: 7, cursor });
  const queries = () => sim.requests.filter(r => r.path === '/board/7/issue').map(r => new URLSearchParams(r.query));
  const first = await read();
  assert.equal(first.items.length, 100);
  assert(first.next && !first.partial);
  assert.deepEqual(new Set(first.items.map(i => i.status.name)), new Set(['To Do', 'In Progress', 'Need Review']));
  assert.equal(queries().length, 1);
  assert.equal(queries()[0].get('maxResults'), '100');
  assert.match(queries()[0].get('jql')!, /statusCategory != Done AND issuetype != Epic AND \(fixVersion .* OR .*EMPTY\) AND status in \(15,16,17\)/);
  const second = await read(first.next);
  assert.equal(second.items.length, 100);
  assert.equal(second.items.findIndex(i => i.status.id === '14'), 25);
  assert.deepEqual(queries().slice(1).map(q => [q.get('startAt'), q.get('maxResults')]), [['100', '100'], ['0', '75']]);
  const third = await read(second.next);
  assert.equal(third.next, undefined);
  assert.equal(third.items.length, 45);
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map(i => i.id)).size, 245);
  const epics = await call<Page<Epic, Work['next']>>('/work', { board: 7, view: 'Epics' });
  assert.equal(epics.items.length, 100);
  assert(epics.next);
  assert.equal(epics.items[0].key, 'BIG-4655');
  const last = await call<Page<Epic>>('/work', { board: 7, view: 'Epics', cursor: epics.next });
  assert.deepEqual(last.items.map(i => i.key), ['BIG-4755']);
  assert.equal(last.next, undefined);
  const epicQueries = sim.requests.filter(r => r.path === '/board/7/epic').map(r => new URLSearchParams(r.query));
  assert.deepEqual(epicQueries.map(q => [q.get('startAt'), q.get('done')]), [['0', 'false'], ['100', 'false']]);
  assert.equal(sim.requests.filter(r => r.path === '/search').length, 2);
  assert.equal(queries().length, 4);
  await assert.rejects(call('/work', { board: 7, view: 'Epics', cursor: first.next }), /Board changed/);
  await assert.rejects(call('/work', { board: 7, view: 'List', cursor: first.next }), /Board changed/);
  await assert.rejects(call('/work', { board: 7, cursor: { ...first.next, startAt: -1 } }));
  await assert.rejects(call('/work', { board: 7, cursor: { source: 'other', startAt: 0 } }), /Board changed/);
});

test('a continuation can cross active sprints without resetting the 100-issue budget', async t => {
  const { sim, call } = await setup(t);
  for (let i = 0; i < 97; i++) sim.extraSprint.push({ ...sim.issue, key: `EX-${i + 1}`, id: String(1000 + i) });
  const first = await call<Work>('/work', { board: 1 });
  assert.equal(first.items.length, 100);
  assert.equal(first.items.at(-1)?.sprint, 'Operations');
  assert.equal(new URLSearchParams(sim.requests.at(-1)?.query).get('maxResults'), '1');
  assert(first.next);
  const last = await call<Work>('/work', { board: 1, cursor: first.next });
  assert.deepEqual(last.items.map(i => i.key), ['DOC-1', 'DOC-2']);
  assert.equal(last.next, undefined);
});

test('large Epics count every direct child without fetching every page', async t => {
  const { sim, issue, call } = await setup(t);
  for (let i = 0; i < 105; i++) {
    const key = `EX-${i + 1}`;
    sim.rows.set(key, { ...sim.issue, key, id: String(1000 + i) });
  }
  const children = (await issue('DOM-10')).children!;
  assert.deepEqual(children.progress, { done: 6, total: 113 });
  assert.equal(children.next, 100);
  assert.equal(sim.requests.filter(r => r.path === '/epic/DOM-10/issue').length, 1);
  const last = await call<Children>('/children', { key: 'DOM-10', startAt: children.next });
  assert.equal(last.next, undefined);
  assert.equal(new Set([...children.items, ...last.items].map(child => child.id)).size, 113);
});

test('search finds a board beyond the initial results without reading the full directory', async t => {
  const { sim, call } = await setup(t);
  for (let i = 0; i < 150; i++) sim.extraBoards.push({ id: 8 + i, name: `Team ${i}`, type: 'scrum' });
  const first = await call<Page<Board>>('/boards');
  assert.equal(first.next, 2);
  const matches = await call<Page<Board>>('/boards', { name: 'team 149' });
  assert.deepEqual(matches.items.map(b => b.id), [157]);
  assert.equal(sim.requests.filter(r => r.path === '/board').length, 2);
});

test('concurrent reads share the same requests, then back off on 429', async t => {
  const { sim, call } = await setup(t);
  await Promise.all([call('/boards'), call('/boards')]);
  assert.equal(sim.requests.filter(r => r.path === '/board').length, 4);
  sim.config.rateLimit = true;
  await assert.rejects(call('/boards'), /rate limit/);
  const before = sim.requests.length;
  await assert.rejects(call('/boards'), /rate limit/);
  assert.equal(sim.requests.length, before);
});

test('create metadata follows start/last pages without totals and fails closed on incomplete fields', async t => {
  const { sim, call, save } = await setup(t);
  const target = { type: '2', project: 'DOC' };
  const form = await call<Form>('/form', target);
  assert.equal(form.fields.at(-1)?.name, 'Audience');
  sim.config.incomplete = '/issue/createmeta/DOC/issuetypes/2';
  await assert.rejects(save({ ...target, action: 'create', values: { summary: 'Test' } }), /Incomplete create fields/);
  assert.equal(sim.writes().length, 0);
});

test('project-specific creation rules, independent priority, custom fields and preserved labels', async t => {
  const { sim, call, save } = await setup(t);
  const create = { action: 'create', type: '2', project: 'DOM' };
  const values = { summary: 'Plan', customfield_17892: 'Epic Name', priority: '2' };
  await assert.rejects(save({ ...create, values }), /quarter/);
  await assert.rejects(save({ ...create, values: { ...values, labels: ['low'] } }), /quarter/);
  await assert.rejects(save({ ...create, type: '3', values }), /Incident location/);
  assert.equal(sim.writes().length, 0);
  const doc = await save({ ...create, project: 'DOC', values: { ...values, customfield_17654: '5' } });
  assert.deepEqual(sim.rows.get(doc.key)?.fields.labels, []);
  const { key } = await save({ ...create, values: { ...values, labels: ['release', '2026Q4'] } });
  const row = sim.rows.get(key)!;
  for (const next of ['2027Q1', 'draft', 'low']) {
    const labels = row.fields.labels;
    await save({ action: 'edit', key, issueId: row.id, base: { labels }, values: { labels: planLabels(labels, next) } });
    assert.deepEqual(row.fields.labels, ['release', next]);
    assert.equal(row.fields.priority.name, 'High');
  }
  const fields = (await call<Form>('/form', { key: 'DOM-1' })).fields;
  assert.equal(fields.find(f => f.kind === 'epic')?.id, 'customfield_17891');
  sim.config.omitLink = true;
  await assert.rejects(save({ action: 'edit', key: 'DOM-1', issueId: '101', base: { customfield_17891: 'DOM-10' },
    values: { customfield_17891: key } }), /unavailable/);
});

test('field preflight blocks competing writes, preserves unrelated changes and reconciles lost responses', async t => {
  const { sim, save } = await setup(t);
  const edit = { action: 'edit', key: 'DOM-1', issueId: '101', values: { summary: 'New title' } };
  const base = { summary: sim.issue.fields.summary };
  sim.issue.fields.summary = 'Changed from CLI';
  await assert.rejects(save({ ...edit, base }), /Conflict/);
  assert.equal(sim.writes().length, 0);
  sim.config.dropResponse = true;
  const result = await save({ ...edit, base: { summary: 'Changed from CLI' } });
  assert.equal(result.reconciled, true);
  assert.equal(sim.issue.fields.summary, 'New title');
  assert.equal(sim.writes().length, 1);
  await assert.rejects(save({ action: 'create', project: 'DOM', type: '1', values: { summary: 'Ambiguous', priority: '1' } }),
    /unconfirmed.*Possible matches/);
  assert.equal(sim.writes().length, 2);
});

test('comment edits retain restrictions and recheck ownership, original text and visibility', async t => {
  const { sim, issue, save } = await setup(t);
  const [first, second] = (await issue()).comments.items;
  const edit = { action: 'comment', key: 'DOM-1', issueId: '101', comment: first.id, updated: first.updated,
    original: first.source, visibility: first.visibility, body: 'Adjusted.' };
  await assert.rejects(save({ ...edit, visibility: undefined }), /Conflict/);
  await assert.rejects(save({ ...edit, comment: second.id, original: second.source, visibility: undefined }), /permission/);
  await save(edit);
  assert.deepEqual(sim.writes()[0].body.visibility, { type: 'role', value: 'Developers' });
  await assert.rejects(save(edit), /Conflict/);
  assert.equal(sim.writes().length, 1);
});

test('workflow actions, stale status and required fields are verified before submitting', async t => {
  const { sim, save } = await setup(t);
  const move = { action: 'transition', key: 'DOM-1', issueId: '101', status: '11', to: '13', transition: '56',
    updated: sim.issue.fields.updated, values: {} };
  await assert.rejects(save(move), /Resolution/);
  await assert.rejects(save({ ...move, transition: '100' }), /no longer available/);
  await assert.rejects(save({ ...move, values: { resolution: '100' } }), /permitted value/);
  await assert.rejects(save({ ...move, status: '99', values: { resolution: '7' } }), /Conflict/);
  assert.equal(sim.writes().length, 0);
  await save({ ...move, values: { resolution: '7' } });
  assert.deepEqual(sim.writes()[0].body, { transition: { id: '56' }, fields: { resolution: { id: '7' } } });
});
