// classic commonjs/node10 consumer with esModuleInterop, like hec.dsb-layer
import DMCache from 'ec.dm-cache';

let shared: DMCache | null = null;
const cacheMap = new Map<string, DMCache>();
function get(shortID: string): DMCache {
  shared ??= new DMCache({ sdkInstance: {}, cacheSize: 10 });
  return cacheMap.get(shortID) ?? shared;
}
const proxy = new Proxy({} as DMCache, { get: (_t, p) => (get('x') as any)[p] });
void proxy.getEntries('mcp').catch(() => ({ items: [] }));
