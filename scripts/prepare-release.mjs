import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(root, '.release-app');
fs.mkdirSync(stage, { recursive: true });
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
  name: 'sakhi-desktop', version: pkg.version, description: 'Sakhi desktop AI assistant',
  author: 'SuryaVignesh06', main: 'electron/main.cjs', dependencies: pkg.dependencies,
}, null, 2));
for (const dir of ['dist', 'electron', 'native', 'extensions']) {
  fs.cpSync(path.join(root, dir), path.join(stage, dir), {
    recursive: true, filter: source => !/test_drawing/.test(source),
  });
}
fs.cpSync(path.join(root, 'sakhi.config.json'), path.join(stage, 'sakhi.config.json'));
const server = path.join(stage, 'server');
fs.mkdirSync(server, { recursive: true });
fs.cpSync(path.join(root, 'server/dist'), path.join(server, 'dist'), { recursive: true });
fs.cpSync(path.join(root, 'server/package.json'), path.join(server, 'package.json'));
// Native commands are runtime assets, not emitted by TypeScript.
function copyCommands(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const source = path.join(dir, entry.name);
    if (entry.isDirectory()) copyCommands(source);
    else if (/\.(ps1|py)$/.test(source)) {
      const target = path.join(server, 'dist', path.relative(path.join(root, 'server/src'), source));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
  }
}
copyCommands(path.join(root, 'server/src'));
// Ask npm for the installed production dependency closure; omit development tools.
for (const [cwd, destination] of [[path.join(root, 'server'), path.join(server, 'node_modules')], [root, path.join(stage, 'node_modules')]]) {
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const installed = JSON.parse(execFileSync(process.execPath, [npmCli, 'query', ':not(.dev)'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  for (const dep of installed) {
    if (!dep.location?.startsWith('node_modules/')) continue;
    const target = path.join(destination, dep.location.slice('node_modules/'.length));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(dep.path, target, { recursive: true, filter: source => !/[\\/]\.cache([\\/]|$)/.test(source) && !/\.tmp\d+$/.test(source) });
  }
}
fs.cpSync(path.join(root, 'server/node_modules/.prisma'), path.join(server, 'node_modules/.prisma'), { recursive: true, filter: source => !/\.tmp\d+$/.test(source) });
// A new, empty schema: never ship the developer's database or credentials.
const template = path.join(server, 'empty.db');
if (fs.existsSync(template)) fs.unlinkSync(template);
fs.writeFileSync(template, '');
execFileSync(process.execPath, [path.join(root, 'server/node_modules/prisma/build/index.js'), 'db', 'push', '--schema', path.join(root, 'server/prisma/schema.prisma'), '--skip-generate'], {
  cwd: root, env: { ...process.env, DATABASE_URL: `file:${template.replaceAll('\\', '/')}` }, stdio: 'inherit',
});
console.log('Prepared clean Windows release payload.');
