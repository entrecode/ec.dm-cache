import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import cloneDeep from 'lodash/cloneDeep.js';
import DMCache from '../dm-cache.js';
import { clubList, clubEntry, EntryResource } from './fixtures.js';
import { assertSameShape, captureConsole, tick } from './helpers.js';

const symbolValue = (target, description) =>
  target[Object.getOwnPropertySymbols(target).find((symbol) => symbol.description === description)];

const sourceEntries = {
  'testModel3|entry0|1|': { id: '3' },
  'testModel3|entry3|1|': { id: '7' },
  'testModel3|entry1|1|["myfield"]': { id: '4' },
  'testModel3|entry2|2|': { id: '5' },
};
const sourceLists = { testModel1: { id: '1' }, testModel2: { id: '2' }, testModel4: { id: '6' } };

// DMCache with the data manager and event source stubbed, the real cache in between
function stubbedCache(options) {
  const dmCache = new DMCache({ sdkInstance: { id: 'abcdefgh' }, appendSource: false, ...options });
  const datamanager = symbolValue(dmCache, 'dataManager');
  const cache = symbolValue(dmCache, 'cache');
  const eventSource = symbolValue(dmCache, 'eventSource');
  mock.method(datamanager, 'getEntry', async (modelTitle, entryID, { fields, levels }) => {
    const result = sourceEntries[`${modelTitle}|${entryID}|${levels}|${fields ? JSON.stringify(fields) : ''}`];
    if (!result) {
      throw new Error('not found');
    }
    return result;
  });
  mock.method(datamanager, 'getEntries', async (modelTitle) => {
    if (!sourceLists[modelTitle]) {
      throw new Error('not found');
    }
    return sourceLists[modelTitle];
  });
  mock.method(datamanager, 'findLinkedEntries', (result) =>
    result.id === '5'
      ? [
          ['testModel2', 'entryx'],
          ['testModel3', 'entry0'],
        ]
      : [],
  );
  for (const method of ['getEntry', 'getEntries', 'storeEntry', 'storeEntries']) {
    mock.method(cache, method);
  }
  if (eventSource) {
    mock.method(eventSource, 'watchEntry', async () => {});
    mock.method(eventSource, 'watchModel', async () => {});
  }
  const reset = () => {
    dmCache.appendSource = false;
    for (const fn of [
      datamanager.getEntry,
      datamanager.getEntries,
      cache.getEntry,
      cache.getEntries,
      cache.storeEntry,
      cache.storeEntries,
      eventSource?.watchEntry,
      eventSource?.watchModel,
    ]) {
      fn?.mock.resetCalls();
    }
  };
  return { dmCache, datamanager, cache, eventSource, reset };
}

const args = (fn, call = 0) => fn.mock.calls[call]?.arguments;
const calledWith = (fn, ...expected) =>
  assert.ok(fn.mock.calls.some((call) => isDeepStrictEqual(call.arguments.slice(0, expected.length), expected)));
const notCalled = (fn) => assert.equal(fn.mock.callCount(), 0);

