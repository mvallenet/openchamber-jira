import { planningLabel, quarter, same, type Choice, type Field, type Form, type Transition, type User, type Value } from '../shared.ts';
import { api, check, id, invalid, Jira, key, Problem } from './http.ts';
import { epicFields, epicLinkType } from './read.ts';

type Option = { id?: string; name?: string; displayName?: string; value?: string };
type Meta = {
  fieldId: string; name: string; required?: boolean; operations?: string[];
  schema?: { type: string; custom?: string; items?: string };
  defaultValue?: unknown; hasDefaultValue?: boolean; allowedValues?: (Option | string)[];
};
const epicNameType = 'com.pyxis.greenhopper.jira:gh-epic-label';
const projectKey = (value: unknown) => {
  check(typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value), 'Invalid project.');
  return value;
};
export async function projects(jira: Jira): Promise<Choice[]> {
  const rows: { key: string; name: string }[] = await jira.get(`${api}/project`);
  return rows.map(p => ({ id: p.key, name: `${p.key} · ${p.name}` }));
}
export async function types(jira: Jira, project: unknown): Promise<Choice[]> {
  const result = await jira.pages<Choice & { subtask?: boolean }>(`${api}/issue/createmeta/${projectKey(project)}/issuetypes`, 'values');
  check(!result.partial, 'Incomplete issue types. Open in Jira.');
  return result.items.filter(t => !t.subtask).map(t => ({ id: id(t.id), name: t.name }));
}
export async function users(jira: Jira, input: Record<string, unknown>): Promise<Choice[]> {
  check(typeof input.term === 'string' && input.term.length <= 255);
  const rows: User[] = await jira.get(`${api}/user/assignable/search`, {
    ...(input.key ? { issueKey: key(input.key) } : { project: projectKey(input.project) }),
    username: input.term, maxResults: '100',
  });
  return rows.map(u => ({ id: u.name, name: `${u.displayName} (${u.name})` }));
}
function option(value: Option | string): Choice {
  if (typeof value === 'string') return { id: value, name: value };
  return { id: String(value.id ?? value.name ?? value.value ?? ''), name: value.displayName || value.name || value.value || String(value.id) };
}
function kind(meta: Meta, link?: string): Field['kind'] {
  const { fieldId: field, schema, operations } = meta;
  if (operations && !operations.includes('set')) return 'unsupported';
  if (field === 'description') return 'wiki';
  if (field === 'summary' || schema?.custom === epicNameType) return 'text';
  if (field === 'labels') return 'labels';
  if (field === 'assignee') return 'user';
  if (schema?.custom === epicLinkType) return field === link && operations?.includes('set') ? 'epic' : 'unsupported';
  if (meta.allowedValues?.length && !schema?.custom?.endsWith(':cascadingselect')) return schema?.type === 'array' ? 'multi' : 'select';
  if (schema?.type === 'number' || schema?.type === 'date') return schema.type;
  if (schema?.type === 'string' && (!schema.custom || /:(textfield|textarea|url)$/.test(schema.custom)))
    return schema.custom?.endsWith(':textarea') ? 'wiki' : 'text';
  return 'unsupported';
}
function describe(meta: Meta, raw: unknown, link?: string): Field {
  let type = kind(meta, link);
  const options = meta.allowedValues?.map(option);
  let value: Value;
  if (type === 'labels' || type === 'multi') value = Array.isArray(raw) ? raw.map(v => option(v).id) : [];
  else if (type === 'user') value = (raw as User)?.name ?? '';
  else if (type === 'select') value = raw == null ? '' : option(raw as Option).id;
  else value = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
  // A retired option must not be dropped when editing an unrelated field.
  if ((type === 'select' || type === 'multi') && [value].flat().some(id => id && !options?.some(o => o.id === id)))
    type = 'unsupported';
  return { id: meta.fieldId, name: type === 'epic' ? 'Epic Link' : meta.name, kind: type, options, value,
    required: !!meta.required && !(meta.hasDefaultValue && meta.defaultValue == null) };
}
function metadata(fields: Record<string, Meta>): Meta[] {
  check(fields && typeof fields === 'object', invalid);
  return Object.entries(fields).map(([fieldId, meta]) => ({ ...meta, fieldId }));
}
const editable = new Set(['summary', 'description', 'priority', 'components', 'labels', 'assignee']);
const skip = new Set(['project', 'issuetype']);
type Model = Form & { meta: Meta[]; project: string; issueId?: string };

