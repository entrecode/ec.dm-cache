const isCacheable = (value) => value !== undefined && value !== null;

// node-redis 4+ clients are promise based and have connect(), older ones (2.x/3.x) take callbacks
const isPromiseClient = (client) => typeof client.connect === 'function' && 'isOpen' in client;

const callback = (client, method, ...args) =>
  new Promise((resolve, reject) => {
    client[method](...args, (error, result) => (error ? reject(error) : resolve(result)));
  });

// redis is only loaded when a DMCache is configured with redisConfig
export async function createClient(
  { host, port, db, password, username, url, tls },
  loadRedis = () => import('redis'),
) {
  const redis = await loadRedis();
  const client = redis.createClient({
    ...(url ? { url } : {}),
    socket: { ...(host ? { host } : {}), ...(port ? { port: Number(port) } : {}), ...(tls ? { tls } : {}) },
    ...(db ? { database: Number(db) } : {}),
    ...(password ? { password } : {}),
    ...(username ? { username } : {}),
  });
  client.on('error', (error) => console.error(`[ec.dm-cache]: redis: ${error.message}`));
  client.connect().catch(() => {});
  return client;
}

export default class RedisStore {
  #client;
  #ttl;

  constructor({ redisClient, ttl, ...config }, connect = createClient) {
    this.#client = Promise.resolve(redisClient || connect(config));
    this.#client.catch((error) => console.error(`[ec.dm-cache]: redis: ${error.message}`));
    this.#ttl = ttl ? Math.ceil(ttl) : undefined;
  }

  /** promise of the client, so other stores can share the connection */
  get client() {
    return this.#client;
  }

  async get(key) {
    const client = await this.#client;
    const raw = isPromiseClient(client) ? await client.get(key) : await callback(client, 'get', key);
    return raw === null || raw === undefined ? undefined : JSON.parse(raw);
  }

  async set(key, value) {
    if (!isCacheable(value)) {
      return;
    }
    const client = await this.#client;
    const raw = JSON.stringify(value) ?? '"undefined"';
    const ttl = this.#ttl;
    if (isPromiseClient(client)) {
      await client.set(key, raw, ttl ? { EX: ttl } : undefined);
    } else if (ttl) {
      await callback(client, 'setex', key, ttl, raw);
    } else {
      await callback(client, 'set', key, raw);
    }
  }

  async del(key) {
    const client = await this.#client;
    await (isPromiseClient(client) ? client.del(key) : callback(client, 'del', key));
  }

  async quit() {
    try {
      const client = await this.#client;
      const method = isPromiseClient(client) && typeof client.close === 'function' ? 'close' : 'quit';
      await client[method]();
    } catch {
      // already closed or never connected
    }
  }
}
