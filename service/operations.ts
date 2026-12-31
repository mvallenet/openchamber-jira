import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection } from '../shared.ts';
import { api, check, destination, invalid, Jira, key, offset, Problem } from './http.ts';
import { childrenPage, readIssue, user } from './read.ts';
import { boards, work } from './boards.ts';
import { model, projects, transitions, types, users } from './fields.ts';
import { permission, save as write } from './write.ts';

type State = { pins: Record<string, string>; active?: { id: string; token: string; user: string } };
type Settings = Record<string, string>;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const changed = 'Connection changed. Check the Jira settings and reconnect.';

export function operations(dir: string, readSettings: () => Promise<Settings>) {
  const file = join(dir, 'connection.json');
  const state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { pins: {} };
  let client: Jira | undefined;
  let token = '';
  let writing = false;
  function save() {
    writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 });
    renameSync(file + '.new', file);
  }
  function clear() {
    client = undefined;
    delete state.active;
    save();
  }
  async function current() {
    const settings = await readSettings();
    const raw = settings.site?.trim();
    let site: string;
    try { site = destination(raw, settings.pat); }
    catch (e) { clear(); throw e; }
    const fingerprint = digest(settings.pat);
    if (state.pins[fingerprint] && state.pins[fingerprint] !== digest(site)) {
      clear();
      throw new Problem('Token pinned to a different site or context path. Set a new personal access token.', 401);
    }
    if (state.active && state.active.token !== fingerprint) clear();
    if (!client || client.site !== site || token !== fingerprint) {
      token = fingerprint;
      client = new Jira(site, settings.pat);
    }
    const planning = (settings.planning || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    return { jira: client, raw, planning, fingerprint };
  }
  return async (path: string, input: Record<string, unknown>) => {
    const { jira, raw, planning, fingerprint } = await current();
    const verify = async () => {
      const latest = await current();
      check(latest.jira === jira && latest.planning.join() === planning.join(), changed, 401);
    };
    try {
      if (path === '/connect' || path === '/status') {
        check(input.site === raw, changed, 401);
        check(path === '/connect' || state.active, 'Check the destination and connect to Jira.');
        if (!state.pins[fingerprint]) {
          state.pins[fingerprint] = digest(jira.site);
          save();
        }
        const [me, server] = await Promise.all([jira.get(`${api}/myself`), jira.get(`${api}/serverInfo`)]);
        const account = user(me);
        check(typeof server.version === 'string' && me.active !== false, invalid, 401);
        await verify();
        const identity = account.key || account.name;
        if (state.active && state.active.user !== identity) throw new Problem(changed, 401);
        if (!state.active) {
          state.active = { id: randomUUID(), token: fingerprint, user: identity };
          save();
        }
        return { id: state.active.id, site: jira.site, user: account, version: server.version, planning } satisfies Connection;
      }
      const active = state.active;
      check(active && active.id === input.connection, changed, 401);
      if (path === '/handoff' || path === '/save') {
        const account = user(await jira.get(`${api}/myself`));
        check((account.key || account.name) === active.user, changed, 401);
      }
      const operate = async () => {
        switch (path) {
          case '/boards': return boards(jira, input.name, input.startAt);
          case '/work': return work(jira, input);
          case '/children': return childrenPage(jira, key(input.key), offset(input.startAt));
          case '/issue': return readIssue(jira, key(input.key));
          case '/handoff': return readIssue(jira, key(input.key), true);
          case '/permissions': return permission(jira, key(input.key));
          case '/projects': return projects(jira);
          case '/types': return types(jira, input.project);
          case '/users': return users(jira, input);
          case '/form': {
            const { fields, updated, planning: dom, linkUnavailable } = await model(jira, input, planning);
            return { fields, updated, planning: dom, linkUnavailable };
          }
          case '/transitions': return (await transitions(jira, key(input.key))).map(({ id, name, to, fields }) => ({ id, name, to, fields }));
          case '/save': {
            check(!writing, 'Another change is in progress. Refresh before trying again.', 409);
            writing = true;
            try {
              jira.invalidate();
              return await write(jira, input, planning, active.user, async () => {
                await verify();
                check(state.active === active, changed, 401);
              });
            } finally { writing = false; }
          }
          case '/image':
            check(typeof input.attachment === 'string');
            return jira.image(input.attachment);
          default: throw new Problem('Unknown Jira operation.', 404);
        }
      };
      const result = await operate();
      await verify();
      check(state.active === active, changed, 401);
      jira.checkSafe(result);
      return result;
    } catch (e) {
      if (e instanceof Problem && e.status === 401 && client === jira &&
          (path === '/status' || path === '/connect' || input.connection === state.active?.id)) clear();
      throw e;
    }
  };
}
