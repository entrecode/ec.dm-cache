import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import MemoryStore from '../lib/memory-store.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('memory-store', () => {
  it('get, set, del, keys', async () => {
    const store = new MemoryStore({ max: 10 });
    await store.set('a', { v: 1 });
    assert.deepEqual(await store.get('a'), { v: 1 });
    assert.deepEqual(await store.keys(), ['a']);
    await store.del('a');
    assert.equal(await store.get('a'), undefined);
  });

  it('stores by reference, cloning is the caller’s job', async () => {
    const store = new MemoryStore({ max: 10 });
    const value = {};
    await store.set('a', value);
    assert.equal(await store.get('a'), value);
  });

  it('evicts the least recently used item over max', async () => {
    const removed = [];
    const store = new MemoryStore({ max: 2, onRemove: (key) => removed.push(key) });
    await store.set('a', 1);
    await store.set('b', 2);
    await store.get('a');
    await store.set('c', 3);
    assert.deepEqual((await store.keys()).sort(), ['a', 'c']);
    assert.deepEqual(removed, ['b']);
  });

  it('does not report overwrites as removals', async () => {
    const removed = [];
    const store = new MemoryStore({ max: 2, onRemove: (key) => removed.push(key) });
    await store.set('a', 1);
    await store.set('a', 2);
    assert.deepEqual(removed, []);
    await store.del('a');
    assert.deepEqual(removed, ['a']);
  });

  it('expires after ttl seconds, ttl 0 means forever', async () => {
    const short = new MemoryStore({ max: 10, ttl: 0.02 });
    const forever = new MemoryStore({ max: 10, ttl: 0 });
    await short.set('a', 1);
    await forever.set('a', 1);
    await sleep(40);
    assert.equal(await short.get('a'), undefined);
    assert.equal(await forever.get('a'), 1);
  });

  it('maxSize bounds the estimated JSON size', async () => {
    const store = new MemoryStore({ max: 100, maxSize: 110 });
    await store.set('a', { text: 'x'.repeat(40) });
    await store.set('b', { text: 'x'.repeat(40) });
    await store.set('c', { text: 'x'.repeat(40) });
    assert.deepEqual((await store.keys()).sort(), ['b', 'c']);
    await store.set('huge', { text: 'x'.repeat(500) });
    assert.equal(await store.get('huge'), undefined);
  });

  it('exposes keyCount and dump like the cache-manager 4 store', async () => {
    const store = new MemoryStore({ max: 10 });
    await store.set('a', { v: 1 });
    assert.equal(store.store.keyCount(), 1);
    assert.deepEqual(await store.store.dump(), [['a', { value: { v: 1 } }]]);
  });
});
