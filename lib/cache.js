import MemoryStore from './memory-store.js';
import RedisStore from './redis-store.js';
import { leanClone } from './lean-clone.js';

// symbol descriptions are read by consumer diagnostics (e.g. hec.dsb-layer), keep them stable
const entryCacheMemorySymbol = Symbol('entryCacheMemory');
const modelCacheMemorySymbol = Symbol('modelCacheMemory');
const configCacheMemorySymbol = Symbol('configCacheMemory');
const entryCacheMapSymbol = Symbol('entryCacheMap');
const modelCacheMapSymbol = Symbol('modelCacheMap');

const buildKey = (...args) => args.join('|');

const spread = (value) => (value ? { ...value } : undefined);

const logError = (prefix) => (error) => {
  Object.assign(error, { message: `[ec.dm-cache]: ${prefix}: ${error.message}` });
  console.error(error);
};

class KeyIndex {
  #reverse = new Map();

  constructor(map) {
    this.map = map;
  }

  add(indexKey, key) {
    let keys = this.map.get(indexKey);
    if (!keys) {
      keys = new Set();
      this.map.set(indexKey, keys);
    }
    keys.add(key);
    let indexKeys = this.#reverse.get(key);
    if (!indexKeys) {
      indexKeys = new Set();
      this.#reverse.set(key, indexKeys);
    }
    indexKeys.add(indexKey);
  }

  take(indexKey) {
    const keys = this.map.get(indexKey) ?? new Set();
    this.map.delete(indexKey);
    for (const key of keys) {
      this.#reverse.get(key)?.delete(indexKey);
      if (this.#reverse.get(key)?.size === 0) {
        this.#reverse.delete(key);
      }
    }
    return [...keys];
  }

  forget(key) {
    for (const indexKey of this.#reverse.get(key) ?? []) {
      const keys = this.map.get(indexKey);
      keys?.delete(key);
      if (keys?.size === 0) {
        this.map.delete(indexKey);
      }
    }
    this.#reverse.delete(key);
  }
}

class Tiers {
  constructor(memory, redis) {
    this.memory = memory;
    this.redis = redis;
  }

  async get(key) {
    const value = await this.memory.get(key);
    if (value !== undefined && value !== null) {
      return value;
    }
    return this.redis?.get(key);
  }

  async set(key, value) {
    await this.memory.set(key, value);
    await this.redis?.set(key, value).catch(logError('Writing to redis failed'));
  }

  async del(key) {
    await Promise.all([this.memory.del(key), this.redis?.del(key)]);
  }
}

export default class Cache {
  #eventEmitter;
  #cacheSize;
  #timeToLive;
  #entries;
  #models;
  #config;
  #entryIndex;
  #modelIndex;
  #redisClient;

