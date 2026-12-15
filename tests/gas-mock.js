// Nachbau der Google-Apps-Script-Umgebung (Drive, Sperre, Antworten) für Tests.
// Damit läuft das echte Speicher-Skript aus js/sync.js in Node.

export function makeGoogle({ today = () => '2026-12-14' } = {}) {
  let n = 0;
  const makeFile = (name, content) => {
    const f = {
      name, content, trashed: false,
      getName: () => f.name,
      getBlob: () => ({ getDataAsString: () => f.content }),
      setContent: (c) => { f.content = c; },
      setTrashed: (t) => { f.trashed = t; },
    };
    return f;
  };
  const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
  const makeFolder = (name) => {
    const folder = {
      name, folders: [], files: [],
      getFoldersByName: (x) => iter(folder.folders.filter((f) => f.name === x)),
      createFolder: (x) => { const f = makeFolder(x); folder.folders.push(f); return f; },
      getFilesByName: (x) => iter(folder.files.filter((f) => f.name === x && !f.trashed)),
      getFiles: () => iter(folder.files.filter((f) => !f.trashed)),
      createFile: (x, c) => { const f = makeFile(x, c); folder.files.push(f); return f; },
    };
    return folder;
  };
  const root = makeFolder('Meine Ablage');
  const env = {
    DriveApp: { getRootFolder: () => root },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => `rev-${++n}`, formatDate: () => today() },
    Session: { getScriptTimeZone: () => 'Europe/Berlin' },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
  };
  return { root, env };
}

export function loadScript(source, env) {
  const names = Object.keys(env);
  // eslint-disable-next-line no-new-func
  return new Function(...names, `${source}\nreturn { doPost, doGet };`)(...names.map((k) => env[k]));
}

// Transport wie in der App, aber direkt an das Skript statt über das Internet
export function scriptTransport(script, key) {
  return async (body) => JSON.parse(script.doPost({ postData: { contents: JSON.stringify({ ...body, key }) } }).text);
}
