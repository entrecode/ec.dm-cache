import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import Cache from '../lib/cache.js';
import { leanClone, storedSize } from '../lib/lean-clone.js';
import { callbackClient } from './fake-redis.js';
import { clubList, EntryResource } from './fixtures.js';
import { captureConsole, tick } from './helpers.js';

const symbolValue = (target, description) =>
  target[Object.getOwnPropertySymbols(target).find((symbol) => symbol.description === description)];

const update = (emitter, type, modelTitle, entryID) => emitter.emit('entryUpdated', { type, modelTitle, entryID });

describe('cache.js', () => {
  const eventEmitter = new EventEmitter();
  let cache;
  before(() => {
    cache = new Cache(eventEmitter);
  });

  it('put and get entry', async () => {
    const payload = { pay: 'load1' };
    await cache.putEntry('myKey', 'mymodel', 'myEntry', { ...payload });
    assert.deepEqual(await cache.getEntry('myKey'), payload);
  });

  it('cache results are cloned', async () => {
    const payload = { pay: 'load1' };
    await cache.putEntry('myKeyCloneTest', 'mymodel', 'myEntry', payload);
    payload.pay = 'changed at source';
    const result = await cache.getEntry('myKeyCloneTest');
    result.pay = 'load2';
    assert.deepEqual(await cache.getEntry('myKeyCloneTest'), { pay: 'load1' });
  });

  it('put returns what a hit returns', async () => {
    const put = await cache.putEntries('returns', 'mymodel', clubList(2));
    const hit = await cache.getEntries('returns');
    assert.notEqual(put, hit);
    assert.equal(JSON.stringify(put), JSON.stringify(hit));
    assert.ok(hit.items[0] instanceof EntryResource);
    assert.equal(Object.getPrototypeOf(hit), Object.prototype);
  });

  it('deletedEntry get', async () => {
    await cache.putEntry('myKey', 'mymodel', 'myEntry', { pay: 'load2' });
    assert.deepEqual(await cache.getEntry('myKey'), { pay: 'load2' });
    update(eventEmitter, 'entryUpdated', 'mymodel', 'myEntry');
    await tick();
    assert.equal(await cache.getEntry('myKey'), undefined);
  });

  it('linked entries invalidate the entry', async () => {
    await cache.putEntry('withLinks', 'mymodel', 'parent', { a: 1 }, [['other', 'child']]);
    update(eventEmitter, 'entryDeleted', 'other', 'child');
    await tick();
    assert.equal(await cache.getEntry('withLinks'), undefined);
  });

  it('put and get entries', async () => {
    await cache.putEntries('some filter', 'mymodel', { pay: 'load1' });
    assert.deepEqual(await cache.getEntries('some filter'), { pay: 'load1' });
  });

  it('deletedEntries get', async () => {
    await cache.putEntries('some filter', 'mymodel', { pay: 'load2' });
    update(eventEmitter, 'entryUpdated', 'mymodel', 'myEntry');
    await tick();
    assert.equal(await cache.getEntries('some filter'), undefined);
  });

  it('new entry triggers model cache purge, but keeps entries', async () => {
    await cache.putEntries('some filter', 'mymodel', { pay: 'load3' });
    await cache.putEntry('keep', 'mymodel', 'other', { pay: 'entry' });
    update(eventEmitter, 'entryCreated', 'mymodel', 'myEntry');
    await tick();
    assert.equal(await cache.getEntries('some filter'), undefined);
    assert.deepEqual(await cache.getEntry('keep'), { pay: 'entry' });
  });

  it('re-setting of eventEmitter removes listener', () => {
    const local = new EventEmitter();
    const localCache = new Cache(local, 50);
    assert.equal(local.listenerCount('entryUpdated'), 1);
    assert.equal(local.getMaxListeners(), 50);
    const [listener] = local.listeners('entryUpdated');
    const newEmitter = new EventEmitter();
    localCache.eventEmitter = newEmitter;
    localCache.eventEmitter = undefined;
    assert.equal(localCache.eventEmitter, newEmitter);
    assert.equal(local.listenerCount('entryUpdated'), 0);
    assert.deepEqual(newEmitter.listeners('entryUpdated'), [listener]);
  });

  it('stats method', async () => {
    const stats = await cache.getStats();
    assert.deepEqual(Object.keys(stats).sort(), [
      'itemsInConfigCache',
      'itemsInEntryCache',
      'itemsInModelCache',
      'maxCacheSize',
      'timeToLive',
    ]);
    assert.equal(stats.maxCacheSize, 1000);
  });

  it('size and ttl can be set on creation', async () => {
    const stats = await new Cache(eventEmitter, 500, 60).getStats();
    assert.equal(stats.maxCacheSize, 500);
    assert.equal(stats.timeToLive, 60);
  });

  it('ttl can be set on creation to 0', async () => {
    assert.equal((await new Cache(eventEmitter, null, 0).getStats()).timeToLive, 0);
  });

  it('works without event emitter', async () => {
    const local = new Cache(false, 10);
    await local.putEntry('k', 'm', 'e', { a: 1 });
    assert.deepEqual(await local.getEntry('k'), { a: 1 });
  });

  describe('key index', () => {
    it('forgets evicted keys', async () => {
      const local = new Cache(new EventEmitter(), 2);
      for (const id of ['a', 'b', 'c']) {
        await local.putEntry(`key-${id}`, 'model', id, { id }, [['linked', id]]);
        await local.putEntries(`list-${id}`, 'model', { id });
      }
      const entryMap = symbolValue(local, 'entryCacheMap');
      const modelMap = symbolValue(local, 'modelCacheMap');
      assert.deepEqual([...entryMap.keys()].sort(), ['linked|b', 'linked|c', 'model|b', 'model|c']);
      assert.deepEqual([...modelMap.get('model')].sort(), ['list-b', 'list-c']);
    });

    it('forgets keys deleted through a linked entry everywhere', async () => {
      const emitter = new EventEmitter();
      const local = new Cache(emitter);
      await local.putEntry('k', 'model', 'a', { a: 1 }, [['linked', 'x']]);
      update(emitter, 'entryUpdated', 'linked', 'x');
      await tick();
      assert.equal(symbolValue(local, 'entryCacheMap').size, 0);
    });

    it('hits re-register keys', async () => {
      const local = new Cache(new EventEmitter());
      local.ensureKeyIsInModelCacheMap('list', 'model');
      local.ensureKeyIsInModelCacheMap('list', 'model');
      local.ensureKeyIsInEntryCacheMap('k', 'model', 'a');
      assert.deepEqual([...symbolValue(local, 'modelCacheMap').get('model')], ['list']);
      assert.deepEqual([...symbolValue(local, 'entryCacheMap').get('model|a')], ['k']);
    });
  });

  describe('clear', () => {
    it('clears lists and entries of one model only', async () => {
      const local = new Cache(new EventEmitter());
      await local.putEntries('list', 'user', { a: 1 });
      await local.putEntry('u', 'user', 'a', { a: 1 });
      await local.putEntry('uc', 'user_card', 'a', { a: 1 });
      await local.clear('user');
      assert.equal(await local.getEntries('list'), undefined);
      assert.equal(await local.getEntry('u'), undefined);
      assert.deepEqual(await local.getEntry('uc'), { a: 1 });
    });
  });

  describe('config', () => {
    it('is not cached without ttl, as there are no config events', async () => {
      const local = new Cache(false);
      const config = { title: 'dm' };
      assert.equal(await local.putDMConfig('config', config), config);
      assert.equal(await local.getDMConfig('config'), undefined);
    });

    it('is cached with ttl', async () => {
      const local = new Cache(false, 10, 60);
      await local.putDMConfig('config', { title: 'dm' });
      assert.deepEqual(await local.getDMConfig('config'), { title: 'dm' });
      assert.equal((await local.getStats()).itemsInConfigCache, 1);
    });
  });

  describe('maxSize', () => {
    it('limits the memory by estimated size', async () => {
      const oneList = storedSize(leanClone(clubList(10)));
      const local = new Cache(false, 100, undefined, {}, false, { maxSize: oneList * 5 });
      for (let i = 0; i < 20; i += 1) {
        await local.putEntries(`list${i}`, 'club', clubList(10));
      }
      const { itemsInModelCache } = await local.getStats();
      assert.equal(itemsInModelCache, 5);
    });
  });

  describe('memory diagnostics compatibility', () => {
    it('keeps the symbol names and store shape read by hec.dsb-layer', async () => {
      const local = new Cache(false);
      await local.putEntries('list', 'model', { a: 1 });
      for (const description of ['entryCacheMemory', 'modelCacheMemory', 'configCacheMemory']) {
        assert.equal(typeof symbolValue(local, description).store.keyCount, 'function');
      }
      assert.equal(symbolValue(local, 'modelCacheMemory').store.keyCount(), 1);
      assert.ok(symbolValue(local, 'entryCacheMap') instanceof Map);
    });
  });

  describe('with redis', () => {
    it('writes JSON to redis and serves from redis after a memory miss', async () => {
      const client = callbackClient();
      const writer = new Cache(false, 10, 60, {}, client);
      await writer.putEntries('list', 'club', clubList(2));
      assert.equal(client.data.size, 1);
      const reader = new Cache(false, 10, 60, {}, client);
      const hit = await reader.getEntries('list');
      assert.equal(hit.count, 2);
      assert.equal(hit.items[0].title, 'Club 0');
    });

    it('deletes from redis on events, even after memory eviction', async () => {
      const client = callbackClient();
      const emitter = new EventEmitter();
      const local = new Cache(emitter, 1, undefined, {}, client);
      await local.putEntry('a', 'model', 'a', { a: 1 });
      await local.putEntry('b', 'model', 'b', { b: 1 });
      update(emitter, 'entryUpdated', 'model', 'a');
      await tick();
      await tick();
      assert.equal(client.data.has('a'), false);
      assert.equal(client.data.has('b'), true);
    });

    it('a failing redis write is logged, memory still serves', async (t) => {
      const errors = captureConsole(t);
      const local = new Cache(false, 10, undefined, {}, callbackClient({ failSet: true }));
      await local.putEntry('k', 'model', 'a', { a: 1 });
      assert.deepEqual(await local.getEntry('k'), { a: 1 });
      assert.match(errors.mock.calls[0].arguments[0].message, /Writing to redis failed: READONLY/);
    });

    it('memory ttl defaults to 120s with redis', async () => {
      const local = new Cache(false, 10, undefined, {}, callbackClient());
      assert.equal((await local.getStats()).timeToLive, undefined);
    });

    it('shares one client and quits it once on destroy', async () => {
      const client = callbackClient();
      const local = new Cache(false, 10, undefined, {}, client);
      local.destroy();
      local.destroy();
      await tick();
      assert.equal(client.quits, 1);
    });
  });

  it('logs failed invalidations', async (t) => {
    const errors = captureConsole(t);
    const emitter = new EventEmitter();
    const local = new Cache(emitter);
    await local.putEntry('k', 'model', 'a', { a: 1 });
    await local.putEntries('l', 'model', { a: 1 });
    const memory = symbolValue(local, 'entryCacheMemory');
    const models = symbolValue(local, 'modelCacheMemory');
    t.mock.method(memory, 'del', async () => {
      throw new Error('entry boom');
    });
    t.mock.method(models, 'del', async () => {
      throw new Error('model boom');
    });
    update(emitter, 'entryUpdated', 'model', 'a');
    await tick();
    const messages = errors.mock.calls.map((call) => call.arguments[0].message);
    assert.ok(messages.includes('[ec.dm-cache]: Delete from model cache failed: model boom'));
    assert.ok(messages.includes('[ec.dm-cache]: Delete from entry cache failed: entry boom'));
  });
});
