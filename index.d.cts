declare class DMCache {
  constructor(options: DMCache.Options);

  /** internal state (data manager, cache, event source) lives under symbol keys */
  [key: symbol]: any;

  readonly sdk: any;
  readonly eventEmitter: DMCache.EventEmitter | false;
  appendSource?: boolean;

  addRabbitMQChannel(rabbitMQChannel: any): void;
  getEntries<T = any>(modelTitle: string, options?: Record<string, any>): Promise<T>;
  getEntry<T = any>(
    modelTitle: string,
    entryID: string | { id: string },
    fields?: string[] | null,
    levels?: number,
    transformFunction?: (entry: any) => T | Promise<T>,
  ): Promise<T>;
  getDMConfig<T = any>(): Promise<T>;
  getStats(): Promise<DMCache.Stats>;
  watchEntry(modelTitle: string): Promise<void> | false;
  watchModel(modelTitle: string): Promise<void> | false;
  clear(modelTitle: string): void;
  destroy(): void;
  assetHelper(): Promise<never>;
}

declare namespace DMCache {
  /** the node:events EventEmitter of the AMQP event source */
  interface EventEmitter {
    on(event: string | symbol, listener: (...args: any[]) => void): this;
    once(event: string | symbol, listener: (...args: any[]) => void): this;
    off(event: string | symbol, listener: (...args: any[]) => void): this;
    removeListener(event: string | symbol, listener: (...args: any[]) => void): this;
    emit(event: string | symbol, ...args: any[]): boolean;
    setMaxListeners(n: number): this;
  }

  interface RedisConfig {
    active?: boolean;
    host?: string;
    port?: number | string;
    db?: number | string;
    password?: string;
    username?: string;
    url?: string;
    tls?: boolean | object;
    namespace?: string;
  }

  interface Options {
    sdkInstance: any;
    rabbitMQChannel?: any;
    appendSource?: boolean;
    cacheSize?: number;
    timeToLive?: number;
    maxSize?: number;
    watchEntryLimit?: number;
    redisConfig?: RedisConfig;
    redisClient?: any;
    namespace?: string;
  }

  interface Stats {
    maxCacheSize: number;
    timeToLive: number | undefined;
    itemsInEntryCache: number;
    itemsInModelCache: number;
    itemsInConfigCache: number;
  }
}

export = DMCache;
