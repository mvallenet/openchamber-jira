import type { Board, Page } from '../shared.ts';
import { button, call, el, report } from './ui.ts';

export function boardPicker(list: Page<Board>, selected: Board | undefined, choose: (board: Board) => Promise<void>) {
  const box = el('div', '', 'board-picker');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Search boards…';
  input.autocomplete = 'off';
  input.maxLength = 255;
  input.title = input.value = selected?.name ?? '';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-label', 'Search boards');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'boards');
  const menu = el('div', '', 'board-menu');
  const results = el('ul');
  results.id = 'boards';
  results.setAttribute('role', 'listbox');
  results.setAttribute('aria-label', 'Boards');
  const message = el('small');
  message.setAttribute('role', 'status');
  const more = button('More boards', () => search(next), 'plain wide');
  menu.append(results, message, more);
  box.append(input, menu);
  let matches: Board[] = [], active = -1, revision = 0;
  let next: number | undefined, timer = 0;

  function close() {
    revision++;
    clearTimeout(timer);
    input.value = selected?.name ?? '';
    menu.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function select(board: Board) {
    input.blur();
    if (board.id !== selected?.id) void choose(board).catch(report);
  }
  function show(page: Page<Board>, append = false) {
    if (!append) {
      results.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      matches = [];
      active = -1;
    }
    for (const board of page.items) {
      const option = el('li');
      option.id = `board-${board.id}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(board.id === selected?.id));
      option.append(el('span', board.name), el('small', `${board.type} · #${board.id}`));
      option.onclick = () => select(board);
      results.append(option);
      matches.push(board);
    }
    message.textContent = page.partial ? 'Partial results. Try again.' : matches.length ? '' : 'No matching boards';
    next = page.next;
    more.hidden = !next;
  }
  async function search(startAt = 0) {
    const request = ++revision;
    const name = input.value.trim();
    message.textContent = 'Searching…';
    try {
      const page = await call<Page<Board>>('/boards', { name, startAt });
      if (revision === request && box.isConnected) show(page, startAt > 0);
    } catch (e) {
      if (revision === request && box.isConnected) message.textContent = e instanceof Error ? e.message : 'Search failed.';
    }
  }
  function filter() {
    revision++;
    clearTimeout(timer);
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    const term = input.value.trim().toLowerCase();
    if (!term) return show(list);
    show({ items: list.items.filter(b => b.name.toLowerCase().includes(term)), partial: false });
    if (list.next || list.partial) {
      message.textContent = 'Searching…';
      timer = window.setTimeout(search, 180);
    }
  }
  menu.onmousedown = e => e.preventDefault();
  more.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    input.focus();
    more.click();
  };
  box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget as Node | null)) close(); });
  input.onfocus = () => { if (menu.hidden) { input.value = ''; filter(); } };
  input.oninput = filter;
  input.onkeydown = e => {
    if (e.key === 'Escape') { e.preventDefault(); input.blur(); return; }
    if (e.key === 'Enter' && matches.length) { e.preventDefault(); select(matches[Math.max(0, active)]); return; }
    if (!matches.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    results.children[active]?.classList.remove('active');
    active = e.key === 'ArrowDown' ? Math.min(matches.length - 1, active + 1) : active <= 0 ? matches.length - 1 : active - 1;
    const option = results.children[active];
    option.classList.add('active');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  };
  close();
  return box;
}
