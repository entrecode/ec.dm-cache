import halfred from 'halfred';

const linkedFieldPattern = /[A-Fa-f0-9]{8}:[a-zA-Z0-9_\\-]{1,256}\/((?!_?creator)[a-zA-Z0-9_\\-]{1,256})/;

export default class SDKWrapper {
  constructor(sdkInstance) {
    this.sdkInstance = sdkInstance;
    this.id = sdkInstance.shortID;
  }

  get sdk() {
    return this.sdkInstance;
  }

  findLinkedEntries(entry, levels = 1) {
    if (Array.isArray(entry)) {
      return entry.map((e) => this.findLinkedEntries(e, levels));
    }
    if (entry === null || typeof entry !== 'object') {
      return [];
    }

    const halEntry = typeof entry.allLinks === 'function' ? entry : halfred.parse(entry);
    const fields = [];

    const out = Object.keys(halEntry.allLinks())
      .flatMap((link) => {
        if (levels >= 1) {
          const matches = linkedFieldPattern.exec(link);
          if (matches) {
            fields.push(matches[1]);
          }
        }
        return typeof halEntry.linkArray === 'function' ? halEntry.linkArray(link) : halEntry.getLinks(link);
      })
      .filter((linkObject) => 'name' in linkObject)
      .map((linkObject) => [linkObject.name, linkObject.href.split('=')[1]]);

    for (const field of fields) {
      const value = halEntry[field];
      const nested = this.findLinkedEntries(value, levels - 1);
      out.push(...(Array.isArray(value) ? nested.flat() : nested));
    }
    return out;
  }

  getEntries(modelTitle, options) {
    return this.sdk.entryList(modelTitle, options);
  }

  getEntry(modelTitle, entryID, { fields, levels } = {}) {
    const options = {};
    if (fields) {
      options._fields = fields;
    }
    if (levels) {
      options._levels = levels;
    }
    return this.sdk.entry(modelTitle, entryID, options);
  }

  async getDMConfig() {
    const sdk = await this.sdk.resolve();
    return sdk.config;
  }
}
