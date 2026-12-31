import { planLabels, planningLabel, quarter, same, type Card, type Choice, type Comment, type Field, type Form,
  type Issue, type Saved, type Transition, type Value, type Values } from '../shared.ts';
import { button, call, close, current, dialog, el, label, notice, popup, report, row, select } from './ui.ts';
import { wiki } from './wiki.ts';

type Reload = (key?: string) => Promise<void>;
type Target = { key?: string; project?: string; type?: string };
const options = (choices: Choice[]): [string, string][] => choices.map(c => [c.id, c.name]);

function assignee(field: Field, target: Target) {
  const box = el('div');
  const initial = String(field.value);
  const choose = select(field.name, [['', 'Unassigned'], ...(initial ? [[initial, initial] as [string, string]] : [])], initial);
  const term = el('input');
  term.type = 'search';
  term.placeholder = 'Name or username';
  term.setAttribute('aria-label', 'Find assignee');
  const find = button('Find', async () => {
    const users = await call<Choice[]>('/users', { ...target, term: term.value });
    const previous = choose.value;
    choose.replaceChildren(new Option('Unassigned', ''));
    if (previous && !users.some(u => u.id === previous)) choose.add(new Option(previous, previous));
    for (const u of users) choose.add(new Option(u.name, u.id));
    choose.value = previous;
    if (!users.length) notice('No assignable users found.');
    choose.focus();
  });
  term.onkeydown = e => { if (e.key === 'Enter') find.click(); };
  box.append(label(field.name, choose), row(term, find));
  return { box, read: () => choose.value };
}

function planning(field: Field, edit: boolean) {
  const labels = field.value as string[];
  const initial = labels.find(planningLabel) ?? '';
  const mode = select('Planning label', [['quarter', 'Quarter'], ['low', 'low'], ['draft', 'draft']],
    edit && initial && !quarter.test(initial) ? initial : 'quarter');
  const when = el('input');
  when.placeholder = '2026Q4';
  when.value = quarter.test(initial) ? initial : '';
  const quarterBox = label('Quarter', when);
  if (!edit) {
    quarterBox.className = 'required';
    when.required = true;
  }
  const update = () => { quarterBox.hidden = mode.value !== 'quarter'; };
  mode.onchange = update;
  update();
  const box = el('div');
  if (edit) box.append(label('Planning label', mode));
  box.append(quarterBox);
  const others = el('input');
  others.value = labels.filter(l => !planningLabel(l)).join(', ');
  box.append(label('Other labels', others));
  return { box, read: () => {
    const value = mode.value === 'quarter' ? when.value.trim() : mode.value;
    const rest = others.value.split(/[\s,]+/).filter(Boolean);
    if (edit && value === initial && same(rest, labels.filter(l => !planningLabel(l)))) return labels;
    if (mode.value === 'quarter' && !quarter.test(value)) throw new Error('Enter a quarter such as 2026Q4.');
    if (rest.some(planningLabel)) throw new Error('Use the planning control for quarter, low and draft.');
    return planLabels(rest, value);
  } };
}

function control(f: Field, target: Target, dom: boolean) {
  const value = String(f.value);
  if (f.kind === 'unsupported') return { box: el('p', `${f.name} requires Open in Jira.`, 'muted'), read: () => '' };
  if (f.kind === 'wiki') return wiki(f.name, value);
  if (f.kind === 'user') return assignee(f, target);
  if (f.kind === 'labels' && dom) return planning(f, !!target.key);
  if (f.kind === 'select' || f.kind === 'multi') {
    const menu = select(f.name, options(f.options!));
    if (f.kind === 'multi') {
      menu.multiple = true;
      menu.size = Math.min(5, menu.length);
      for (const opt of menu.options) opt.selected = f.value.includes(opt.value);
      return { box: label(f.name, menu), read: () => Array.from(menu.selectedOptions, o => o.value) };
    }
    menu.add(new Option('Choose…', ''), 0);
    menu.value = value;
    return { box: label(f.name, menu), read: () => menu.value };
  }
  const input = el('input');
  if (f.kind === 'date' || f.kind === 'number') input.type = f.kind;
  if (f.kind === 'epic') input.placeholder = 'Epic key · e.g. DOM-42';
  input.value = f.kind === 'labels' ? (f.value as string[]).join(', ') : value;
  return { box: label(f.name, input), read: () => f.kind === 'labels' ? input.value.split(/[\s,]+/).filter(Boolean) : input.value };
}

