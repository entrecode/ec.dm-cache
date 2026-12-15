import Cache from './lib/cache.js';
import SDKWrapper from './lib/ec.sdk.js';
import EventSourceAMQP from './lib/eventsource-amqp.js';

// symbol descriptions are read by consumer tests and diagnostics, keep them stable
const dataManagerSymbol = Symbol('dataManager');
const cacheSymbol = Symbol('cache');
const eventSourceSymbol = Symbol('eventSource');
const namespaceSymbol = Symbol('namespace');

const logWatchError = (error) => {
  Object.assign(error, { message: `Could not watch Entry: ${error.message}` });
  console.error(error);
};

export default class DMCache {
  #watchEntryLimit;
  // concurrent misses of the same key share one data manager request
  #loadingLists = new Map();
  #loadingEntries = new Map();

  constructor({
    sdkInstance,
    rabbitMQChannel,
    appendSource,
    cacheSize,
    timeToLive,
    maxSize,
    redisConfig,
    redisClient,
    namespace,
    watchEntryLimit,
  }) {
    if (!sdkInstance) {
      throw new Error('missing sdkInstance');
    }
    this[dataManagerSymbol] = new SDKWrapper(sdkInstance);
    this.#watchEntryLimit = watchEntryLimit;
    this.addRabbitMQChannel(rabbitMQChannel);
    if (appendSource) {
      this.appendSource = appendSource;
    }
    if (namespace) {
      this[namespaceSymbol] = namespace;
    }

    const { namespace: redisNamespace, ...redis } = { active: false, ...redisConfig };
    if (redisConfig && 'namespace' in redisConfig) {
      this[namespaceSymbol] = redisNamespace;
    }

    this[cacheSymbol] = new Cache(this.eventEmitter, cacheSize, timeToLive, redis, redisClient, { maxSize });
  }

  get sdk() {
    return this[dataManagerSymbol].sdk;
  }

  get eventEmitter() {
    return this[eventSourceSymbol]?.eventEmitter ?? false;
  }

  addRabbitMQChannel(rabbitMQChannel) {
    if (rabbitMQChannel) {
      this[eventSourceSymbol] = new EventSourceAMQP({
        rabbitMQChannel,
        dataManagerShortID: this[dataManagerSymbol].id,
        watchEntryLimit: this.#watchEntryLimit,
      });
    }
  }

  async assetHelper() {
    throw new Error('not implemented');
  }

  #key(...parts) {
    const namespace = this[namespaceSymbol];
    return (namespace ? [namespace, ...parts] : parts).join('|');
  }

  async #once(loading, key, load) {
    if (!loading.has(key)) {
      loading.set(
        key,
        load().finally(() => loading.delete(key)),
      );
    }
    return loading.get(key);
  }

  #withSource(result, dmCacheHitFrom) {
    if (this.appendSource) {
      Object.assign(result, { dmCacheHitFrom });
    }
    return result;
  }

  async getEntries(modelTitle, options) {
    if (typeof modelTitle !== 'string' || !modelTitle) {
      throw new Error(`modelTitle '${modelTitle}' given to dmCache.getEntries is invalid!`);
    }
    const cache = this[cacheSymbol];
    const key = this.#key(modelTitle, JSON.stringify(options));

    let result = await cache.getEntries(key);
    if (result) {
      cache.ensureKeyIsInModelCacheMap(key, modelTitle);
      this.#withSource(result, 'cache');
    } else {
      const stored = await this.#once(this.#loadingLists, key, async () =>
        cache.storeEntries(key, modelTitle, await this[dataManagerSymbol].getEntries(modelTitle, options)),
      );
      result = this.#withSource(Cache.hit(stored), 'source');
    }

    this[eventSourceSymbol]?.watchModel(modelTitle)?.catch?.(logWatchError);
    return result;
  }

  /**
   * load an entry from datamanager
   * @param  {String} modelTitle        Title of the model to get the entry from
   * @param  {String} entryID           ID of the entry to get or an entry with id property
   * @param  {Array<string>} fields     Array of requested fields
   * @param  {Number} levels            Number of levels to request
   * @param  {Function} [transformFunction] A function to be applied to the entry
   * @return {Promise.<Entry>}         Entry Value
   */
  async getEntry(modelTitle, entryID, fields = null, levels = 1, transformFunction) {
    if (typeof modelTitle !== 'string' || !modelTitle) {
      throw new Error(`modelTitle '${modelTitle}' given to dmCache.getEntry is invalid!`);
    }
    const id = typeof entryID === 'object' && entryID !== null && 'id' in entryID ? entryID.id : entryID;
    if (typeof id !== 'string' || !id) {
      throw new Error(`entryID '${id}' given to dmCache.getEntry is invalid!`);
    }
    if (transformFunction && typeof transformFunction !== 'function') {
      throw new Error('transformFunction given to dmCache.getEntry is invalid!');
    }
    const cache = this[cacheSymbol];
    const dataManager = this[dataManagerSymbol];
    const fieldsString = Array.isArray(fields) ? JSON.stringify(fields) : false;
    const levelsString = levels > 1 ? levels : false;
    const key = this.#key(...[modelTitle, id, fieldsString, levelsString].filter(Boolean));

    const findLinked = (entry) => (levels >= 1 ? dataManager.findLinkedEntries(entry, levels) : []);

    const cached = await cache.getEntry(key);
    const dmCacheHitFrom = cached ? 'cache' : 'source';
    let result;
    let linkedEntries;
    if (cached) {
      result = cached;
      linkedEntries = findLinked(cached);
      cache.ensureKeyIsInEntryCacheMap(key, modelTitle, id, linkedEntries);
    } else {
      const loaded = await this.#once(this.#loadingEntries, key, async () => {
        const entry = await dataManager.getEntry(modelTitle, id, { fields, levels });
        const linked = findLinked(entry);
        return { stored: await cache.storeEntry(key, modelTitle, id, entry, linked), linked };
      });
      result = Cache.hit(loaded.stored);
      linkedEntries = loaded.linked;
    }

    const eventSource = this[eventSourceSymbol];
    if (eventSource) {
      Promise.all([
        eventSource.watchEntry(modelTitle, id),
        ...linkedEntries.map((toWatch) => eventSource.watchEntry(...toWatch)),
      ]).catch(logWatchError);
    }

    this.#withSource(result, dmCacheHitFrom);
    return transformFunction ? transformFunction(result) : result;
  }

  async getDMConfig() {
    const dataManager = this[dataManagerSymbol];
    if (!('getDMConfig' in dataManager)) {
      throw new Error('getDMConfig only available with ec.sdk');
    }
    const cache = this[cacheSymbol];
    const key = this.#key('config');

    const cached = await cache.getDMConfig(key);
    if (cached) {
      return this.#withSource(cached, 'cache');
    }
    const config = await dataManager.getDMConfig();
    await cache.putDMConfig(key, config);
    return this.#withSource(config, 'source');
  }

  getStats() {
    return this[cacheSymbol].getStats();
  }

  watchEntry(modelTitle) {
    return this[eventSourceSymbol] ? this[eventSourceSymbol].watchEntry(modelTitle) : false;
  }

  watchModel(modelTitle) {
    return this[eventSourceSymbol] ? this[eventSourceSymbol].watchModel(modelTitle) : false;
  }

  clear(modelTitle) {
    this[cacheSymbol].clear(modelTitle);
  }

  destroy() {
    this[cacheSymbol].destroy();
  }
}
