import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import RedisStore, { createClient } from '../lib/redis-store.js';
import Cache from '../lib/cache.js';
import { callbackClient, promiseClient } from './fake-redis.js';
import { captureConsole } from './helpers.js';

describe('redis-store', () => {
  describe('callback client (node-redis 2/3)', () => {
    it('stores JSON with and without ttl', async () => {
      const client = callbackClient();
      await new RedisStore({ redisClient: client }).set('a', { x: 1 });
      await new RedisStore({ redisClient: client, ttl: 1.2 }).set('b', [1]);
      assert.equal(client.data.get('a'), '{"x":1}');
      assert.equal(client.ttls.get('b'), 2);
      assert.equal(client.ttls.has('a'), false);
    });

    it('reads, misses and deletes', async () => {
      const store = new RedisStore({ redisClient: callbackClient() });
      await store.set('k', { v: 'w' });
      assert.deepEqual(await store.get('k'), { v: 'w' });
      await store.del('k');
      assert.equal(await store.get('k'), undefined);
    });

    it('skips null and undefined', async () => {
      const client = callbackClient();
      const store = new RedisStore({ redisClient: client });
      await store.set('n', null);
      await store.set('u', undefined);
      assert.equal(client.data.size, 0);
    });

    it('rejects on errors', async () => {
      await assert.rejects(new RedisStore({ redisClient: callbackClient({ failSet: true }) }).set('k', 1), /READONLY/);
    });

    it('quits', async () => {
      const client = callbackClient();
      await new RedisStore({ redisClient: client }).quit();
      assert.equal(client.quits, 1);
    });
  });

  describe('promise client (node-redis 4+)', () => {
    it('stores with EX ttl, reads and deletes', async () => {
      const client = promiseClient();
      const store = new RedisStore({ redisClient: client, ttl: 60 });
      await store.set('k', { v: 1 });
      assert.deepEqual(client.options.get('k'), { EX: 60 });
      assert.deepEqual(await store.get('k'), { v: 1 });
      await store.del('k');
      assert.equal(await store.get('k'), undefined);
      await new RedisStore({ redisClient: client }).set('n', 'x');
      assert.equal(client.options.get('n'), undefined);
    });

    it('closes, and close errors are ignored', async () => {
      const client = promiseClient();
      await new RedisStore({ redisClient: client }).quit();
      assert.equal(client.closes, 1);
      client.close = async () => {
        throw new Error('closed');
      };
      await new RedisStore({ redisClient: client }).quit();
    });

    it('accepts a client promise to share a connection', async () => {
      const client = promiseClient();
      const store = new RedisStore({ redisClient: Promise.resolve(client) });
      await store.set('k', 1);
      assert.equal(await store.client, client);
    });
  });

  describe('createClient', () => {
    it('maps redisConfig to node-redis options and connects', async () => {
      let options;
      const events = [];
      const fake = {
        createClient: (o) => {
          options = o;
          return { on: (event) => events.push(event), connect: async () => events.push('connect') };
        },
      };
      await createClient(
        { host: 'redis', port: '6380', db: 2, password: 'p', username: 'u', active: true },
        async () => fake,
      );
      assert.deepEqual(options, { socket: { host: 'redis', port: 6380 }, database: 2, password: 'p', username: 'u' });
      assert.deepEqual(events, ['error', 'connect']);
      await createClient({ url: 'redis://x:1', tls: true }, async () => fake);
      assert.deepEqual(options, { url: 'redis://x:1', socket: { tls: true } });
    });

    it('logs redis errors instead of crashing', async (t) => {
      const errors = captureConsole(t);
      let onError;
      const fake = {
        createClient: () => ({
          on: (_event, listener) => {
            onError = listener;
          },
          connect: async () => {
            throw new Error('ECONNREFUSED');
          },
        }),
      };
      await createClient({}, async () => fake);
      onError(new Error('boom'));
      assert.match(errors.mock.calls[0].arguments[0], /redis: boom/);
    });

    it('loads node-redis by default', async (t) => {
      captureConsole(t);
      const client = await createClient({ host: '127.0.0.1', port: 1 });
      assert.equal(typeof client.sendCommand, 'function');
      client.destroy();
    });

    it('logs when the client cannot be created', async (t) => {
      const errors = captureConsole(t);
      const store = new RedisStore({}, async () => {
        throw new Error('no redis');
      });
      await assert.rejects(store.get('k'), /no redis/);
      assert.match(errors.mock.calls[0].arguments[0], /no redis/);
    });
  });
});

const dockerAvailable = (() => {
  if (process.env.SKIP_REDIS) return false;
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
})();

describe('redis-store against a real redis', { skip: !dockerAvailable && 'docker not available' }, () => {
  const name = `ec-dm-cache-test-${process.pid}`;
  const port = 16379 + (process.pid % 1000);

  before(async () => {
    execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-p', `${port}:6379`, 'redis:7-alpine'], {
      stdio: 'ignore',
      timeout: 120_000,
    });
    for (let i = 0; i < 50; i += 1) {
      try {
        execFileSync('docker', ['exec', name, 'redis-cli', 'ping'], { stdio: 'ignore', timeout: 5000 });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  });

  after(() => {
    execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 30_000 });
  });

  it('redisConfig creates a node-redis client', async () => {
    const store = new RedisStore({ host: '127.0.0.1', port, db: 1, ttl: 30 });
    await store.set('cfg', { a: [1, 2] });
    assert.deepEqual(await store.get('cfg'), { a: [1, 2] });
    await store.del('cfg');
    assert.equal(await store.get('cfg'), undefined);
    await store.quit();
  });

  it('Cache with redisConfig.active uses one connection for all stores', async () => {
    const cache = new Cache(false, 10, 30, { active: true, host: '127.0.0.1', port });
    await cache.putEntry('e', 'model', 'a', { a: 1 });
    await cache.putEntries('l', 'model', { l: 1 });
    const reader = new Cache(false, 10, 30, { active: true, host: '127.0.0.1', port });
    assert.deepEqual(await reader.getEntry('e'), { a: 1 });
    assert.deepEqual(await reader.getEntries('l'), { l: 1 });
    const clients = execFileSync('docker', ['exec', name, 'redis-cli', 'client', 'list']).toString().trim().split('\n');
    assert.equal(clients.length, 3, 'two caches plus redis-cli');
    cache.destroy();
    reader.destroy();
  });
});