function controls(form: Form, target: Target, retain: Values = {}, edit = false) {
  const body = el('div', '', 'fields');
  const read = new Map<Field, () => Value>();
  const base: Values = {};
  for (const field of form.fields) {
    const initial = retain[field.id] ?? field.value;
    const item = control({ ...field, value: initial }, target, form.planning);
    if (field.required) {
      item.box.classList.add('required');
      item.box.querySelector('input,textarea,select')?.setAttribute('aria-required', 'true');
    }
    body.append(item.box);
    read.set(field, item.read);
    base[field.id] = field.value;
  }
  if (form.linkUnavailable) body.append(el('small', 'Epic Link is unavailable or read-only. Check the field context in Jira.'));
  const values = (validate = true) => {
    const values: Values = {};
    for (const [field, get] of read) {
      if (edit && field.kind === 'unsupported') continue;
      let value;
      try { value = get(); } catch (e) { if (validate) throw e; else continue; }
      if (edit && same(field.value, value)) continue;
      if (field.required && !value.length && validate) throw new Error(`${field.name} is required.${field.kind === 'unsupported' ? ' Open in Jira.' : ''}`);
      if (field.kind !== 'unsupported' && (edit || !validate || value.length)) values[field.id] = value;
    }
    return values;
  };
  return { body, base, values };
}

let watched: Issue | undefined;
export function checkConflict(latest: Issue) {
  if (dialog.open && watched?.key === latest.key && (latest.updated !== watched.updated ||
    latest.description.source !== watched.description.source || latest.summary !== watched.summary ||
    JSON.stringify(latest.comments.items) !== JSON.stringify(watched.comments.items))) {
    notice('Conflict: Jira changed while you were writing. Your input is preserved. Check the latest issue before saving.', true);
  }
}
dialog.addEventListener('close', () => { watched = undefined; });

async function save(input: object, reload: Reload, create = false) {
  if (current.saving) return;
  current.saving = true;
  const form = dialog.open ? dialog : undefined;
  const disabled = Array.from(form?.querySelectorAll<HTMLButtonElement>('button:enabled,input:enabled,select:enabled,textarea:enabled') ?? []);
  disabled.forEach(n => { n.disabled = true; });
  try {
    const saved = await call<Saved>('/save', { ...input, sender: current.sender });
    if (form) close();
    try { await reload(create ? saved.key : undefined); }
    catch {
      notice(`${saved.key} saved. Reload failed. Refresh to see the latest Jira state.`, true);
      return;
    }
    notice(`${saved.key} saved${saved.reconciled ? ' · verified by reloading Jira' : ''}.`);
  } catch (e) {
    if (e instanceof Error && e.message.includes('unconfirmed') && form) {
      // Leave source available for copying but prevent replay of a possibly accepted write.
      form.querySelector('button.primary')?.replaceWith(el('small', 'Check Jira before reopening this editor.'));
    }
    await reload().catch(() => {});
    throw e;
  } finally {
    current.saving = false;
    disabled.forEach(n => { n.disabled = false; });
  }
}

export async function editIssue(issue: Issue, reload: Reload, origin: HTMLElement) {
  const target = { key: issue.key, issueId: issue.id };
  const form = await call<Form>('/form', target);
  if (!origin.isConnected || dialog.open) return;
  if (form.updated !== issue.updated) {
    await reload();
    throw new Error('Jira changed. Check the refreshed issue and edit again.');
  }
  const { body, base, values } = controls(form, target, {}, true);
  if (!form.fields.length) body.append(el('p', 'No supported editable fields. Check your permissions.'));
  watched = issue;
  popup(`Edit ${issue.key}`, body, button('Save changes', () => save({ ...target, action: 'edit', base, values: values() }, reload), 'primary'), issue.url);
}