export async function model(jira: Jira, input: Record<string, unknown>, planning: string[]): Promise<Model> {
  let meta: Meta[], project: string, type: string, issueId: string | undefined;
  let values: Record<string, unknown> | undefined;
  const { link } = await epicFields(jira);
  if (input.key !== undefined) {
    const path = `${api}/issue/${key(input.key)}`;
    const [row, edit] = await Promise.all([jira.get(path), jira.get(`${path}/editmeta`)]);
    check(row.key === input.key, 'Issue moved. Reopen it in Jira.', 409);
    issueId = id(row.id);
    project = row.fields.project.key;
    type = row.fields.issuetype.name;
    values = row.fields;
    meta = metadata(edit.fields).filter(f => editable.has(f.fieldId) || f.fieldId === link || f.schema?.custom === epicNameType);
  } else {
    project = projectKey(input.project);
    const typeId = id(input.type);
    const selected = (await types(jira, project)).find(t => t.id === typeId);
    check(selected, 'Issue type unavailable for this project.');
    type = selected.name;
    const result = await jira.pages<Meta>(`${api}/issue/createmeta/${project}/issuetypes/${typeId}`, 'values');
    check(!result.partial, 'Incomplete create fields. Open in Jira.');
    meta = result.items.filter(f => !skip.has(f.fieldId));
  }
  const dom = planning.includes(project) && type === 'Epic';
  const fields = meta.map(f => describe(f, values ? values[f.fieldId] : f.defaultValue, link));
  if (dom && !values && !fields.some(f => f.kind === 'labels'))
    fields.push({ id: 'labels', name: 'Labels (required for DOM planning)', kind: 'unsupported', value: [], required: true });
  const linkUnavailable = !!values && type !== 'Epic' && !fields.some(f => f.kind === 'epic');
  return { project, fields, meta, planning: dom, issueId, updated: values?.updated as string | undefined, linkUnavailable };
}

export async function transitions(jira: Jira, issue: string) {
  const { transitions } = await jira.get(`${api}/issue/${key(issue)}/transitions`, { expand: 'transitions.fields' });
  check(Array.isArray(transitions), invalid);
  return transitions.map((action): Transition & { meta: Meta[] } => {
    const meta = metadata(action.fields);
    return { id: id(action.id), name: action.name, to: action.to, meta,
      fields: meta.map(f => describe(f, f.defaultValue)) };
  });
}

export const conflict = 'Conflict: Jira changed. Your input is preserved. Compare it with the latest issue before trying again.';
export async function encode(jira: Jira, form: Pick<Model, 'fields' | 'meta'>, input: Record<string, unknown>, edit = false) {
  const values = input.values;
  check(values && typeof values === 'object' && !Array.isArray(values));
  const base = input.base as Record<string, unknown> | undefined;
  const result: Record<string, unknown> = {};
  for (const field of form.fields) {
    if (!edit && field.required && !Object.hasOwn(values, field.id)) throw new Problem(`${field.name} is required. Open in Jira if unavailable.`);
  }
  for (const [name, value] of Object.entries(values)) {
    const field = form.fields.find(f => f.id === name);
    const meta = form.meta.find(m => m.fieldId === name);
    check(meta && field && field.kind !== 'unsupported' && /^[a-zA-Z][\w]*$/.test(name), `${field?.name || name} is unavailable. Open in Jira.`);
    if (edit) check(same(base?.[name], field.value), conflict, 409);
    const required = `${field.name} is required.`;
    if (field.kind === 'multi' || field.kind === 'labels') {
      check(Array.isArray(value) && value.every(v => typeof v === 'string'));
      check(!field.required || value.length, required);
      if (field.kind === 'labels') {
        check(value.every(l => l && !/\s/.test(l)), 'Labels cannot contain spaces.');
        result[name] = value;
      } else result[name] = value.map(v => allowed(meta, v));
      continue;
    }
    check(typeof value === 'string');
    check(value.trim() || !field.required, required);
    if (!value) {
      result[name] = null;
    } else if (field.kind === 'select') result[name] = allowed(meta, value);
    else if (field.kind === 'user') {
      const options = await users(jira, { ...input, term: value });
      check(options.some(o => o.id === value), 'Choose an assignable user.');
      result[name] = { name: value };
    } else if (field.kind === 'epic') {
      const epic = await jira.get(`${api}/issue/${key(value)}`, { fields: 'issuetype' });
      check(epic.key === value && epic.fields.issuetype.name === 'Epic' && value !== input.key, 'Select an existing Epic.');
      result[name] = value;
    } else if (field.kind === 'number') {
      check(value.trim() && Number.isFinite(Number(value)), `Enter a number for ${field.name}.`);
      result[name] = Number(value);
    } else result[name] = value;
  }
  return result;
}
function allowed(meta: Meta, value: string) {
  const selected = meta.allowedValues?.find(v => option(v).id === value);
  check(selected, `${meta.name}: choose a permitted value.`);
  if (typeof selected === 'string') return selected;
  return selected.id != null ? { id: String(selected.id) } : selected.value ? { value: selected.value } : { name: selected.name };
}
export function verifyPlanning(form: Model, fields: Record<string, unknown>) {
  if (!form.planning || (form.issueId && !Object.hasOwn(fields, 'labels'))) return;
  const labels = fields.labels;
  check(Array.isArray(labels), 'Set the planning quarter before creating this Epic.');
  const selected = labels.filter(planningLabel);
  check(selected.length === 1 && (form.issueId || quarter.test(selected[0])),
    'Choose one planning label. New Epics require a quarter such as 2026Q4.');
}