for (const withRabbitMQ of [true, false]) {
  describe(`dm-cache module${withRabbitMQ ? '' : ' without rabbitMQ'}`, () => {
    let dmCache;
    let datamanager;
    let cache;
    let eventSource;
    let reset;
    before(() => {
      ({ dmCache, datamanager, cache, eventSource, reset } = stubbedCache(
        withRabbitMQ ? { rabbitMQChannel: { addSetup: async () => {} } } : {},
      ));
    });
    beforeEach(() => reset());

    describe('getEntries', () => {
      it('returns from datamanager and watches model', async () => {
        const result = await dmCache.getEntries('testModel1');
        assert.equal(result.id, '1');
        assert.deepEqual(args(cache.getEntries), ['testModel1|']);
        assert.deepEqual(args(cache.storeEntries), ['testModel1|', 'testModel1', { id: '1' }]);
        if (withRabbitMQ) {
          assert.deepEqual(args(eventSource.watchModel), ['testModel1']);
        }
      });

      it('appendSource (returns from datamanager)', async () => {
        dmCache.appendSource = true;
        const result = await dmCache.getEntries('testModel4');
        assert.equal(result.id, '6');
        assert.equal(result.dmCacheHitFrom, 'source');
      });

      it('returns from cache and does nothing else', async () => {
        assert.equal((await dmCache.getEntries('testModel2', { size: 1 })).id, '2');
        reset();
        const result = await dmCache.getEntries('testModel2', { size: 1 });
        assert.equal(result.id, '2');
        assert.deepEqual(args(cache.getEntries), ['testModel2|{"size":1}']);
        notCalled(cache.storeEntries);
        notCalled(datamanager.getEntries);
        if (withRabbitMQ) {
          assert.deepEqual(args(eventSource.watchModel), ['testModel2']);
        }
      });

      it('appendSource (returns from cache)', async () => {
        await dmCache.getEntries('testModel2', { size: 1 });
        dmCache.appendSource = true;
        const result = await dmCache.getEntries('testModel2', { size: 1 });
        assert.equal(result.id, '2');
        assert.equal(result.dmCacheHitFrom, 'cache');
      });

      it('fails early if missing model title', async () => {
        await assert.rejects(dmCache.getEntries(), {
          message: "modelTitle 'undefined' given to dmCache.getEntries is invalid!",
        });
        notCalled(cache.getEntries);
      });

      it('passes source errors through', async () => {
        await assert.rejects(dmCache.getEntries('unknown'), /not found/);
      });
    });

    describe('getEntry', () => {
      it('returns from datamanager and watches entry', async () => {
        const result = await dmCache.getEntry('testModel3', 'entry0');
        assert.equal(result.id, '3');
        assert.deepEqual(args(cache.getEntry), ['testModel3|entry0']);
        assert.deepEqual(args(cache.storeEntry), ['testModel3|entry0', 'testModel3', 'entry0', { id: '3' }, []]);
        if (withRabbitMQ) {
          assert.deepEqual(args(eventSource.watchEntry), ['testModel3', 'entry0']);
        }
      });

      it('also works with liteEntry object', async () => {
        assert.equal((await dmCache.getEntry('testModel3', { id: 'entry0' })).id, '3');
        assert.deepEqual(args(cache.getEntry), ['testModel3|entry0']);
      });

      it('appendSource (returns from datamanager)', async () => {
        dmCache.appendSource = true;
        const result = await dmCache.getEntry('testModel3', 'entry3');
        assert.equal(result.id, '7');
        assert.equal(result.dmCacheHitFrom, 'source');
      });

      it('returns from cache and does nothing else', async () => {
        assert.equal((await dmCache.getEntry('testModel3', 'entry1', ['myfield'])).id, '4');
        assert.deepEqual(args(cache.getEntry), ['testModel3|entry1|["myfield"]']);
        assert.deepEqual(args(cache.storeEntry), [
          'testModel3|entry1|["myfield"]',
          'testModel3',
          'entry1',
          { id: '4' },
          [],
        ]);
        reset();
        const result = await dmCache.getEntry('testModel3', 'entry1', ['myfield']);
        assert.equal(result.id, '4');
        notCalled(datamanager.getEntry);
        notCalled(cache.storeEntry);
        if (withRabbitMQ) {
          assert.deepEqual(args(eventSource.watchEntry), ['testModel3', 'entry1']);
        }
      });

      it('appendSource (returns from cache)', async () => {
        await dmCache.getEntry('testModel3', 'entry1', ['myfield']);
        dmCache.appendSource = true;
        const result = await dmCache.getEntry('testModel3', 'entry1', ['myfield']);
        assert.equal(result.id, '4');
        assert.equal(result.dmCacheHitFrom, 'cache');
      });

      it('leveled request watches all linked entries', async () => {
        const result = await dmCache.getEntry('testModel3', 'entry2', null, 2);
        assert.equal(result.id, '5');
        assert.deepEqual(args(cache.getEntry), ['testModel3|entry2|2']);
        assert.deepEqual(args(cache.storeEntry).slice(0, 4), [
          'testModel3|entry2|2',
          'testModel3',
          'entry2',
          { id: '5' },
        ]);
        if (withRabbitMQ) {
          calledWith(eventSource.watchEntry, 'testModel3', 'entry2');
          calledWith(eventSource.watchEntry, 'testModel2', 'entryx');
          calledWith(eventSource.watchEntry, 'testModel3', 'entry0');
        }
      });

      it('transform function works', async () => {
        assert.equal(await dmCache.getEntry('testModel3', 'entry0', null, 1, (x) => x.id), '3');
      });

      it('fails early if missing model title', async () => {
        await assert.rejects(dmCache.getEntry(), {
          message: "modelTitle 'undefined' given to dmCache.getEntry is invalid!",
        });
        notCalled(cache.getEntry);
      });

      it('fails early if missing entryID', async () => {
        await assert.rejects(dmCache.getEntry('testModel3'), {
          message: "entryID 'undefined' given to dmCache.getEntry is invalid!",
        });
        await assert.rejects(dmCache.getEntry('testModel3', null), {
          message: "entryID 'null' given to dmCache.getEntry is invalid!",
        });
        notCalled(cache.getEntry);
      });

      it('fails early if transform function no function', async () => {
        await assert.rejects(dmCache.getEntry('testModel3', 'entry0', [], 1, true), {
          message: 'transformFunction given to dmCache.getEntry is invalid!',
        });
        notCalled(cache.getEntry);
      });
    });

    describe('assetHelper', () => {
      it('not implemented', async () => {
        await assert.rejects(dmCache.assetHelper(), { message: 'not implemented' });
      });
    });

    it('stats method', async () => {
      const stats = await dmCache.getStats();
      assert.equal(stats.maxCacheSize, 1000);
      assert.equal(Object.keys(stats).length, 5);
    });
  });
}

