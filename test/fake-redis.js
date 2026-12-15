// in-memory stand-ins for a callback style (node-redis 2/3) and a promise style (node-redis 4+) client
export function callbackClient({ failSet = false } = {}) {
  const data = new Map();
  const reply = (cb, error, result) => process.nextTick(() => cb(error, result));
  return {
    data,
    ttls: new Map(),
    quits: 0,
    get(key, cb) {
      reply(cb, null, data.has(key) ? data.get(key) : null);
    },
    set(key, value, cb) {
      if (failSet) {
        return reply(cb, new Error('READONLY'));
      }
      data.set(key, value);
      return reply(cb, null, 'OK');
    },
    setex(key, ttl, value, cb) {
      this.ttls.set(key, ttl);
      this.set(key, value, cb);
    },
    del(key, cb) {
      reply(cb, null, data.delete(key) ? 1 : 0);
    },
    quit() {
      this.quits += 1;
      return true;
    },
  };
}

export function promiseClient() {
  const data = new Map();
  return {
    data,
    options: new Map(),
    isOpen: true,
    closes: 0,
    connect: async () => {},
    async get(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async set(key, value, options) {
      this.options.set(key, options);
      data.set(key, value);
      return 'OK';
    },
    async del(key) {
      return data.delete(key) ? 1 : 0;
    },
    async close() {
      this.closes += 1;
    },
  };
}
