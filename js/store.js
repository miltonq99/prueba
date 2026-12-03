/* HarmoniKey — persistencia de la biblioteca en IndexedDB (resultados de análisis + handles de archivos). */
(function (root) {
  'use strict';
  const DB = 'harmonikey', VER = 1, STORE = 'tracks';
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (!root.indexedDB) return resolve(null);
      const req = indexedDB.open(DB, VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { console.warn('IndexedDB no disponible', req.error); resolve(null); };
    });
    return dbp;
  }

  async function tx(mode, fn) {
    const db = await open();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const st = t.objectStore(STORE);
      let out;
      Promise.resolve(fn(st)).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  function serialize(t) {
    const rec = {
      id: t.id, name: t.name, path: t.path, size: t.size, lastModified: t.lastModified,
      tags: t.tags, analysis: t.analysis, status: t.analysis ? 'ok' : 'pending', error: t.error || null,
      tagsWritten: t.tagsWritten || null, addedAt: t.addedAt, userCues: t.userCues || null
    };
    if (t.handle) rec.handle = t.handle;
    return rec;
  }

  const api = {
    async getAll() {
      return (await tx('readonly', (st) => new Promise((res) => {
        const r = st.getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => res([]);
      }))) || [];
    },
    async putMany(tracks) {
      if (!tracks.length) return;
      await tx('readwrite', (st) => {
        for (const t of tracks) {
          try { st.put(serialize(t)); } catch (e) {
            // algunos handles no son clonables en ciertos navegadores
            const r = serialize(t); delete r.handle; st.put(r);
          }
        }
      });
    },
    async remove(ids) { await tx('readwrite', (st) => { for (const id of ids) st.delete(id); }); },
    async clear() { await tx('readwrite', (st) => { st.clear(); }); }
  };
  root.HKStore = api;
})(typeof self !== 'undefined' ? self : this);
