/**
 * 取り込んだOutlook予定（最新の1件だけ）を、業務データやバックアップとは別のIndexedDBに置きます。
 * IndexedDBが使えない端末では、画面を開いている間だけメモリーに保持します（persistent=false）。
 */
export class OutlookSnapshotStore {
  constructor(databaseName = 'my-shigoto-outlook-snapshot-v1') { this.databaseName = databaseName; this.persistent = typeof indexedDB !== 'undefined'; this.memory = undefined; }
  open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('snapshot');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Outlook予定の保存先が別の画面で使用中です。'));
    });
  }
  /** IndexedDBを開けなければ false を返し、以後はメモリーに切り替えます。 */
  async run(mode, operation) {
    if (!this.persistent) return { ok: false };
    let db;
    try { db = await this.open(); } catch { this.persistent = false; return { ok: false }; }
    try {
      const value = await new Promise((resolve, reject) => {
        const tx = db.transaction('snapshot', mode);
        const request = operation(tx.objectStore('snapshot'));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Outlook予定を保存できませんでした。'));
      });
      return { ok: true, value };
    } finally { db.close(); }
  }
  async load() { const r = await this.run('readonly', store => store.get('current')); return r.ok ? r.value : this.memory; }
  async save(snapshot) { const r = await this.run('readwrite', store => store.put(snapshot, 'current')); if (!r.ok) this.memory = snapshot; }
  async clear() { this.memory = undefined; await this.run('readwrite', store => store.delete('current')); }
}
