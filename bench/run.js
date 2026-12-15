import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { clubList } from '../test/fixtures.js';

const [implementation = '.', scenario = 'many'] = process.argv.slice(2);
const scenarios = {
  // many mid-sized lists, like per-tenant list caches
  many: { lists: 60, items: 200, payloadBytes: 600, hits: 2000 },
  // one large list, like the ~10 MB lists seen in production
  large: { lists: 1, items: 9000, payloadBytes: 800, hits: 200 },
};
const { lists, items, payloadBytes, hits } = scenarios[scenario];

const { default: DMCache } = await import(pathToFileURL(resolve(implementation, 'dm-cache.js')).href);
const heap = () => {
  globalThis.gc();
  globalThis.gc();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
};

const sources = Array.from({ length: lists }, () => clubList(items, { payloadBytes }));
const jsonMB = sources.reduce((sum, list) => sum + JSON.stringify(list[Symbol.for('original')]).length, 0) / 2 ** 20;
let next = 0;
const dmCache = new DMCache({ sdkInstance: { shortID: 'abcdef01', entryList: async () => sources[next] } });

const before = heap();
let missMs = 0;
for (next = 0; next < lists; next += 1) {
  const start = process.hrtime.bigint();
  await dmCache.getEntries('club', { page: next });
  missMs += Number(process.hrtime.bigint() - start) / 1e6;
}
sources.length = 0;
const retainedMB = (heap() - before) / 2 ** 20;

let checksum = 0;
const start = process.hrtime.bigint();
for (let i = 0; i < hits; i += 1) {
  const hit = await dmCache.getEntries('club', { page: i % lists });
  checksum += hit.count + hit.items[0].getTitle().length;
}
const hitUs = Number(process.hrtime.bigint() - start) / 1e3 / hits;

console.log(
  JSON.stringify({
    scenario,
    jsonMB: +jsonMB.toFixed(1),
    retainedMB: +retainedMB.toFixed(1),
    missMsPerList: +(missMs / lists).toFixed(1),
    hitUs: +hitUs.toFixed(1),
    checksum,
  }),
);
