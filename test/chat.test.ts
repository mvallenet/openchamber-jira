import test from 'node:test';
import assert from 'node:assert/strict';
import type { Issue } from '../shared.ts';
import { annotation, draftIssue, handoff, initialPrompt, trackTurn } from '../panel/chat.ts';
import { content, shareSource } from '../service/content.ts';

const issue: Issue = {
  id: '512', key: 'DOM-17', url: 'https://issues.example.test/jira/browse/DOM-17', project: 'DOM', summary: 'Check the plan',
  updated: '2026-10-12', type: 'Story', subtask: false, status: { id: '9', name: 'Ready', statusCategory: { key: 'new' } },
  assignee: null, priority: 'High', labels: ['release'], components: [], links: [], subtasks: [], attachments: [],
  comments: { items: [], partial: false }, description: { source: '🚀', html: '<script>HIDDEN</script>' },
};

test('default handoff measures the entire message in UTF-16, including quotes and emoji', () => {
  const formatted = handoff(issue, initialPrompt);
  assert(formatted.text.startsWith('jire issue content:\n'));
  assert(!formatted.text.includes('HIDDEN'));
  const fill = 'x'.repeat(16_000 - formatted.text.length);
  const sized = (tail: string) => handoff({ ...issue, description: { ...issue.description, source: fill + tail } }, initialPrompt);
  assert.equal(sized('🚀').text.length, 16_000);
  assert.equal(sized('🚀').cli, false);
  assert.equal(sized('🚀!').cli, true);
  assert.match(sized('🚀!').text, /Retrieve DOM-17 .*Jira CLI skill/);
  assert(!sized('🚀!').text.includes(fill));
  assert.throws(() => handoff(issue, 'a'.repeat(16_000)), /Shorten/);
  assert.throws(() => handoff({ ...issue, key: 'DOM-17; rm' }, initialPrompt));
  assert.equal(handoff({ ...issue, comments: { items: [], partial: true } }, 'Different').cli, true);
});

const destination = () => ({ session: 'chat', directory: 'here', revision: 1 });
const load = async () => ({ fresh: issue, prompt: initialPrompt });

test('whole issues and CLI requests append to the draft without retrying an uncertain result', async () => {
  const requests: unknown[] = [];
  for (const partial of [false, true]) {
    const fresh = { ...issue, comments: { items: [], partial } };
    const cli = await draftIssue(issue, destination, async () => ({ fresh, prompt: 'Review' }), async request => {
      requests.push(request);
    });
    assert.equal(cli, partial);
    assert.deepEqual(requests.splice(0), [{ text: handoff(fresh, 'Review').text, mode: 'append' }]);
  }
  await assert.rejects(draftIssue(issue, destination, load, async request => {
    requests.push(request);
    throw new Error('timeout');
  }), /unconfirmed/);
  assert.equal(requests.length, 1);
});

test('a changing chat, directory, issue or connection leaves the draft unchanged', async () => {
  let additions = 0;
  const compose = async () => { additions++; };
  for (const change of [{ session: 'other' }, { session: undefined }, { directory: 'elsewhere' }, { revision: 2 }]) {
    const target = destination();
    await assert.rejects(draftIssue(issue, () => ({ ...target }), async () => {
      Object.assign(target, change);
      return { fresh: issue, prompt: initialPrompt };
    }, compose), /draft is unchanged/);
  }
  await assert.rejects(draftIssue(issue, () => ({ ...destination(), session: undefined }), load, compose), /Open a chat/);
  for (const change of [{ id: '8' }, { updated: 'later' }, { url: 'https://other.example.test/browse/DOM-17' }]) {
    await assert.rejects(draftIssue(issue, destination, async () => ({ fresh: { ...issue, ...change }, prompt: '' }), compose),
      /draft is unchanged/);
  }
  assert.equal(additions, 0);
});

test('annotated passages separate user instructions, target, quoted text and direct edit safeguards', () => {
  const note = annotation(issue, 'comment 40', 'First line\n> data', 'Review', false);
  assert.match(note, /comment 40.*\n.*\n> "First line\\n> data"\nPrivate note/);
  const edit = annotation(issue, 'description', 'Heading', 'Fix', true);
  assert.match(edit, /jira-wiki/);
  assert.match(edit, /ambiguous, do not write/);
  assert.throws(() => annotation(issue, 'description', 'x'.repeat(16_000), 'Fix', true), /shorter/);
});

test('replayed idle, other chats and failed turns do not cause refresh', () => {
  let count = 0;
  const event = trackTurn(() => { count++; });
  event('a', 'a', 'completed');
  event('a', 'b', 'started');
  event('a', 'b', 'completed');
  event('a', 'a', 'started');
  event('a', 'a', 'failure');
  event('a', 'a', 'completed');
  assert.equal(count, 0);
  event('a', 'a', 'started');
  event('a', 'a', 'started');
  event('a', 'a', 'completed');
  event('a', 'a', 'completed');
  assert.equal(count, 1);
});

test('the renderer never loads resources or exposes active or hidden nodes', () => {
  const raw = 'h2. Keep\n{panel}unfamiliar{panel}';
  const result = content(raw, '<p onclick="leak()">Title</p><img src="//evil.test/secure/attachment/88/a">' +
    '<svg><script>hidden</script></svg><a href="javascript:leak()">click</a><script>hidden</script>' +
    '<p style="display:none">hidden</p><a href="https://x:y@wiki.test/">secret</a><a href="https://wiki.test/ok#x">wiki</a>' +
    '<img src="/jira/secure/attachment/87/a.png" onerror="leak()">', 'https://issues.example.test/jira');
  assert.equal(result.source, raw);
  assert(!/leak|hidden|evil|secret|src=|javascript/.test(result.html));
  assert.match(result.html, /data-attachment="\/secure\/attachment\/87\/a.png"/);
  assert.match(result.html, /<a href="https:\/\/wiki.test\/ok#x">wiki<\/a>/);
  assert.match(result.html, /Unsupported content/);
  assert.match(content('<img src=x>', null, '').html, /&lt;img/);
});

test('hidden HTML and credentials are excluded from quoted source', () => {
  const raw = 'h2. Release\n{code}a < b{code}\n* ok';
  const source = shareSource(raw + '<div hidden>SECRET</div><!--SECRET--><script>SECRET</script><input type="hidden" value="SECRET">');
  assert.equal(source, raw);
  const { text } = handoff({ ...issue, description: { source: `${source}\nhttps://jira:SECRET@wiki.test/?access_token=SECRET\nBearer SECRET`, html: '' } }, initialPrompt);
  assert(!text.includes('SECRET'));
  assert(text.includes('{code}a < b{code}'));
});
