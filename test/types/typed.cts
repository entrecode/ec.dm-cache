import DMCache = require('ec.dm-cache');

const cache: DMCache = new DMCache({ sdkInstance: {}, timeToLive: 60 });
const stats: Promise<DMCache.Stats> = cache.getStats();
const options: DMCache.Options = { sdkInstance: {}, redisConfig: { active: false } };
void [stats, options];
