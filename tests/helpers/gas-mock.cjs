// Nachbildung der Google-Apps-Script-Umgebung (DriveApp, PropertiesService, …),
// damit rechnungen/drive/skript.txt ohne Google-Konto getestet werden kann.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function createGas() {
  let nextId = 1;
  const items = new Map(); // id → Ordner/Datei
  const props = new Map();

  class Blob {
    constructor(bytes, type, name) { this.bytes = Buffer.from(bytes); this.type = type; this.name = name; }
    getDataAsString() { return this.bytes.toString('utf8'); }
    getBytes() { return [...this.bytes].map((b) => (b > 127 ? b - 256 : b)); }
    getContentType() { return this.type; }
  }
  class File {
    constructor(name, bytes, type, parent) { this.id = `file${nextId++}`; this.name = name; this.bytes = Buffer.from(bytes); this.type = type; this.parent = parent; this.trashed = false; this.description = ''; items.set(this.id, this); }
    getId() { return this.id; }
    getName() { return this.name; }
    getBlob() { return new Blob(this.bytes, this.type, this.name); }
    setContent(s) { this.bytes = Buffer.from(String(s), 'utf8'); return this; }
    setDescription(d) { this.description = d; return this; }
    setTrashed(t) { this.trashed = !!t; return this; }
    isTrashed() { return this.trashed; }
  }
  class Folder {
    constructor(name, parent) { this.id = `folder${nextId++}`; this.name = name; this.parent = parent; this.trashed = false; items.set(this.id, this); }
    getId() { return this.id; }
    getName() { return this.name; }
    getUrl() { return `https://drive.google.com/drive/folders/${this.id}`; }
    isTrashed() { return this.trashed; }
    getFoldersByName(n) {
      const list = [...items.values()].filter((x) => x instanceof Folder && x.parent === this && x.name === n && !x.trashed);
      let i = 0;
      return { hasNext: () => i < list.length, next: () => list[i++] };
    }
    createFolder(n) { return new Folder(n, this); }
    createFile(a, content, mime) {
      if (a instanceof Blob) return new File(a.name, a.bytes, a.type, this);
      return new File(a, Buffer.from(String(content), 'utf8'), mime || 'text/plain', this);
    }
  }
  const root = new Folder('Meine Ablage', null);
  const get = (id, Cls) => {
    const x = items.get(id);
    if (!(x instanceof Cls)) throw new Error(`Kein Element mit der ID ${id}`);
    return x;
  };
  const sandbox = {
    JSON, String, Number, Math, Date,
    DriveApp: {
      createFolder: (n) => root.createFolder(n),
      getFolderById: (id) => get(id, Folder),
      getFileById: (id) => get(id, File),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
        deleteProperty: (k) => { props.delete(k); },
        getKeys: () => [...props.keys()],
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      newBlob: (bytes, type, name) => new Blob(Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))), type, name),
      base64Decode: (s) => [...Buffer.from(s, 'base64')].map((b) => (b > 127 ? b - 256 : b)),
      base64Encode: (bytes) => Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))).toString('base64'),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }),
    },
    MimeType: { PLAIN_TEXT: 'text/plain' },
  };
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', '..', 'rechnungen', 'drive', 'skript.txt'), 'utf8');
  vm.runInContext(code, sandbox);
  return {
    // Simuliert einen POST an die Web-App
    post(bodyText) { return sandbox.doPost({ postData: { contents: bodyText } }).content; },
    get() { return sandbox.doGet().content; },
    call(obj) { return JSON.parse(this.post(JSON.stringify(obj))); },
    items, props, root,
    files: () => [...items.values()].filter((x) => x instanceof File),
    pathOf(x) { const p = []; for (let c = x.parent; c && c !== root; c = c.parent) p.unshift(c.name); return p.join('/'); },
  };
}

module.exports = { createGas };
