import assert from 'node:assert/strict';

const isSchemaKey = (key) =>
  key === Symbol.for('itemSchema') || (typeof key === 'symbol' && key.description === '_schema');

/**
 * Asserts that actual has the same structure as expected: prototypes, own enumerable string and symbol keys,
 * Dates and primitive values. Symbols in skipTopLevel may be missing on the top level of actual.
 */
export function assertSameShape(actual, expected, { skipTopLevel = [], path = '$', seen = new Map() } = {}) {
  if (expected === null || typeof expected !== 'object') {
    if (typeof expected === 'function') {
      assert.equal(actual, expected, `${path}: same function`);
      return;
    }
    assert.equal(actual, expected, `${path}: same value`);
    return;
  }
  assert.ok(actual !== null && typeof actual === 'object', `${path}: is an object`);
  if (seen.has(expected)) {
    assert.equal(seen.get(expected), actual, `${path}: same shared reference`);
    return;
  }
  seen.set(expected, actual);
  assert.equal(Object.getPrototypeOf(actual), Object.getPrototypeOf(expected), `${path}: same prototype`);
  if (expected instanceof Date) {
    assert.equal(actual.getTime(), expected.getTime(), `${path}: same date`);
    return;
  }
  assert.deepEqual(Object.keys(actual), Object.keys(expected), `${path}: same keys`);
  const enumerableSymbols = (object) =>
    Object.getOwnPropertySymbols(object).filter((symbol) => Object.getOwnPropertyDescriptor(object, symbol).enumerable);
  const expectedSymbols = enumerableSymbols(expected).filter((symbol) => !skipTopLevel.includes(symbol));
  assert.deepEqual(enumerableSymbols(actual), expectedSymbols, `${path}: same symbols`);
  for (const key of Object.keys(expected)) {
    assertSameShape(actual[key], expected[key], { path: `${path}.${key}`, seen });
  }
  for (const symbol of expectedSymbols) {
    if (isSchemaKey(symbol)) {
      assert.deepEqual(actual[symbol], expected[symbol], `${path}[${String(symbol)}]: equal schema`);
    } else {
      assertSameShape(actual[symbol], expected[symbol], { path: `${path}[${String(symbol)}]`, seen });
    }
  }
}

export const tick = () => new Promise((resolve) => setImmediate(resolve));

export function captureConsole(t, method = 'error') {
  return t.mock.method(console, method, () => {});
}
