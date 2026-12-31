import { button, el, label, row } from './ui.ts';

function inline(target: HTMLElement, value: string) {
  for (const part of value.split(/(\*[^*]+\*|_[^_]+_|\{\{.+?\}\})/g)) {
    if (part.startsWith('{{') && part.endsWith('}}')) target.append(el('code', part.slice(2, -2)));
    else if (part.length > 2 && part.at(-1) === part[0] && '*_'.includes(part[0]))
      target.append(el(part[0] === '*' ? 'strong' : 'em', part.slice(1, -1)));
    else target.append(part);
  }
}
function preview(value: string) {
  const box = el('article', '', 'doc');
  box.append(el('small', 'Approximate local preview · Jira renders the saved text.'));
  let code: HTMLElement | undefined, table: HTMLTableElement | undefined;
  for (const line of value.split(/\r?\n/)) {
    if (/^\{code(?::[^}]*)?\}$/.test(line)) {
      code = code ? undefined : el('pre');
      if (code) box.append(code);
    } else if (code) code.append(line + '\n');
    else if (line.startsWith('|') && line.endsWith('|')) {
      if (!table) box.append(table = el('table'));
      const tr = table.insertRow();
      const head = line.startsWith('||');
      for (const cell of line.split(head ? '||' : '|').slice(1, -1)) tr.append(el(head ? 'th' : 'td', cell));
    } else {
      table = undefined;
      const item = el(/^h[1-6]\. /.test(line) ? 'h3' : 'div');
      inline(item, line.replace(/^h[1-6]\. /, '').replace(/^\* /, '• ') || '\u00a0');
      box.append(item);
    }
  }
  return box;
}

export function wiki(name: string, source: string) {
  const box = el('div', '', 'wiki');
  const input = el('textarea');
  input.value = source;
  input.rows = 7;
  const editor = label(name, input);
  const rendered = el('div');
  const edit = button('Source', () => toggle(false), 'plain');
  const view = button('Preview', () => toggle(true), 'plain');
  const tools = row();
  for (const [title, left, right] of [['Bold', '*', '*'], ['Italic', '_', '_'], ['Heading', 'h2. ', ''],
    ['List', '* ', ''], ['Code', '{code}\n', '\n{code}'], ['Link', '[', '|https://]']]) {
    tools.append(button(title, () => {
      const start = input.selectionStart, end = input.selectionEnd;
      input.setRangeText(left + input.value.slice(start, end) + right, start, end);
      input.setSelectionRange(start + left.length, end + left.length);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }, 'plain'));
  }
  function toggle(show: boolean) {
    edit.setAttribute('aria-pressed', String(!show));
    view.setAttribute('aria-pressed', String(show));
    tools.hidden = editor.hidden = show;
    rendered.hidden = !show;
    if (show) rendered.replaceChildren(preview(input.value));
  }
  toggle(false);
  box.append(row(edit, view), tools, editor, rendered);
  // Browsers normalize textarea line endings. An untouched field keeps the original bytes.
  const initial = input.value;
  return { box, read: () => input.value === initial ? source : input.value, input };
}
