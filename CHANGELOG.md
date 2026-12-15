# Changelog

## 0.14.0

Memory: cached results take 3.6-3.8x less heap. Hits return the same shape as before.

- Lean copy on put instead of cache-manager's full `cloneDeep`:
  - the top-level HAL copies of a list or entry (resource, original JSON, traversal) are no longer stored. A hit
    is a plain object without methods, so nothing could reach them.
  - schemas are shared by reference instead of copied per list.
  - repeated strings are stored once.
  - list items and leveled entries are still `EntryResource` instances with all their methods, and Dates stay
    Dates. JSON output is identical.
- New option `maxSize`: bounds each memory cache by the approximate size of its items in bytes, in addition to
  the item count `cacheSize`. The size is measured while copying, so it costs nothing extra.
- Concurrent misses for the same key share one Data Manager request. Each caller still gets its own result
  object, with `dmCacheHitFrom: 'source'`.
- The key index for invalidation now forgets keys evicted from memory. It used to grow forever. With redis it
  keeps them, because redis may still serve those keys.
- A put no longer reads the value back from the cache; the result is built from the stored copy.

AMQP

- All DMCaches on one channel share one exclusive queue instead of one queue each. Bindings are reference
  counted and each message is acked once. Every DMCache still only emits `entryUpdated` for what it watches.
- One `error` listener per channel instead of one per DMCache (MaxListenersExceededWarning with many tenants).
- New option `watchEntryLimit` (default 100): above this many watched entries of one model, the model is bound
  once instead of once per entry. Events are filtered, so only watched entries are reported, as before.
- `channelOpen` is also emitted to DMCaches created after the channel opened.

Fixes

- `getDMConfig` read from the entry cache and never hit. Since there are no change events for the config, it
  is now cached only when `timeToLive` is set; without it, it is fetched every time as before.
- `clear('user')` also cleared entries of models starting with `user` (e.g. `user_card`).
- Leveled requests (`levels >= 2`) with a single entry field indexed and watched the characters of the linked
  model title instead of the linked entry.
- Failing redis writes and failing AMQP watches are logged instead of becoming unhandled rejections.
- `destroy()` closes the redis connection once. The config store's connection used to stay open.

Modernisation

- ES module with a CommonJS entry: `require('ec.dm-cache')` still returns the class (uses `require(esm)`,
  Node >= 20.19).
- TypeScript types for ESM and CommonJS. Code that passed hand-written stand-ins for `DMCache`, or relied on the
  package being untyped, may need small fixes.
- cache-manager 4 and cache-manager-redis-store replaced:
  - memory: lru-cache 11.
  - redis: node-redis, loaded only when `redisConfig` is used. All stores share one connection.
  - `redisClient` still accepts node-redis 2/3 clients (callbacks) as well as 4+ clients (promises).
- uuid replaced by `crypto.randomUUID`; async/await throughout.
- Tests on `node:test` instead of mocha/chai/sinon. Coverage via `npm run coverage` (100% lines/functions).
  The tests include equivalence checks against real ec.sdk resources and against a real redis (docker).
- GitHub Actions CI: tests on Node 20.19, 22, 24 and 26, plus coverage and prettier.
