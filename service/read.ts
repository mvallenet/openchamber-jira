import type { Card, Children, Comment, Issue, Page, Reference, Status, User } from '../shared.ts';
import { agile, api, check, id, invalid, Jira, key, Problem } from './http.ts';
import { content, shareSource } from './content.ts';

type RawIssue = {
  id: string; key: string;
  fields: {
    [field: string]: unknown;
    status: Status; summary: string; project: { key: string }; assignee: User | null;
    priority?: { name: string }; issuetype: { name: string; subtask: boolean };
    epic?: Reference; description: string | null; updated: string; labels?: string[];
    components?: { name: string }[]; attachment?: Issue['attachments']; subtasks?: RawIssue[];
    issuelinks?: { type: { inward: string; outward: string }; inwardIssue?: RawIssue; outwardIssue?: RawIssue }[];
  };
  renderedFields?: { description?: string };
};
type RawComment = Omit<Comment, 'source' | 'html'> & { body: string; renderedBody?: string };
export const epicLinkType = 'com.pyxis.greenhopper.jira:gh-epic-link';
export async function epicFields(jira: Jira) {
  const list: { id: string; schema?: { custom?: string } }[] = await jira.get(`${api}/field`);
  const find = (type: string) => {
    const matches = list.filter(f => f.schema?.custom === type && /^customfield_\d+$/.test(f.id));
    return matches.length === 1 ? matches[0].id : undefined;
  };
  return { link: find(epicLinkType), status: find('com.pyxis.greenhopper.jira:gh-epic-status') };
}
export function user(u: User): User {
  check(u && typeof u.name === 'string' && u.name, invalid, 502);
  return { name: u.name, key: u.key, displayName: u.displayName || u.name };
}
function reference(row: RawIssue) {
  return { key: key(row.key), summary: row.fields?.summary ?? '' };
}
function card(row: RawIssue, field?: string): Card {
  const f = row.fields;
  check(f?.status?.id && f.issuetype && f.project?.key && typeof f.summary === 'string', invalid, 502);
  const parent = f.epic?.key || (field && f[field]);
  return {
    ...reference(row), id: id(row.id), project: f.project.key, type: f.issuetype.name, updated: f.updated,
    status: f.status, assignee: f.assignee ? user(f.assignee) : null,
    priority: f.priority?.name ?? '', subtask: !!f.issuetype.subtask,
    epic: parent ? { key: key(parent), summary: f.epic?.summary ?? '' } : undefined,
  };
}
export async function cards(jira: Jira, path: string, field: string | undefined, jql: string, startAt: number, limit: number): Promise<Page<Card>> {
  const fields = ['project', 'issuetype', 'summary', 'status', 'assignee', 'priority', 'epic', 'updated', field].filter(Boolean).join(',');
  const page = await jira.pages<RawIssue>(path, 'issues', { fields, ...(jql && { jql }) }, startAt, limit);
  return { ...page, items: page.items.map(row => card(row, field)) };
}
export async function childrenPage(jira: Jira, issue: string, startAt: number, field?: string): Promise<Children> {
  const page = await cards(jira, `${agile}/epic/${key(issue)}/issue`, field, '', startAt, 100);
  const direct = page.items.filter(c => !c.subtask);
  const items = [...new Map(direct.map(c => [c.id, c])).values()];
  const children: Children = { ...page, items, partial: page.partial || items.some(c => !c.status.statusCategory?.key) };
  if (page.next && !startAt && field && !children.partial) {
    // Count over the whole Epic without downloading the remaining children.
    const jql = `cf[${field.slice('customfield_'.length)}] = ${issue} AND issuetype in standardIssueTypes()`;
    const count = async (clause: string) => (await jira.get(`${api}/search`, { jql: jql + clause, maxResults: '0' })).total;
    try {
      const [total, done] = await Promise.all([count(''), count(' AND statusCategory = Done')]);
      const loadedDone = items.filter(c => c.status.statusCategory.key === 'done').length;
      if (Number.isSafeInteger(total) && Number.isSafeInteger(done) && done >= loadedDone && total - done >= items.length - loadedDone)
        children.progress = { total, done };
    } catch (e) {
      if (e instanceof Problem && [401, 429].includes(e.status)) throw e;
    }
  }
  return children;
}
export async function comments(jira: Jira, issue: string): Promise<Page<Comment>> {
  const page = await jira.pages<RawComment>(`${api}/issue/${key(issue)}/comment`, 'comments', { expand: 'renderedBody' });
  const items = page.items.map(c => ({
    id: id(c.id), author: user(c.author), updated: c.updated, visibility: c.visibility,
    ...content(c.body, c.renderedBody, jira.site),
  }));
  return { items, partial: page.partial || new Set(items.map(c => c.id)).size !== items.length };
}
export async function readIssue(jira: Jira, issue: string, sharing = false): Promise<Issue> {
  const [{ link: field }, row, messages] = await Promise.all([
    epicFields(jira), jira.get(`${api}/issue/${key(issue)}`, { expand: 'renderedFields', fields: '*all,-comment,-worklog' }) as Promise<RawIssue>,
    comments(jira, issue),
  ]);
  check(row.key === issue, 'Issue key changed. Reopen the current issue in Jira.', 409);
  const base = card(row, field);
  const f = row.fields;
  if (base.epic && !base.epic.summary) {
    try {
      const parent = await jira.get(`${api}/issue/${base.epic.key}`, { fields: 'summary' });
      if (parent.key === base.epic.key) base.epic.summary = parent.fields.summary;
    } catch (e) {
      // The Epic Link can be readable even when its Epic is restricted.
      if (!(e instanceof Problem && [403, 404].includes(e.status))) throw e;
    }
  }
  let children: Children | undefined;
  if (!sharing && base.type === 'Epic') {
    try {
      children = await childrenPage(jira, issue, 0, field);
    } catch (e) {
      if (e instanceof Problem && [401, 429].includes(e.status)) throw e;
      children = { items: [], partial: true };
    }
  }
  const description = content(f.description, row.renderedFields?.description, jira.site);
  if (sharing) {
    for (const field of [description, ...messages.items]) {
      field.source = shareSource(field.source);
      field.html = '';
    }
  }
  return {
    ...base, url: `${jira.site}/browse/${issue}`, updated: f.updated, children,
    description, comments: messages,
    labels: f.labels ?? [], components: (f.components ?? []).map(c => c.name),
    attachments: (f.attachment ?? []).map(a => ({ id: id(a.id), filename: a.filename })),
    links: (f.issuelinks ?? []).flatMap(l => l.inwardIssue ? [{ ...reference(l.inwardIssue), relation: l.type.inward }] :
      l.outwardIssue ? [{ ...reference(l.outwardIssue), relation: l.type.outward }] : []),
    subtasks: (f.subtasks ?? []).map(reference),
  };
}