describe('constructor', () => {
  it('fail if missing dm/sdk instance', () => {
    assert.throws(() => new DMCache({ rabbitMQChannel: true }), /missing sdkInstance/);
  });

  it('succeed if SDK instance', () => {
    assert.ok(new DMCache({ sdkInstance: true }) instanceof DMCache);
  });

  it('appendSource can be set directly', () => {
    assert.equal(new DMCache({ sdkInstance: true, appendSource: true }).appendSource, true);
  });

  it('exposes sdk and eventEmitter', () => {
    const sdkInstance = { shortID: 'abcdef01' };
    const withoutChannel = new DMCache({ sdkInstance });
    assert.equal(withoutChannel.sdk, sdkInstance);
    assert.equal(withoutChannel.eventEmitter, false);
    assert.equal(withoutChannel.watchEntry('m'), false);
    assert.equal(withoutChannel.watchModel('m'), false);
    const withChannel = new DMCache({ sdkInstance, rabbitMQChannel: { addSetup: async () => {} } });
    assert.equal(typeof withChannel.eventEmitter.on, 'function');
  });

  it('passes cacheSize, timeToLive and maxSize to the cache', async () => {
    const dmCache = new DMCache({ sdkInstance: {}, cacheSize: 7, timeToLive: 30, maxSize: 1000 });
    assert.deepEqual(await dmCache.getStats(), {
      maxCacheSize: 7,
      timeToLive: 30,
      itemsInEntryCache: 0,
      itemsInModelCache: 0,
      itemsInConfigCache: 0,
    });
  });
});

