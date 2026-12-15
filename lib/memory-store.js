import { LRUCache } from 'lru-cache';
import { storedSize } from './lean-clone.js';

export default class MemoryStore {
  #lru;

  constructor({ max, ttl, maxSize, onRemove }) {
    this.#lru = new LRUCache({
      max,
      ...(ttl ? { ttl: Math.round(ttl * 1000) } : {}),
      ...(maxSize ? { maxSize, sizeCalculation: storedSize } : {}),
      ...(onRemove ? { dispose: (_value, key, reason) => reason !== 'set' && onRemove(key) } : {}),
    });
  }

  // shape of the cache-manager 4 memory store, read by consumer diagnostics
  get store() {
    const lru = this.#lru;
    return {
      keyCount: () => lru.size,
      dump: async () => [...lru.entries()].map(([key, value]) => [key, { value }]),
    };
  }

  async get(key) {
    return this.#lru.get(key);
  }

  async set(key, value) {
    this.#lru.set(key, value);
  }

  async del(key) {
    this.#lru.delete(key);
  }

  async keys() {
    return [...this.#lru.keys()];
  }
}
