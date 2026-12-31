import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const cwd = resolve('.verify/host');
if (!existsSync(cwd)) execFileSync('git', ['clone', '--branch', 'v2.12.1', '--depth', '1',
  'https://github.com/openchamber/openchamber.git', cwd], { stdio: 'inherit' });
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim() !== '39b3bfa64cb8a92a48186c26ebb1e2e6e6b72bd7')
  throw new Error('Expected upstream v2.12.1 in .verify/host.');
execFileSync('bun', ['install', '--frozen-lockfile'], {
  cwd, stdio: 'inherit', env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' },
});
delete process.env.OPENCODE_BINARY;
const { prepareStandTools } = await import('../.verify/host/scripts/verify/stand.mjs');
await prepareStandTools();