  constructor(eventEmitter, cacheSize, timeToLive, redisConfig = {}, redisClient = false, { maxSize } = {}) {
    const hasTTL = Boolean(timeToLive) || timeToLive === 0;
    const useRedis = Boolean(redisConfig.active || redisClient);

    this.#cacheSize = cacheSize || 1000;
    this.#timeToLive = timeToLive;
    this[entryCacheMapSymbol] = new Map();
    this[modelCacheMapSymbol] = new Map();
    this.#entryIndex = new KeyIndex(this[entryCacheMapSymbol]);
    this.#modelIndex = new KeyIndex(this[modelCacheMapSymbol]);

    // with redis, entries evicted from memory may still be served from redis and must stay invalidatable
    const memoryOptions = (index) => ({
      max: this.#cacheSize,
      // memory TTL when redis is active; the proper TTL is handled by redis then
      ttl: hasTTL ? timeToLive : useRedis ? 120 : undefined,
      maxSize,
      onRemove: useRedis ? undefined : (key) => index.forget(key),
    });
    this[entryCacheMemorySymbol] = new MemoryStore(memoryOptions(this.#entryIndex));
    this[modelCacheMemorySymbol] = new MemoryStore(memoryOptions(this.#modelIndex));
    this[configCacheMemorySymbol] = new MemoryStore(memoryOptions(new KeyIndex(new Map())));

    let redisStores = [];
    if (useRedis) {
      const redisOptions = { ...redisConfig, ...(hasTTL ? { ttl: timeToLive } : {}) };
      if (redisConfig.active) {
        redisOptions.db ??= 0;
      } else {
        redisOptions.redisClient = redisClient;
      }
      const first = new RedisStore(redisOptions);
      this.#redisClient = first;
      const shared = { ...redisOptions, redisClient: first.client };
      redisStores = [first, new RedisStore(shared), new RedisStore(shared)];
    }

    this.#entries = new Tiers(this[entryCacheMemorySymbol], redisStores[0]);
    this.#models = new Tiers(this[modelCacheMemorySymbol], redisStores[1]);
    this.#config = new Tiers(this[configCacheMemorySymbol], redisStores[2]);

    this.onEntryUpdated = this.onEntryUpdated.bind(this);
    this.eventEmitter = eventEmitter;
  }

  set eventEmitter(newEventEmitter) {
    if (!newEventEmitter) {
      return;
    }
    this.#eventEmitter?.removeListener('entryUpdated', this.onEntryUpdated);
    this.#eventEmitter = newEventEmitter;
    // consumers attach their own listeners to this emitter
    this.#eventEmitter.setMaxListeners?.(this.#cacheSize);
    this.#eventEmitter.on('entryUpdated', this.onEntryUpdated);
  }

  get eventEmitter() {
    return this.#eventEmitter;
  }

  async #deleteFromEntryCache(modelTitle, entryID) {
    await Promise.all(this.#entryIndex.take(buildKey(modelTitle, entryID)).map((key) => this.#entries.del(key)));
  }

  async #deleteFromEntryCacheByTitle(modelTitle) {
    const prefix = `${modelTitle}|`;
    const matching = [...this[entryCacheMapSymbol].keys()].filter((key) => key.startsWith(prefix));
    await Promise.all(matching.map((key) => this.#deleteFromEntryCache(...key.split('|'))));
  }

  async #deleteFromModelCache(modelTitle) {
    await Promise.all(this.#modelIndex.take(modelTitle).map((key) => this.#models.del(key)));
  }

  onEntryUpdated({ type, modelTitle, entryID }) {
    this.#deleteFromModelCache(modelTitle).catch(logError('Delete from model cache failed'));
    if (type !== 'entryCreated') {
      this.#deleteFromEntryCache(modelTitle, entryID).catch(logError('Delete from entry cache failed'));
    }
  }

  async getEntries(key) {
    return spread(await this.#models.get(key));
  }

  async getEntry(key) {
    return spread(await this.#entries.get(key));
  }

  async getDMConfig(key) {
    return spread(await this.#config.get(key));
  }

  async getStats() {
    const [entryKeys, modelKeys, configKeys] = await Promise.all([
      this[entryCacheMemorySymbol].keys(),
      this[modelCacheMemorySymbol].keys(),
      this[configCacheMemorySymbol].keys(),
    ]);
    return {
      maxCacheSize: this.#cacheSize,
      timeToLive: this.#timeToLive,
      itemsInEntryCache: entryKeys.length,
      itemsInModelCache: modelKeys.length,
      itemsInConfigCache: configKeys.length,
    };
  }

  ensureKeyIsInModelCacheMap(key, modelTitle) {
    this.#modelIndex.add(modelTitle, key);
  }

  ensureKeyIsInEntryCacheMap(key, modelTitle, entryID, linkedEntries = []) {
    for (const [title, id] of [[modelTitle, entryID], ...linkedEntries]) {
      this.#entryIndex.add(buildKey(title, id), key);
    }
  }

  /** stores a lean deep copy and returns it; hand it out with Cache.hit() */
  async storeEntries(key, modelTitle, payload) {
    const stored = leanClone(payload);
    await this.#models.set(key, stored);
    this.ensureKeyIsInModelCacheMap(key, modelTitle);
    return stored;
  }

  async storeEntry(key, modelTitle, entryID, payload, linkedEntries = []) {
    const stored = leanClone(payload);
    await this.#entries.set(key, stored);
    this.ensureKeyIsInEntryCacheMap(key, modelTitle, entryID, linkedEntries);
    return stored;
  }

  /** what a cache hit returns for a stored value */
  static hit(stored) {
    return spread(stored);
  }

  async putEntries(key, modelTitle, payload) {
    return spread(await this.storeEntries(key, modelTitle, payload));
  }

  async putEntry(key, modelTitle, entryID, payload, linkedEntries = []) {
    return spread(await this.storeEntry(key, modelTitle, entryID, payload, linkedEntries));
  }

  // there are no change events for the config, so it is only cached when a TTL bounds its age
  async putDMConfig(key, payload) {
    if (this.#timeToLive) {
      await this.#config.set(key, leanClone(payload));
    }
    return payload;
  }

  async clear(modelTitle) {
    return Promise.all([this.#deleteFromModelCache(modelTitle), this.#deleteFromEntryCacheByTitle(modelTitle)]);
  }

  destroy() {
    this.#redisClient?.quit();
    this.#redisClient = undefined;
  }
}
