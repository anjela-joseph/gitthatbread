// IndexedDB: recordings (blob per turnId, saved BEFORE any upload) and a pending-turn queue
// so unfinished uploads/grades resume after a reload. All calls fail soft (IDB may be blocked).
const DB = 'gtb'; const REC = 'recordings'; const PEND = 'pending';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('no indexedDB'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore(REC, { keyPath: 'turnId' });
      r.result.createObjectStore(PEND, { keyPath: 'turnId' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const soft = (p) => p.catch(() => undefined);

export const saveRecording = (turnId, blob, meta = {}) =>
  tx(REC, 'readwrite', (s) => s.put({ turnId, blob, mime: blob.type, createdAt: Date.now(), ...meta }));
export const getRecording = (turnId) => soft(tx(REC, 'readonly', (s) => s.get(turnId)));
export const deleteRecording = (turnId) => soft(tx(REC, 'readwrite', (s) => s.delete(turnId)));
export const clearRecordings = () => soft(tx(REC, 'readwrite', (s) => s.clear()));

// Pending: {turnId, kind:'viva'|'pitch', stage:'transcribe'|'grade', lang, payload}
export const savePending = (rec) => soft(tx(PEND, 'readwrite', (s) => s.put({ ...rec, updatedAt: Date.now() })));
export const deletePending = (turnId) => soft(tx(PEND, 'readwrite', (s) => s.delete(turnId)));
export const listPending = async () => (await soft(tx(PEND, 'readonly', (s) => s.getAll()))) || [];
export const clearPending = () => soft(tx(PEND, 'readwrite', (s) => s.clear()));
