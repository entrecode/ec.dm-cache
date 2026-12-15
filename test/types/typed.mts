import DMCache, { type Options, type Stats } from 'ec.dm-cache';

const options: Options = { sdkInstance: {}, cacheSize: 100, maxSize: 1_000_000, watchEntryLimit: 50 };
const cache = new DMCache(options);
const stats: Promise<Stats> = cache.getStats();
const title: Promise<string> = cache.getEntry('club', { id: 'x' }, ['title'], 2, (e) => String(e.title));
const list = cache.getEntries<{ items: { id: string }[] }>('club', { _count: 10 });
const internal = cache[Symbol.for('anything')];
void [stats, title, list, internal];
if (cache.eventEmitter) cache.eventEmitter.on('entryUpdated', () => {});
// @ts-expect-error modelTitle must be a string
void cache.getEntries(1);
// @ts-expect-error unknown method
void cache.getEntrys('club');
// @ts-expect-error sdkInstance is required
void new DMCache({ cacheSize: 1 });
