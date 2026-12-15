# ec.dm-cache

Caches Data Manager entries and entry lists for Node.js and keeps them fresh with live invalidation over AMQP
(RabbitMQ). By entrecode.

`getEntry(modelTitle, entryID)` gets an entry, `getEntries(modelTitle, options)` gets an entry list. Unlike calling
ec.sdk directly, results come from an in-memory cache (optionally backed by redis), and Data Manager events remove
changed entries from it. You get maximum caching without stale data. AMQP is optional; without it, set a
`timeToLive`.

Model structure changes are not reflected in the cache, as there are no events for them.

## How it works

There are two caches: one for single entries (by ID) and one for entry lists. Leveled requests and field filters are
supported.

- When an entry is updated or deleted, every cached call that contains it is removed: the entry itself, leveled
  requests that include it, and entries that link to it.
- Any event of a model, including `entryCreated`, removes all cached lists of that model.
- Each DMCache instance has its own cache, so you can use several Data Managers in one process. With redis, use
  `namespace` or `redisConfig.db` to separate instances.
- Concurrent misses for the same key share one Data Manager request.

### What a cache hit returns

A hit returns a new top-level object each time (a shallow copy without methods). Entry list items and leveled entries
inside it are ec.sdk `EntryResource` objects with their methods (`getLink`, `toOriginal`, …), and date fields are
`Date` objects.

These nested objects are shared between hits of the same key. Treat them as read-only: changing an item changes it
for every later hit until the entry is invalidated. Copy what you need to modify.

Results served from redis (after a memory miss) are plain JSON without methods.

## Setup

Add this to the dependencies in your package.json, then `npm install`:

```
"ec.dm-cache": "github:entrecode/ec.dm-cache#semver:^0.14.0",
```

Requires Node.js >= 20.19. The package is an ES module with a CommonJS entry:

```js
import DMCache from 'ec.dm-cache'; // ESM
const DMCache = require('ec.dm-cache'); // CommonJS
```

TypeScript types ship with the package (`Options`, `RedisConfig`, `Stats` as named type exports, `DMCache.Options` etc.
in CommonJS). Entry results are `any` by default; pass a type to narrow them: `cache.getEntries<EntryList>('club')`.

## Usage with `ec.amqp` and `ec.sdk`

```js
import DMCache from 'ec.dm-cache';
import amqp from 'ec.amqp';
import { PublicAPI } from 'ec.sdk';

const dataManager = new PublicAPI(config.dm.shortID, { environment: config.dm.env, noCookie: true }, true);

// a ChannelWrapper from amqp-connection-manager, as returned by ec.amqp
const rabbitMQChannel = await amqp.plainChannel('publicAPI');

const dmCache = new DMCache({
  sdkInstance: dataManager,
  rabbitMQChannel,
  namespace: 'myproject',
  cacheSize: 1000,
});

const entry = await dmCache.getEntry('myModel', 'myEntryID');
const list = await dmCache.getEntries('myModel', { size: 50 });
```

## API

### `new DMCache(options)`

| option            | description                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sdkInstance`     | ec.sdk `PublicAPI` instance _(required)_                                                                                                                                                |
| `rabbitMQChannel` | amqp-connection-manager ChannelWrapper connected to the `publicAPI` exchange. All DMCaches on one channel share one queue.                                                              |
| `namespace`       | prefix for cache keys, to separate instances in one redis                                                                                                                               |
| `cacheSize`       | max number of items in each memory cache _(default: 1000)_                                                                                                                              |
| `maxSize`         | max approximate size in bytes of all items in each memory cache; least recently used items are dropped first _(default: not set)_                                                       |
| `timeToLive`      | seconds until cached items expire _(default: not set; with redis, memory items expire after 120 seconds)_                                                                               |
| `appendSource`    | add `dmCacheHitFrom: 'cache' \| 'source'` to each result _(default: false)_                                                                                                             |
| `watchEntryLimit` | above this many watched entries of one model, use one binding for the model instead of one per entry. Events are still filtered, so only watched entries are reported. _(default: 100)_ |
| `redisConfig`     | `{ active, host, port, db, password, username, url, tls, namespace }`, uses node-redis                                                                                                  |
| `redisClient`     | an existing redis client instead of `redisConfig` (node-redis 2/3 with callbacks, or 4+)                                                                                                |

### `dmCache.getEntry(modelTitle, entryID[, fields, levels, transformFunction])`

Returns a Promise of the entry, from cache if possible. `entryID` may also be an object with an `id` property.
`fields` (array) and `levels` (number, default 1) are passed to the Data Manager.

_Deprecated:_ `transformFunction` is applied to each result before it is returned; it may return a Promise.

### `dmCache.getEntries(modelTitle[, options])`

Returns a Promise of the entry list, from cache if possible. `options` are the ec.sdk `entryList` options
(filter, size, sort, …).

### `dmCache.getDMConfig()`

Returns a Promise of the public config of the Data Manager. There are no change events for the config, so it is only
cached when `timeToLive` is set.

### `dmCache.getStats()`

Returns a Promise of `{ maxCacheSize, timeToLive, itemsInEntryCache, itemsInModelCache, itemsInConfigCache }`.

### `dmCache.clear(modelTitle)`

Removes all cached lists and entries of a model.

### `dmCache.watchModel(modelTitle)`, `dmCache.watchEntry(modelTitle, entryID)`

Subscribe to events without loading anything. Loading through the cache does this automatically.

### `dmCache.destroy()`

Closes the redis connection.

### `dmCache.eventEmitter`

#### `channelOpen`

Emitted when the RabbitMQ channel is open, also after a reconnect.

```js
dmCache.eventEmitter.on('channelOpen', () => {
  dmCache.watchModel('myModel');
});
```

#### `entryUpdated`

Emitted for every event of a watched model or entry:

```js
dmCache.eventEmitter.on('entryUpdated', ({ type, modelTitle, entryID }) => {});
```

`type` is `entryCreated`, `entryUpdated` or `entryDeleted`. The event is always named `entryUpdated`; check `type` for
the Data Manager event type.

## Development

```
npm test                 # node:test; the redis tests start a redis container when docker is available
npm run coverage         # with coverage thresholds
npm run format           # prettier
npm run bench -- <path>  # memory and speed A/B against a checkout of another version
```

See [CHANGELOG.md](CHANGELOG.md) for changes.
