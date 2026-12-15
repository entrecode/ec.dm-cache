import validator from 'json-schema-remote';
import EntryListModule from 'ec.sdk/lib/resources/publicAPI/EntryList.js';
import EntryResourceModule from 'ec.sdk/lib/resources/publicAPI/EntryResource.js';

export const EntryList = EntryListModule.default;
export const EntryResource = EntryResourceModule.default;

export const SHORT_ID = 'abcdef01';
const DM = 'https://datamanager.example.test';

const schemaURL = (model) => `${DM}/api/schema/${SHORT_ID}/${model}`;

const systemFields = {
  id: { title: 'id' },
  _id: { title: 'id' },
  created: { title: 'datetime' },
  _created: { title: 'datetime' },
  modified: { title: 'datetime' },
  _modified: { title: 'datetime' },
  private: { title: 'boolean' },
  _entryTitle: { title: 'text' },
  _modelTitle: { title: 'text' },
  _modelTitleField: { title: 'text' },
};

const schemaFor = (model, properties) => ({
  id: schemaURL(model),
  allOf: [
    { $ref: 'https://entrecode.de/schema/hal' },
    { type: 'object', properties: { ...systemFields, ...properties } },
  ],
});

export const regionSchema = schemaFor('region', { name: { title: 'text' } });
export const clubSchema = schemaFor('club', {
  title: { title: 'text' },
  opened: { title: 'datetime' },
  info: { title: 'json' },
  active: { title: 'boolean' },
  region: { title: 'entry<region>' },
});

validator.preload(schemaURL('region'), regionSchema);
validator.preload(schemaURL('club'), clubSchema);

const links = (model, id) => ({
  self: { href: `${DM}/api/${SHORT_ID}/${model}?_id=${id}`, profile: schemaURL(model) },
  collection: { href: `${DM}/api/${SHORT_ID}/${model}`, profile: schemaURL(model) },
});

const date = (i) => new Date(Date.UTC(2026, 0, 1 + (i % 28), 8, i % 60)).toISOString();

export function regionJSON(i) {
  const id = `region${i}`;
  return {
    _id: id,
    id,
    _created: date(i),
    created: date(i),
    _modified: date(i + 1),
    modified: date(i + 1),
    private: false,
    name: `Region ${i}`,
    _links: links('region', id),
    _modelTitle: 'region',
    _modelTitleField: 'name',
    _entryTitle: `Region ${i}`,
  };
}

export function clubJSON(i, { nestedRegion = false, payloadBytes = 200 } = {}) {
  const id = `club${String(i).padStart(6, '0')}`;
  const regionID = `region${i % 7}`;
  return {
    _id: id,
    id,
    _created: date(i),
    created: date(i),
    _modified: date(i + 3),
    modified: date(i + 3),
    private: false,
    title: `Club ${i}`,
    opened: date(i + 5),
    info: { text: 'x'.repeat(payloadBytes), tags: ['a', 'b', `t${i}`], hours: { mo: '06-22', su: null } },
    active: i % 2 === 0,
    region: nestedRegion ? regionJSON(i % 7) : regionID,
    _links: {
      ...links('club', id),
      [`${SHORT_ID}:club/region`]: {
        href: `${DM}/api/${SHORT_ID}/region?id=${regionID}`,
        profile: schemaURL('region'),
        name: 'region',
        title: regionID,
      },
    },
    _modelTitle: 'club',
    _modelTitleField: 'title',
    _entryTitle: `Club ${i}`,
  };
}

export function clubListJSON(count, options) {
  const items = Array.from({ length: count }, (_, i) => clubJSON(i, options));
  return {
    count,
    total: count * 3,
    _links: {
      self: { href: `${DM}/api/${SHORT_ID}/club?page=1&size=${count}` },
      next: { href: `${DM}/api/${SHORT_ID}/club?page=2&size=${count}` },
      collection: { href: `${DM}/api/${SHORT_ID}/club`, profile: schemaURL('club') },
    },
    _embedded: { [`${SHORT_ID}:club`]: items },
  };
}

export const clubList = (count = 5, options = {}) =>
  new EntryList(clubListJSON(count, options), 'live', undefined, `${SHORT_ID}:club`, clubSchema);

export const clubEntry = (i = 1, options = {}) => new EntryResource(clubJSON(i, options), 'live', clubSchema);
