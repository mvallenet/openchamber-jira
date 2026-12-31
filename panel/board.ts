import { isMine, type Card, type Reference, type Transition, type Work } from '../shared.ts';
import { move } from './forms.ts';
import { button, call, current, el, main, report, row } from './ui.ts';

export type View = 'Kanban' | 'List' | 'Epics';
type Open = (key: string) => Promise<void>;
const sort = { by: '', direction: 1 };

export function link(issue: Reference, open: Open, cls = 'plain') {
  const b = button(`${issue.key} ${issue.summary}`.trim(), () => open(issue.key), cls);
  b.dataset.issue = issue.key;
  return b;
}
function card(issue: Card, open: Open) {
  const b = link(issue, open, 'card');
  b.setAttribute('aria-label', `${issue.key} ${issue.summary}`);
  const head = row(el('span', issue.key, 'key'), el('small', issue.type), el('small', issue.priority, 'end'));
  b.replaceChildren(head, el('strong', issue.summary), el('small', issue.assignee?.displayName ?? 'Unassigned'));
  if (issue.sprint) b.append(el('small', issue.sprint, 'sprint'));
  return b;
}

function kanban(work: Work, items: Card[], open: Open, reload: Open) {
  const board = el('div', '', 'kanban');
  let drag: { issue: Card; actions: Promise<Transition[]> } | undefined;
  let scroll = 0;
  let speed = 0;
  function pan() {
    if (!board.isConnected) return end();
    main.scrollLeft += speed;
    scroll = speed ? requestAnimationFrame(pan) : 0;
  }
  function end() {
    drag = undefined;
    cancelAnimationFrame(scroll);
    scroll = speed = 0;
    for (const column of board.querySelectorAll<HTMLElement>('.allowed')) {
      column.classList.remove('allowed');
      column.hidden = column.dataset.category === 'done';
    }
  }
  board.ondragover = event => {
    if (!drag) return;
    const bounds = main.getBoundingClientRect();
    speed = event.clientX < bounds.left + 40 ? -9 : event.clientX > bounds.right - 40 ? 9 : 0;
    if (!scroll && speed) pan();
  };
  board.ondragend = end;
  board.ondragleave = e => { if (!board.contains(e.relatedTarget as Node | null)) speed = 0; };
  for (const status of work.statuses) {
    const column = el('section', '', 'column');
    const name = status.name || `Status ${status.id}`;
    column.dataset.status = status.id;
    column.dataset.category = status.statusCategory?.key ?? '';
    column.hidden = column.dataset.category === 'done';
    column.setAttribute('aria-label', name);
    column.tabIndex = 0;
    column.onkeydown = e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const direction = e.key === 'ArrowLeft' ? 'previousElementSibling' : 'nextElementSibling';
      let next = column[direction];
      while (next instanceof HTMLElement && next.hidden) next = next[direction];
      if (next instanceof HTMLElement) {
        next.focus({ preventScroll: true });
        main.scrollTo({ left: next.offsetLeft - board.offsetLeft });
      }
    };
    const cards = items.filter(i => i.status.id === status.id);
    const title = row(el('h2', name), el('small', String(cards.length), 'count'));
    column.append(title);
    for (const issue of cards) {
      const node = card(issue, open);
      node.draggable = true;
      node.ondragstart = e => {
        if (current.saving || !e.dataTransfer) return e.preventDefault();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', issue.key);
        const actions = call<Transition[]>('/transitions', { key: issue.key });
        drag = { issue, actions };
        void actions.then(rows => {
          if (drag?.actions !== actions) return;
          for (const target of board.querySelectorAll<HTMLElement>('.column')) {
            if (target === column || !rows.some(t => t.to.id === target.dataset.status)) continue;
            target.classList.add('allowed');
            target.hidden = false;
          }
        }).catch(report);
      };
      column.append(node);
    }
    column.ondragover = e => { if (drag) e.preventDefault(); };
    column.ondrop = e => {
      e.preventDefault();
      if (!drag) return;
      const { issue, actions } = drag;
      end();
      if (issue.status.id === status.id) return;
      void actions.then(rows => {
        if (board.isConnected) return move(issue, rows, status.id, () => reload(issue.key));
      }).catch(report);
    };
    board.append(column);
  }
  return board;
}
function list(items: Card[], open: Open) {
  const table = el('table', '', 'issues');
  const columns: Record<string, (i: Card) => string> = {
    Key: i => i.key, Summary: i => i.summary, Status: i => i.status.name,
    Assignee: i => i.assignee?.displayName ?? 'Unassigned', Priority: i => i.priority, Sprint: i => i.sprint ?? '',
  };
  const headers = table.createTHead().insertRow();
  const body = table.createTBody();
  function render() {
    body.replaceChildren();
    const get = columns[sort.by];
    const ordered = sort.by ? [...items].sort((a, b) => sort.direction * get(a).localeCompare(get(b), undefined, { numeric: true })) : items;
    for (const item of ordered) {
      const tr = body.insertRow();
      for (const [name, value] of Object.entries(columns)) {
        const td = tr.insertCell();
        if (name === 'Key') td.append(link({ ...item, summary: '' }, open, 'plain key'));
        else td.textContent = value(item);
      }
    }
    for (const th of headers.cells)
      th.setAttribute('aria-sort', th.textContent === sort.by ? sort.direction > 0 ? 'ascending' : 'descending' : 'none');
  }
  for (const name of Object.keys(columns)) {
    const th = el('th');
    th.append(button(name, () => {
      sort.direction = sort.by === name ? -sort.direction : 1;
      sort.by = name;
      render();
    }, 'plain'));
    headers.append(th);
  }
  render();
  return table;
}
function epics(work: Work, items: Card[], open: Open) {
  const wrapper = el('div', '', 'groups');
  const groups = new Map<string, Card[]>();
  for (const item of items) {
    const parent = item.type === 'Epic' ? item.key : item.epic?.key ?? '';
    if (!groups.has(parent)) groups.set(parent, []);
    if (item.type !== 'Epic') groups.get(parent)!.push(item);
  }
  for (const [key, children] of groups) {
    const group = el('section');
    const parent = work.items.find(i => i.key === key) ?? children[0]?.epic;
    const title = el('h2');
    if (parent) title.append(link(parent, open));
    else title.textContent = 'No Epic';
    group.append(title);
    for (const child of children) group.append(row(link(child, open), el('small', child.status.name, 'end')));
    if (!children.length) group.append(el('small', 'No children in this view'));
    wrapper.append(group);
  }
  return wrapper;
}
export function boardView(work: Work, view: View, mine: boolean, open: Open, reload: Open) {
  const items = mine ? work.items.filter(i => isMine(i, current.connection!.user)) : work.items;
  if (!items.length) return el('p', work.partial ? 'No issues in the partial result.' :
    mine ? 'No issues assigned to you in this view.' : 'No issues in this view.', 'empty');
  return view === 'List' ? list(items, open) : view === 'Epics' ? epics(work, items, open) : kanban(work, items, open, reload);
}
