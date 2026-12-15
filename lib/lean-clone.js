import cloneDeepWith from 'lodash/cloneDeepWith.js';

const resourceSymbol = Symbol.for('resource');
const originalSymbol = Symbol.for('original');
const traversalSymbol = Symbol.for('traversal');
const itemSchemaSymbol = Symbol.for('itemSchema');

// the top level is handed out as a spread plain object without methods, so these are unreachable there
const topLevelOnly = new Set([resourceSymbol, originalSymbol, traversalSymbol]);

const INTERN_MIN_LENGTH = 8;

const sizes = new WeakMap();

const isSchemaKey = (key) => key === itemSchemaSymbol || (typeof key === 'symbol' && key.description === '_schema');

export const isSDKResource = (value) =>
  value !== null && typeof value === 'object' && resourceSymbol in value && originalSymbol in value;

/**
 * Deep clone like lodash cloneDeep (prototypes, getters evaluated into data properties, symbol props, Dates),
 * but schemas are shared by reference and the top-level HAL copies of an ec.sdk resource are dropped.
 */
export function leanClone(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const isResource = isSDKResource(value);
  // ec.sdk keeps every value twice (original JSON and HAL resource); strings are primitives, so store each once
  const strings = new Map();
  let size = 0;
  const clone = cloneDeepWith(value, (child, key, parent) => {
    size += typeof key === 'string' ? key.length + 8 : 8;
    if (typeof child === 'string') {
      if (child.length < INTERN_MIN_LENGTH) {
        size += child.length;
        return child;
      }
      const known = strings.get(child);
      if (known !== undefined) {
        return known;
      }
      size += child.length;
      strings.set(child, child);
      return child;
    }
    if (isSchemaKey(key)) {
      return child;
    }
    if (isResource && parent === value && topLevelOnly.has(key)) {
      return null;
    }
    return undefined;
  });
  if (isResource) {
    for (const key of topLevelOnly) {
      delete clone[key];
    }
  }
  sizes.set(clone, size);
  return clone;
}

/** approximate retained bytes of a lean clone, measured while copying; JSON length for anything else */
export const storedSize = (value) => sizes.get(value) ?? estimateSize(value);

export function estimateSize(value) {
  try {
    return Math.max(1, JSON.stringify(value)?.length ?? 1);
  } catch {
    return 1;
  }
}
