import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import cloneDeep from 'lodash/cloneDeep.js';
import { leanClone, isSDKResource, estimateSize, storedSize } from '../lib/lean-clone.js';
import { clubList, clubEntry, clubSchema, EntryResource } from './fixtures.js';
import { assertSameShape } from './helpers.js';

const dropped = ['resource', 'original', 'traversal'].map((name) => Symbol.for(name));

// what ec.dm-cache <= 0.13 returned for a hit: cache-manager 4 cloned on set and spread on get
const legacy = (value) => ({ ...cloneDeep(value) });
const lean = (value) => ({ ...leanClone(value) });

describe('lean-clone', () => {
  it('keeps primitives and null', () => {
    for (const value of [undefined, null, 0, 'x', true]) {
      assert.equal(leanClone(value), value);
    }
  });

  it('clones plain data like cloneDeep', () => {
    const value = { a: 1, nested: { list: [1, { b: new Date(0) }] }, [Symbol('s')]: { c: 2 } };
    const clone = leanClone(value);
    assert.deepEqual(clone, cloneDeep(value));
    assert.notEqual(clone.nested, value.nested);
    assert.ok(clone.nested.list[1].b instanceof Date);
    assert.equal(isSDKResource(value), false);
  });

  it('entry list hit has the same shape as before', () => {
    assertSameShape(lean(clubList(4)), legacy(clubList(4)), { skipTopLevel: dropped });
  });

  it('leveled entry hit has the same shape as before', () => {
    const before = clubEntry(3, { nestedRegion: true });
    const after = clubEntry(3, { nestedRegion: true });
    // dm-cache reads linked fields before it stores (findLinkedEntries)
    assert.ok(before.region instanceof EntryResource && after.region instanceof EntryResource);
    assertSameShape(lean(after), legacy(before), { skipTopLevel: dropped });
  });

  it('JSON output is identical', () => {
    assert.equal(JSON.stringify(lean(clubList(6))), JSON.stringify(legacy(clubList(6))));
    assert.equal(JSON.stringify(lean(clubEntry(2))), JSON.stringify(legacy(clubEntry(2))));
  });

  it('items keep prototype, methods and Dates', () => {
    const [item] = lean(clubList(2)).items;
    assert.ok(item instanceof EntryResource);
    assert.ok(item.opened instanceof Date);
    assert.ok(item._created instanceof Date);
    assert.equal(item.getTitle(), 'Club 0');
    assert.equal(item.getModelTitle(), 'club');
    assert.match(item.getLink('self').href, /club\?_id=club000000$/);
    assert.equal(item.toOriginal().title, 'Club 0');
    assert.equal(typeof item.save, 'function');
  });

  it('nested entries keep methods', () => {
    const { region } = lean(clubEntry(1, { nestedRegion: true }));
    assert.ok(region instanceof EntryResource);
    assert.equal(region.name, 'Region 1');
    assert.equal(region.getModelTitle(), 'region');
  });

  it('shares schemas instead of copying them', () => {
    const list = clubList(3);
    const clone = leanClone(list);
    assert.equal(clone[Symbol.for('itemSchema')], clubSchema);
    const schemaOf = (item) =>
      item[Object.getOwnPropertySymbols(item).find((symbol) => symbol.description === '_schema')];
    for (const item of clone.items) {
      assert.equal(schemaOf(item), clubSchema);
    }
  });

  it('drops the top-level HAL copies only', () => {
    const clone = leanClone(clubList(2));
    for (const symbol of dropped) {
      assert.equal(symbol in clone, false);
      assert.ok(symbol in clone.items[0]);
    }
  });

  it('copies are independent from the source and from each other', () => {
    const list = clubList(2);
    const first = leanClone(list);
    first.items[0].info.text = 'changed';
    assert.notEqual(leanClone(list).items[0].info.text, 'changed');
  });

  it('stores far less than cloneDeep', () => {
    const list = clubList(200, { payloadBytes: 800 });
    const legacySize = estimateSize(cloneDeep(list)) + estimateSize(list[Symbol.for('original')]);
    assert.ok(estimateSize(leanClone(list)) < legacySize);
  });

  it('estimateSize handles circular and empty values', () => {
    const circular = {};
    circular.self = circular;
    assert.equal(estimateSize(circular), 1);
    assert.equal(estimateSize(undefined), 1);
    assert.equal(estimateSize({ a: 'xx' }), 10);
  });

  it('storedSize is measured while copying and grows with the content', () => {
    const small = leanClone(clubList(10));
    const large = leanClone(clubList(100));
    assert.ok(storedSize(small) > estimateSize(small) / 2);
    assert.ok(storedSize(large) > storedSize(small) * 8);
    assert.equal(storedSize({ a: 'xx' }), 10);
    assert.equal(storedSize('plain'), 7);
  });
});