describe('with ec.sdk resources', () => {
  const sdkInstance = (overrides = {}) => ({
    shortID: 'abcdef01',
    entryList: mock.fn(async (_model, options) => clubList(options?.size ?? 3)),
    entry: mock.fn(async (_model, id, options) =>
      clubEntry(Number(id.replace('club', '')), { nestedRegion: options._levels > 1 }),
    ),
    resolve: mock.fn(async () => ({ config: { title: 'dm' } })),
    ...overrides,
  });

  const legacyHit = (value) => ({ ...cloneDeep(value) });
  const dropped = ['resource', 'original', 'traversal'].map((name) => Symbol.for(name));

  it('list hits look like before and keep item methods', async () => {
    const sdk = sdkInstance();
    const dmCache = new DMCache({ sdkInstance: sdk });
    const fromSource = await dmCache.getEntries('club', { size: 4 });
    const fromCache = await dmCache.getEntries('club', { size: 4 });
    assert.equal(sdk.entryList.mock.callCount(), 1);
    assertSameShape(fromCache, legacyHit(clubList(4)), { skipTopLevel: dropped });
    assertSameShape(fromSource, legacyHit(clubList(4)), { skipTopLevel: dropped });
    assert.ok(fromCache.items[0] instanceof EntryResource);
    assert.equal(fromCache.items[0].getTitle(), 'Club 0');
    assert.notEqual(fromCache, fromSource);
  });

  it('entry hits look like before and invalidate linked entries', async () => {
    const emitterChannel = { addSetup: async () => {} };
    const dmCache = new DMCache({ sdkInstance: sdkInstance(), rabbitMQChannel: emitterChannel });
    const eventSource = symbolValue(dmCache, 'eventSource');
    mock.method(eventSource, 'watchEntry', async () => {});
    const hit = await dmCache.getEntry('club', 'club2', null, 2);
    const reference = clubEntry(2, { nestedRegion: true });
    assert.ok(reference.region);
    assertSameShape(await dmCache.getEntry('club', 'club2', null, 2), legacyHit(reference), { skipTopLevel: dropped });
    assert.equal(hit.region.name, 'Region 2');
    assert.deepEqual(
      eventSource.watchEntry.mock.calls.map((call) => call.arguments),
      [
        ['club', 'club2'],
        ['region', 'region2'],
        // like before, a hit has no links to scan; linked entries were indexed and watched on put
        ['club', 'club2'],
      ],
    );
    dmCache.eventEmitter.emit('entryUpdated', { type: 'entryUpdated', modelTitle: 'region', entryID: 'region2' });
    await tick();
    assert.equal((await dmCache.getStats()).itemsInEntryCache, 0);
  });

  it('namespaces keys, redisConfig.namespace wins', async () => {
    const plain = new DMCache({ sdkInstance: sdkInstance(), namespace: 'ns' });
    const cache = symbolValue(plain, 'cache');
    mock.method(cache, 'getEntries');
    await plain.getEntries('club');
    assert.deepEqual(cache.getEntries.mock.calls[0].arguments, ['ns|club|']);

    const redisNamespaced = new DMCache({
      sdkInstance: sdkInstance(),
      namespace: 'ns',
      redisConfig: { namespace: 'redis-ns' },
    });
    const redisCache = symbolValue(redisNamespaced, 'cache');
    mock.method(redisCache, 'getEntry');
    await redisNamespaced.getEntry('club', 'club1');
    assert.deepEqual(redisCache.getEntry.mock.calls[0].arguments, ['redis-ns|club|club1']);
  });

  it('getDMConfig is fetched every time without ttl', async () => {
    const sdk = sdkInstance();
    const dmCache = new DMCache({ sdkInstance: sdk, appendSource: true });
    assert.deepEqual(await dmCache.getDMConfig(), { title: 'dm', dmCacheHitFrom: 'source' });
    await dmCache.getDMConfig();
    assert.equal(sdk.resolve.mock.callCount(), 2);
  });

  it('getDMConfig is cached with ttl', async () => {
    const sdk = sdkInstance();
    const dmCache = new DMCache({ sdkInstance: sdk, appendSource: true, timeToLive: 60 });
    await dmCache.getDMConfig();
    assert.deepEqual(await dmCache.getDMConfig(), { title: 'dm', dmCacheHitFrom: 'cache' });
    assert.equal(sdk.resolve.mock.callCount(), 1);
  });

  it('getDMConfig needs the ec.sdk wrapper', async () => {
    const dmCache = new DMCache({ sdkInstance: sdkInstance() });
    const symbol = Object.getOwnPropertySymbols(dmCache).find((s) => s.description === 'dataManager');
    dmCache[symbol] = { id: 'legacy' };
    await assert.rejects(dmCache.getDMConfig(), /getDMConfig only available with ec.sdk/);
  });

  it('logs failed watches instead of rejecting', async (t) => {
    const errors = captureConsole(t);
    const dmCache = new DMCache({ sdkInstance: sdkInstance(), rabbitMQChannel: { addSetup: async () => {} } });
    const eventSource = symbolValue(dmCache, 'eventSource');
    mock.method(eventSource, 'watchEntry', async () => {
      throw new Error('no channel');
    });
    mock.method(eventSource, 'watchModel', async () => {
      throw new Error('no channel');
    });
    await dmCache.getEntry('club', 'club1');
    await dmCache.getEntries('club');
    await tick();
    assert.deepEqual(
      errors.mock.calls.map((call) => call.arguments[0].message),
      ['Could not watch Entry: no channel', 'Could not watch Entry: no channel'],
    );
    assert.equal(await dmCache.watchModel('club').catch((error) => error.message), 'no channel');
    assert.equal(await dmCache.watchEntry('club').catch((error) => error.message), 'no channel');
  });

  it('clear and destroy', async () => {
    const dmCache = new DMCache({ sdkInstance: sdkInstance() });
    await dmCache.getEntries('club');
    dmCache.clear('club');
    await tick();
    assert.equal((await dmCache.getStats()).itemsInModelCache, 0);
    dmCache.destroy();
  });

  describe('concurrent misses', () => {
    const deferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    it('share one list request, each caller gets its own copy', async () => {
      const pending = deferred();
      const sdk = sdkInstance({ entryList: mock.fn(() => pending.promise) });
      const dmCache = new DMCache({ sdkInstance: sdk, appendSource: true });
      const calls = [dmCache.getEntries('club', { size: 3 }), dmCache.getEntries('club', { size: 3 })];
      const other = dmCache.getEntries('club', { size: 4 });
      pending.resolve(clubList(3));
      const [first, second] = await Promise.all(calls);
      await other;
      assert.equal(sdk.entryList.mock.callCount(), 2);
      assert.notEqual(first, second);
      assert.equal(first.items, second.items);
      assert.equal(first.dmCacheHitFrom, 'source');
      assert.equal(second.dmCacheHitFrom, 'source');
      first.extra = true;
      assert.equal(second.extra, undefined);
      assert.equal((await dmCache.getEntries('club', { size: 3 })).dmCacheHitFrom, 'cache');
    });

    it('share one entry request, watch and transform per caller', async () => {
      const pending = deferred();
      const sdk = sdkInstance({ entry: mock.fn(() => pending.promise) });
      const dmCache = new DMCache({ sdkInstance: sdk, rabbitMQChannel: { addSetup: async () => {} } });
      const eventSource = symbolValue(dmCache, 'eventSource');
      mock.method(eventSource, 'watchEntry', async () => {});
      const calls = [
        dmCache.getEntry('club', 'club2'),
        dmCache.getEntry('club', 'club2', null, 1, (entry) => entry.title),
      ];
      pending.resolve(clubEntry(2));
      const [entry, title] = await Promise.all(calls);
      assert.equal(sdk.entry.mock.callCount(), 1);
      assert.equal(entry.title, 'Club 2');
      assert.equal(title, 'Club 2');
      assert.deepEqual(
        eventSource.watchEntry.mock.calls.map((call) => call.arguments),
        [
          ['club', 'club2'],
          ['region', 'region2'],
          ['club', 'club2'],
          ['region', 'region2'],
        ],
      );
    });

    it('a failed request fails all waiting callers once, the next call retries', async () => {
      const pending = deferred();
      const entryList = mock.fn(() => pending.promise);
      const dmCache = new DMCache({ sdkInstance: sdkInstance({ entryList }) });
      const calls = [dmCache.getEntries('club'), dmCache.getEntries('club')];
      pending.reject(new Error('dm down'));
      for (const result of await Promise.allSettled(calls)) {
        assert.equal(result.reason.message, 'dm down');
      }
      entryList.mock.mockImplementation(async () => clubList(2));
      assert.equal((await dmCache.getEntries('club')).count, 2);
      assert.equal(entryList.mock.callCount(), 2);
    });
  });

  it('passes watchEntryLimit to the event source', async () => {
    const bindings = [];
    const channel = {
      assertQueue: async () => ({ queue: 'q' }),
      bindQueue: async (_queue, _exchange, key) => bindings.push(key),
      unbindQueue: async () => {},
      consume: async () => {},
      on: () => {},
    };
    const dmCache = new DMCache({
      sdkInstance: sdkInstance(),
      watchEntryLimit: 1,
      rabbitMQChannel: { addSetup: async (setup) => setup(channel), removeSetup: async () => {} },
    });
    await dmCache.getEntry('club', 'club1', null, 0);
    await dmCache.getEntry('club', 'club2', null, 0);
    await tick();
    assert.ok(bindings.includes('abcdef01.club.#'));
  });

  it('assetHelper is not implemented', async () => {
    await assert.rejects(new DMCache({ sdkInstance: sdkInstance() }).assetHelper(), /not implemented/);
  });
});

describe('module formats', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));

  it('CommonJS require returns the class', () => {
    const out = execFileSync(
      process.execPath,
      [
        '-e',
        "const D = require('ec.dm-cache'); const c = new D({ sdkInstance: {} }); console.log(typeof D, D.name, c.constructor === D)",
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(out.trim(), 'function DMCache true');
  });

  it('ESM import returns the same class', async () => {
    const { default: imported } = await import('ec.dm-cache');
    assert.equal(imported, DMCache);
  });
});
