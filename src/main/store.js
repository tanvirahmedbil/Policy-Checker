'use strict';
// Small JSON file store kept in the app's user-data folder.
const fs = require('fs');
const path = require('path');

class JsonStore {
  constructor(dir, name, defaults) {
    this.file = path.join(dir, `${name}.json`);
    this.defaults = defaults;
    fs.mkdirSync(dir, { recursive: true });
    this.data = this._load();
  }
  _load() {
    try {
      return { ...structuredClone(this.defaults), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      return structuredClone(this.defaults);
    }
  }
  get(key) { return this.data[key]; }
  set(key, value) { this.data[key] = value; this.save(); }
  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file); // atomic replace so a crash can't corrupt the file
  }
}

module.exports = { JsonStore };
