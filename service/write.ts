import { KEY, same, type Saved } from '../shared.ts';
import { api, check, id, Jira, key, Problem } from './http.ts';
import { conflict, encode, model, transitions, verifyPlanning } from './fields.ts';
import { comments } from './read.ts';

type Input = Record<string, unknown>;
const uncertain = 'Outcome unconfirmed. Check Jira before making another change.';

// A lost response can mean a successful write. Only independent read-back can resolve it.
async function submit(issue: string, write: () => Promise<unknown>, reconcile: () => Promise<boolean>): Promise<Saved> {
  try { await write(); }
  catch (e) {
    if (e instanceof Problem && e.status < 500 && e.status !== 413) throw e;
    if (await reconcile().catch(() => false)) return { key: issue, reconciled: true };
    throw new Problem(uncertain, 502);
  }
  return { key: issue };
}

async function identity(jira: Jira, input: Input) {
  const row = await jira.get(`${api}/issue/${key(input.key)}`, { fields: 'status,updated' });
  check(row.id === input.issueId && row.key === input.key, conflict, 409);
  return row.fields;
}

export async function permission(jira: Jira, issue: string) {
  const { permissions } = await jira.get(`${api}/mypermissions`, {
    issueKey: key(issue), permissions: 'ADD_COMMENTS,EDIT_OWN_COMMENTS,EDIT_ALL_COMMENTS',
  });
  return { add: !!permissions.ADD_COMMENTS?.havePermission, own: !!permissions.EDIT_OWN_COMMENTS?.havePermission,
    all: !!permissions.EDIT_ALL_COMMENTS?.havePermission };
}

export async function save(jira: Jira, input: Input, planning: string[], account: string, verify: () => Promise<void>): Promise<Saved> {
  if (input.action === 'create' || input.action === 'edit') {
    const edit = input.action === 'edit';
    check(edit === (input.key !== undefined));
    const form = await model(jira, input, planning);
    const fields = await encode(jira, form, input, edit);
    check(Object.keys(fields).length, 'Make a change first.');
    verifyPlanning(form, fields);
    if (!edit) {
      fields.project = { key: form.project };
      fields.issuetype = { id: id(input.type) };
      await verify();
      try {
        const created = await jira.write(`${api}/issue`, 'POST', { fields });
        check(typeof created?.key === 'string' && KEY.test(created.key), uncertain, 502);
        return { key: created.key };
      } catch (e) {
        if (e instanceof Problem && e.status < 500 && e.status !== 413) throw e;
        // A matching summary is not a unique identifier. Never silently retry a create.
        const recent = await jira.get(`${api}/search`, {
          jql: `project = "${form.project}" AND creator = currentUser() ORDER BY created DESC`,
          fields: 'summary', maxResults: '20',
        }).catch(() => null);
        const matches = recent?.issues?.filter((i: { fields: { summary: string } }) => i.fields.summary === fields.summary)
          .map((i: { key: string }) => i.key);
        throw new Problem(uncertain + (matches?.length ? ` Possible matches: ${matches.join(', ')}.` : ''), 502);
      }
    }
    const issue = key(input.key);
    check(form.issueId === input.issueId, conflict, 409);
    await verify();
    return submit(issue, () => jira.write(`${api}/issue/${issue}`, 'PUT', { fields }), async () => {
      const after = await model(jira, input, planning);
      return after.issueId === form.issueId && Object.entries(input.values as object)
        .every(([name, v]) => same(after.fields.find(f => f.id === name)?.value, v));
    });
  }
  const issue = key(input.key);
  const path = `${api}/issue/${issue}`;
  if (input.action === 'transition') {
    const available = await transitions(jira, issue);
    const move = available.find(t => t.id === input.transition && t.to.id === input.to);
    check(move, 'Transition no longer available. Refresh and choose again.', 409);
    const fields = await encode(jira, move, input);
    const fresh = await identity(jira, input);
    check(fresh.status.id === input.status && (!move.fields.length || fresh.updated === input.updated), conflict, 409);
    await verify();
    return submit(issue, () => jira.write(`${path}/transitions`, 'POST', { transition: { id: move.id }, fields }),
      async () => move.to.id !== input.status && (await identity(jira, input)).status.id === move.to.id);
  }
  check(input.action === 'comment' && typeof input.body === 'string' && input.body.trim(), 'Enter a Jira comment.');
  const edit = input.comment !== undefined;
  const comment = edit ? id(input.comment) : '';
  const [rights, before] = await Promise.all([permission(jira, issue), comments(jira, issue)]);
  const prior = before.items.find(c => c.id === comment);
  if (edit) {
    check(prior && prior.source === input.original && prior.updated === input.updated &&
      JSON.stringify(prior.visibility) === JSON.stringify(input.visibility), conflict, 409);
    check(rights.all || (rights.own && (prior.author.key || prior.author.name) === account), 'No permission to edit this Jira comment.', 403);
  } else check(rights.add, 'No permission to add Jira comments.', 403);
  await identity(jira, input);
  await verify();
  return submit(issue, () => jira.write(`${path}/comment${edit ? '/' + comment : ''}`, edit ? 'PUT' : 'POST',
    { body: input.body, visibility: prior?.visibility }), async () => {
    const after = await comments(jira, issue);
    if (before.partial || after.partial) return false;
    return after.items.filter(c => c.source === input.body && JSON.stringify(c.visibility) === JSON.stringify(prior?.visibility) &&
      (edit ? c.id === comment : (c.author.key || c.author.name) === account && !before.items.some(p => p.id === c.id))).length === 1;
  });
}
