import { registerHooks } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

export async function launch({ headed, logs, reply, settings, installPath }) {
  delete process.env.OPENCODE_BINARY;
  const requests = [];
  const provider = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const user = body.messages.findLast(m => m.role === 'user')?.content;
    const base = { id: 'chatcmpl-demo', model: body.model, created: 1 };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'Sprint planning' }, finish_reason: 'stop' }] }));
    }
    const text = await reply(typeof user === 'string' ? user : JSON.stringify(user) || '');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const delta of [{ role: 'assistant', content: text }, {}]) {
      const choices = [{ index: 0, delta, finish_reason: delta.content ? null : 'stop' }];
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  let stopStand, browser;
  const stop = async () => {
    try { await browser?.stop(); } finally {
      provider.closeAllConnections();
      provider.close();
      await stopStand?.();
    }
  };
  try {
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const version = JSON.parse(readFileSync('.verify/host/package.json')).version;
    if (version !== '2.12.1') throw new Error('Run npm run setup:e2e for the pinned OpenChamber checkout.');
    // Keep the upstream stand and model selection. Route its test provider to the in-memory recorder.
    const providerUrl = new URL('../.verify/host/scripts/perf/fixture-provider.mjs', import.meta.url);
    const adapter = `import { fixtureProviderConfig as config } from '${providerUrl}';
      export const fixtureProviderConfig = () => config(${provider.address().port});`;
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.endsWith('/scripts/verify/stand.mjs') && specifier === '../perf/fixture-provider.mjs')
          return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(adapter) };
        return next(specifier, context);
      },
    });
    const { startStand } = await import('../.verify/host/scripts/verify/stand.mjs');
    hooks.deregister();
    const { startBrowser } = await import('../.verify/host/scripts/verify/browser.mjs');
    const { createGuardReader } = await import('../.verify/host/scripts/verify/guard.mjs');
    mkdirSync(logs, { recursive: true });
    const stand = await startStand({ log: console.log, logsDir: resolve(logs), onStop: fn => { stopStand = fn; } });
    const api = async (path, method, data) => {
      const res = await fetch(stand.apiUrl + '/api/guests' + path, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error(`Guest ${method} ${path} failed (${res.status})`);
      if ((await res.text()).includes(settings.pat)) throw new Error('Host returned the secret setting');
    };
    await api('', 'POST', { path: resolve(installPath) });
    await api('/jira/capabilities', 'PUT', { granted: ['service', 'prompt'] });
    for (const [id, value] of Object.entries(settings))
      await api('/jira/settings', 'PATCH', { id, value, secret: id === 'pat' });
    const { sessionId } = stand.cli(['create', '--title', 'Sprint planning']);
    let port;
    browser = await startBrowser({
      headed, onSpawn(child, profile) {
        stand.trackProcess(child, profile);
        port = child.spawnargs.find(s => s.startsWith('--remote-debugging-port=')).split('=')[1];
      },
    });
    const chrome = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const context = chrome.contexts()[0];
    const external = [];
    await context.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, route => {
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    if (!headed) await page.setViewportSize({ width: 1440, height: 900 });
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(120_000);
    await page.bringToFront();
    const url = `${stand.uiUrl}/?session=${sessionId}`;
    return { page, version, url, requests, stop, external, hosted: createGuardReader(stand.guardLog), chrome: chrome.version() };
  } catch (e) {
    await stop();
    throw e;
  }
}