export async function createIssue(reload: Reload, origin: HTMLElement) {
  const projects = await call<Choice[]>('/projects');
  if (!origin.isConnected || dialog.open) return;
  const project = select('Project', [['', 'Choose project…'], ...options(projects)]);
  const type = select('Issue type', []);
  const body = el('div');
  const fields = el('div');
  body.append(row(label('Project', project), label('Issue type', type)), fields);
  let form: ReturnType<typeof controls> | undefined;
  let version = 0;
  const retain: Values = {};
  const target = () => ({ project: project.value, type: type.value });
  const create = button('Create', () => save({ ...target(), action: 'create', values: form!.values() }, reload, true), 'primary');
  create.disabled = type.disabled = true;
  async function load(changedProject: boolean) {
    const seq = ++version;
    create.disabled = true;
    notice();
    if (form) {
      const draft = form.values(false);
      // Keep user text, but never carry allowed values or project defaults to a new context.
      for (const id of ['summary', 'description']) if (draft[id] !== undefined) retain[id] = draft[id];
    }
    if (changedProject) {
      type.disabled = true;
      type.replaceChildren();
      if (project.value) {
        const choices = await call<Choice[]>('/types', { project: project.value });
        if (seq !== version || !body.isConnected) return;
        type.add(new Option('Choose type…', ''));
        for (const item of choices) type.add(new Option(item.name, item.id));
        type.disabled = !choices.length;
        if (!choices.length) notice('No issue types available. Check create permissions.', true);
      }
    }
    if (!type.value) { fields.hidden = true; return; }
    const data = await call<Form>('/form', target());
    if (seq !== version || !body.isConnected) return;
    form = controls(data, target(), retain);
    fields.replaceChildren(form.body);
    fields.hidden = false;
    create.disabled = false;
  }
  project.onchange = () => { void load(true).catch(report); };
  type.onchange = () => { void load(false).catch(report); };
  popup('Create issue', body, create, `${current.connection!.site}/secure/CreateIssue!default.jspa`);
}

export function comment(issue: Issue, reload: Reload, prior?: Comment) {
  const { box, read } = wiki('Comment', prior?.source ?? '');
  box.prepend(el('p', prior?.visibility ? `Restricted to ${prior.visibility.type}: ${prior.visibility.value}` : 'Visible to everyone who can read the issue.', 'muted'));
  const input = { action: 'comment', key: issue.key, issueId: issue.id, comment: prior?.id,
    updated: prior?.updated, original: prior?.source, visibility: prior?.visibility };
  watched = issue;
  popup(prior ? 'Edit Jira comment' : 'Add Jira comment', box,
    button(prior ? 'Save comment' : 'Post comment', () => save({ ...input, body: read() }, reload), 'primary'), issue.url);
}

export function move(card: Card, available: Transition[], to: string, reload: Reload) {
  if (dialog.open || current.saving) return;
  const choices = available.filter(t => t.to.id === to);
  if (!choices.length) throw new Error('No permitted transition to this status.');
  const target = { key: card.key, issueId: card.id, status: card.status.id, updated: card.updated, to };
  const submit = (transition: string, values: Values) => save({ ...target, action: 'transition', transition, values }, reload);
  if (choices.length === 1 && !choices[0].fields.length) return submit(choices[0].id, {});
  const action = select('Transition', [['', 'Choose transition…'], ...options(choices)], choices.length === 1 ? choices[0].id : '');
  const box = el('div');
  const fields = el('div');
  let form: ReturnType<typeof controls> | undefined;
  function load() {
    const choice = choices.find(t => t.id === action.value);
    form = choice ? controls({ fields: choice.fields, planning: false }, target) : undefined;
    fields.replaceChildren(...(form ? [form.body] : []));
  }
  action.onchange = load;
  load();
  box.append(label('Transition', action), fields);
  popup(`${card.key} → ${choices[0].to.name}`, box, button('Move', () => {
    if (!form) throw new Error('Choose a workflow action.');
    return submit(action.value, form.values());
  }, 'primary'), `${current.connection!.site}/browse/${card.key}`);
}
