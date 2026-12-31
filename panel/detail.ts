import { isMine, type Children, type Content, type Issue, type Transition } from '../shared.ts';
import { annotation } from './chat.ts';
import { link } from './board.ts';
import { comment, editIssue, move } from './forms.ts';
import { button, call, close, current, dialog, el, host, label, main, notice, popup, report, row, select } from './ui.ts';

const blobs: string[] = [];
const selection = document.querySelector<HTMLElement>('#selection')!;
export function clearDetail() {
  blobs.splice(0).forEach(url => URL.revokeObjectURL(url));
  selection.hidden = true;
}
function article(content: Content, target: string) {
  const box = el('article', '', 'doc');
  box.dataset.target = target;
  // Only service-generated allowlisted markup goes through this sink.
  box.innerHTML = content.html;
  for (const img of box.querySelectorAll('img')) {
    const failed = () => img.replaceWith(el('span', `${img.alt} · attachment restricted or unavailable`, 'fallback'));
    img.onerror = failed;
    void call<{ type: string; base64: string }>('/image', { attachment: img.dataset.attachment }).then(data => {
      if (!img.isConnected) return;
      const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: data.type }));
      blobs.push(url);
      img.src = url;
    }).catch(failed);
  }
  return box;
}
main.onclick = e => {
  const a = (e.target as Element).closest('a');
  if (!a) return;
  e.preventDefault();
  if (a.protocol === 'https:') void host.openUrl(a.href).catch(report);
};
function annotate(issue: Issue, target: string, passage: string, edit: boolean) {
  selection.hidden = true;
  const session = current.session?.id;
  const directory = current.directory;
  const connection = current.connection;
  const box = el('div');
  const input = el('textarea');
  input.rows = 4;
  box.append(el('small', `${issue.key} · ${target} → chat draft`), el('blockquote', passage),
    label(edit ? 'Requested change' : 'Private note', input),
    el('small', edit ? 'Sending the draft authorizes a direct Jira edit by the agent.' : 'Only added to the draft. No Jira comment is posted.'));
  popup(edit ? 'Ask agent to edit' : 'Comment on selection', box, button('Add to draft', async () => {
    const text = annotation(issue, target, passage, input.value, edit);
    if (!session || session !== current.session?.id || directory !== current.directory || current.connection !== connection)
      throw new Error('Open the original chat before adding this annotation.');
    await host.compose({ text, mode: 'append' });
    close();
    notice('Added to the draft. Review it before sending.');
  }, 'primary'));
}
selection.onmousedown = e => e.preventDefault();
document.onkeydown = e => { if (e.key === 'Escape') selection.hidden = true; };
export function capture(issue?: Issue) {
  if (selection.contains(document.activeElement)) return;
  selection.hidden = true;
  const s = getSelection();
  if (!issue || dialog.open || !s?.rangeCount || !s.toString().trim()) return;
  const range = s.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const target = (anchor instanceof Element ? anchor : anchor.parentElement)?.closest('article')?.dataset.target;
  if (!target) return;
  const rect = range.getBoundingClientRect();
  const bounds = main.getBoundingClientRect();
  if (rect.bottom < bounds.top || rect.top > bounds.bottom) return;
  const passage = s.toString();
  selection.replaceChildren(button('Comment on selection', () => annotate(issue, target, passage, false)),
    button('Ask agent to edit', () => annotate(issue, target, passage, true)));
  selection.hidden = false;
  selection.style.top = `${Math.max(0, Math.min(innerHeight - selection.offsetHeight - 8, rect.bottom + 5))}px`;
  selection.style.left = `${Math.max(4, Math.min(innerWidth - selection.offsetWidth - 8, rect.left))}px`;
}

