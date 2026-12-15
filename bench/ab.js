import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// usage: node bench/ab.js <path to a checkout of the old version with its node_modules>
const [old] = process.argv.slice(2);
if (!old) {
  throw new Error('usage: node bench/ab.js <old checkout>');
}
const runner = fileURLToPath(new URL('./run.js', import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));
const run = (implementation, scenario) =>
  JSON.parse(
    execFileSync(process.execPath, ['--expose-gc', runner, implementation, scenario], { cwd: root, encoding: 'utf8' }),
  );

const rows = [];
for (const scenario of ['many', 'large']) {
  for (const [label, implementation] of [
    ['A (old)', old],
    ['B (new)', root],
  ]) {
    rows.push({ version: label, ...run(implementation, scenario) });
  }
}
console.table(rows.map(({ checksum, ...row }) => row));
