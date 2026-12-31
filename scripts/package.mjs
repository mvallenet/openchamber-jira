import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const folder = resolve('dist/openchamber-jira');
const zip = `${folder}.zip`;
const { name, version, type, description, openchamber } = JSON.parse(readFileSync('package.json', 'utf8'));
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
writeFileSync(`${folder}/package.json`, JSON.stringify({ name, version, type, description, openchamber }, null, 2) + '\n');
const files = ['icon.svg', 'README.md', 'panel/index.html', 'panel/style.css', 'panel/main.js', 'service/main.js'];
for (const file of files) cpSync(file, `${folder}/${file}`);
const notices = ['@openchamber/sdk', 'zod', 'parse5', 'entities'].map(dep =>
  `${dep}\n${readFileSync(`node_modules/${dep}/LICENSE`, 'utf8')}`).join('\n\n');
writeFileSync(`${folder}/THIRD-PARTY-NOTICES.txt`, notices);
execFileSync('bun', ['node_modules/@openchamber/sdk/scripts/check-guest.ts', folder], { stdio: 'inherit' });
rmSync(zip, { force: true });
execFileSync('zip', ['-q', '-X', zip, 'package.json', 'THIRD-PARTY-NOTICES.txt', ...files], { cwd: folder });
execFileSync('unzip', ['-tq', zip], { stdio: 'inherit' });
console.log(zip);