function epicChildren(issue: Issue, page: Children, mine: boolean, open: (key: string) => Promise<void>) {
  const section = el('section');
  const children = new Map(page.items.map(i => [i.id, i]));
  let partial = page.partial;
  const render = (next?: number) => {
    const items = [...children.values()];
    const progress = next ? page.progress : { total: items.length, done: items.filter(c => c.status.statusCategory?.key === 'done').length };
    section.replaceChildren(el('h2', 'Epic progress'));
    if (partial || !progress) section.append(el('p', 'Progress unavailable'));
    else if (!progress.total) section.append(el('p', 'No issues'));
    else {
      const { done, total } = progress;
      const bar = el('progress');
      bar.setAttribute('aria-label', 'Overall Epic progress');
      bar.max = total;
      bar.value = done;
      section.append(el('strong', `${done} of ${total} done · ${Math.round(100 * done / total)}%`), bar);
    }
    const shown = mine ? items.filter(c => isMine(c, current.connection!.user)) : items;
    if (mine) section.append(el('small', `${shown.length} assigned to me${next ? ' loaded' : ''} · progress covers the whole Epic`));
    const group = el('div', '', 'children');
    for (const child of shown) group.append(row(link(child, open), el('small', child.status.name, 'end')));
    section.append(group);
    if (next) section.append(button('Load more', async () => {
      const more = await call<Children>('/children', { key: issue.key, startAt: next });
      if (!section.isConnected) return;
      for (const child of more.items) children.set(child.id, child);
      partial ||= more.partial;
      render(more.next);
    }));
  };
  render(page.next);
  return section;
}

type Rights = { add: boolean; own: boolean; all: boolean };
export function detail(issue: Issue, mine: boolean, open: (key: string) => Promise<void>, reload: () => Promise<void>) {
  const box = el('div', '', 'detail');
  const title = el('h1', issue.summary);
  const actions = row(button('Edit issue', () => editIssue(issue, reload, box)));
  const status = el('small', 'Loading transitions…');
  actions.append(status);
  void call<Transition[]>('/transitions', { key: issue.key }).then(rows => {
    const destinations = new Map(rows.map(t => [t.to.id, t.to.name]));
    if (!rows.length) return status.replaceWith(el('small', 'No available transitions'));
    const menu = select('Change status', [['', 'Change status…'], ...destinations]);
    menu.onchange = async () => {
      const to = menu.value;
      menu.value = '';
      if (!to || current.saving) return;
      menu.disabled = true;
      try { await move(issue, rows, to, reload); } catch (e) { report(e); } finally { menu.disabled = false; }
    };
    status.replaceWith(menu);
  }).catch(() => { status.textContent = 'Transitions unavailable'; });
  const metadata = el('dl');
  for (const [name, value] of [['Assignee', issue.assignee?.displayName || 'Unassigned'], ['Priority', issue.priority || '—'],
    ['Labels', issue.labels.join(', ') || '—'], ['Components', issue.components.join(', ') || '—']])
    metadata.append(el('dt', name), el('dd', value));
  box.append(row(el('small', issue.type, 'key'), el('span', issue.status.name, 'pill')), title, actions, metadata);
  if (issue.epic) box.append(row(el('small', 'Epic'), link(issue.epic, open)));
  if (issue.children) box.append(epicChildren(issue, issue.children, mine, open));
  box.append(el('h2', 'Description'), issue.description.source ? article(issue.description, 'description') : el('small', 'No description'));
  for (const ref of issue.links) box.append(row(el('small', ref.relation), link(ref, open)));
  for (const ref of issue.subtasks) box.append(row(el('small', 'Subtask'), link(ref, open)));
  if (issue.attachments.length) box.append(el('p', 'Attachments · ' + issue.attachments.map(a => a.filename).join(', '), 'muted'));
  const comments = row(el('h2', `Comments · ${issue.comments.items.length}`));
  box.append(comments);
  if (issue.comments.partial) box.append(el('p', 'Only some comments could be loaded.', 'error'));
  const headers = issue.comments.items.map(c => {
    const head = row(el('strong', c.author.displayName), el('small', `#${c.id}`));
    if (c.visibility) head.append(el('small', `Restricted to ${c.visibility.type}: ${c.visibility.value}`));
    const message = el('section', '', 'comment');
    message.append(head, article(c, `comment ${c.id}`));
    box.append(message);
    return head;
  });
  void call<Rights>('/permissions', { key: issue.key }).then(rights => {
    if (!box.isConnected) return;
    if (rights.add) comments.append(button('Add Jira comment', () => comment(issue, reload), 'end'));
    issue.comments.items.forEach((c, i) => {
      if (rights.all || (rights.own && c.author.name === current.connection!.user.name))
        headers[i].append(button('Edit comment', () => comment(issue, reload, c), 'plain end'));
    });
  }).catch(() => comments.append(el('small', 'Comment permissions unavailable')));
  return box;
}
