import { ImportFolderStore } from '../storage/import-folder.js';
import { OutlookSnapshotStore } from '../storage/outlook-snapshot.js';

/**
 * Power Automateが書き出した outlook-events.json を読み取り専用で取り込みます。
 * ファイルの内容は信用せず、決められた5項目だけを検証してから使います。
 */
export const OUTLOOK_FILE_NAME = 'outlook-events.json';
export const MAX_OUTLOOK_FILE_BYTES = 1024 * 1024;
export const MAX_OUTLOOK_EVENTS = 500;
export const OUTLOOK_STALE_HOURS = 15;
const MAX_SUBJECT = 200, MAX_LOCATION = 100, MAX_RANGE_DAYS = 31;
const HOUR = 3600000, DAY = 24 * HOUR, JST_OFFSET = 9 * HOUR;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?\+09:00$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CANCELLED = /^\s*(キャンセル済み|Canceled:)/i;
// 制御文字と、表示の向きを入れ替える文字（なりすまし表示の原因）を取り除きます。
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

const MESSAGES = {
  'unsupported': 'このブラウザではフォルダー設定を利用できません。「ファイルを選んで取り込む」を使ってください。',
  'no-folder': 'Outlook取込フォルダーを設定してください。',
  'permission': 'フォルダーの読取が許可されていません。「Outlook予定を更新」を押して許可してください。',
  'folder-lost': 'Outlook取込フォルダーが見つかりません。フォルダーを設定し直してください。',
  'no-file': `フォルダー内に ${OUTLOOK_FILE_NAME} がありません。Power Automateのフローが動いているか確認してください。`,
  'too-large': 'ファイルが1MBを超えています。取り込めません。',
  'unreadable': 'ファイルを読み取れませんでした。OneDriveの同期が終わってから、もう一度お試しください。',
  'not-outlook': 'MY仕事管理用のOutlook予定ファイルではありません。',
  'invalid': 'Outlook予定ファイルの形式が正しくありません。',
  'truncated': 'ファイルの書き出しが途中で終わっているようです。少し待ってから、もう一度お試しください。',
  'too-many': `予定が${MAX_OUTLOOK_EVENTS}件を超えています。取り込めません。`,
  'older': '今の取込内容より古いファイルです。取り込みませんでした。',
};
export class OutlookImportError extends Error {
  constructor(code, detail = '') { super(MESSAGES[code] + (detail ? `（${detail}）` : '')); this.name = 'OutlookImportError'; this.code = code; }
}

function pad(value) { return String(value).padStart(2, '0'); }
function keyFromUTC(ms) { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
function validDate(y, m, d) { const t = Date.UTC(y, m - 1, d); const c = new Date(t); return c.getUTCFullYear() === y && c.getUTCMonth() === m - 1 && c.getUTCDate() === d; }
/** 'YYYY-MM-DD'（日本時間の日付）を、その日0時の時刻値にします。 */
export function dayStartMs(key) { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d) - JST_OFFSET; }
export function addDaysKey(key, days) { const [y, m, d] = key.split('-').map(Number); return keyFromUTC(Date.UTC(y, m - 1, d + days)); }

/** +09:00付きの日時を読み取ります。形式や日付が正しくなければ null。 */
export function parseJstDateTime(value) {
  if (typeof value !== 'string') return null;
  const match = DATETIME.exec(value); if (!match) return null;
  const [y, mo, d, h, mi, s = '0'] = match.slice(1).map(Number);
  if (!validDate(y, mo, d) || h > 23 || mi > 59 || s > 59) return null;
  return { ms: Date.UTC(y, mo - 1, d, h, mi, s) - JST_OFFSET, date: `${match[1]}-${match[2]}-${match[3]}`, time: `${h}:${pad(mi)}`, midnight: h === 0 && mi === 0 && s === 0 };
}
function parseDateOnly(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_ONLY.exec(value); if (!match) return null;
  const [y, mo, d] = match.slice(1).map(Number);
  return validDate(y, mo, d) ? value : null;
}
function cleanText(value, max) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return null;
  const chars = Array.from(value.replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function validateEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { field: 'event' };
  if (typeof raw.isAllDay !== 'boolean') return { field: 'isAllDay' };
  const subject = cleanText(raw.subject, MAX_SUBJECT); if (subject === null) return { field: 'subject' };
  const location = cleanText(raw.location, MAX_LOCATION); if (location === null) return { field: 'location' };
  if (raw.isAllDay) {
    const start = parseDateOnly(raw.start); if (!start) return { field: 'start' };
    const end = parseDateOnly(raw.end); if (!end || end <= start) return { field: 'end' };
    return { event: { subject, start, end, isAllDay: true, location } };
  }
  const start = parseJstDateTime(raw.start); if (!start) return { field: 'start' };
  const end = parseJstDateTime(raw.end); if (!end || end.ms < start.ms) return { field: 'end' };
  return { event: { subject, start: raw.start, end: raw.end, isAllDay: false, location } };
}

/** JSONとして読み込んだ値を検証し、画面で使う形に整えます。 */
export function parseOutlookObject(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new OutlookImportError('invalid');
  if (data.schemaVersion !== 1 || data.source !== 'power-automate-outlook') throw new OutlookImportError('not-outlook');
  if (data.timeZone !== 'Asia/Tokyo') throw new OutlookImportError('invalid', 'timeZone');
  const exported = parseJstDateTime(data.exportedAt); if (!exported) throw new OutlookImportError('invalid', 'exportedAt');
  const rangeStart = parseJstDateTime(data.rangeStart); if (!rangeStart) throw new OutlookImportError('invalid', 'rangeStart');
  const rangeEnd = parseJstDateTime(data.rangeEnd); if (!rangeEnd) throw new OutlookImportError('invalid', 'rangeEnd');
  const startKey = rangeStart.date, endKey = rangeEnd.midnight ? rangeEnd.date : addDaysKey(rangeEnd.date, 1);
  const days = Math.round((dayStartMs(endKey) - dayStartMs(startKey)) / DAY);
  if (days < 1 || days > MAX_RANGE_DAYS) throw new OutlookImportError('invalid', 'range');
  if (!Array.isArray(data.events)) throw new OutlookImportError('invalid', 'events');
  if (!Number.isInteger(data.eventCount) || data.eventCount !== data.events.length) throw new OutlookImportError('truncated');
  if (data.events.length > MAX_OUTLOOK_EVENTS) throw new OutlookImportError('too-many');
  const events = [], skipped = []; let cancelled = 0;
  data.events.forEach((raw, index) => {
    const result = validateEvent(raw);
    if (!result.event) { skipped.push({ row: index + 1, field: result.field }); return; }
    if (CANCELLED.test(result.event.subject)) { cancelled++; return; }
    events.push(result.event);
  });
  return { exportedAt: data.exportedAt, exportedAtMs: exported.ms, rangeStartRaw: data.rangeStart, rangeEndRaw: data.rangeEnd, rangeStart: startKey, rangeEnd: endKey, events, skipped, cancelled };
}
export function parseOutlookSnapshot(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new OutlookImportError('invalid', 'JSON'); }
  return parseOutlookObject(data);
}
export async function readOutlookFile(file) {
  if (!file || file.size > MAX_OUTLOOK_FILE_BYTES) throw new OutlookImportError('too-large');
  let text;
  try { text = await file.text(); } catch { throw new OutlookImportError('unreadable'); }
  return parseOutlookSnapshot(text);
}
/** 保存用：検証済みの予定だけを元の形式に戻します（読み込み時にもう一度検証します）。 */
export function toStoredSnapshot(snapshot, importedAt = new Date().toISOString()) {
  return { schemaVersion: 1, source: 'power-automate-outlook', timeZone: 'Asia/Tokyo', exportedAt: snapshot.exportedAt, rangeStart: snapshot.rangeStartRaw, rangeEnd: snapshot.rangeEndRaw, eventCount: snapshot.events.length, events: snapshot.events.map(({ subject, start, end, isAllDay, location }) => ({ subject, start, end, isAllDay, location })), importedAt, skippedCount: snapshot.skipped.length };
}
export function fromStoredSnapshot(stored) {
  const snapshot = parseOutlookObject(stored);
  return { ...snapshot, importedAt: typeof stored.importedAt === 'string' ? stored.importedAt : '', skippedCount: Number.isInteger(stored.skippedCount) ? stored.skippedCount : 0 };
}
export function compareSnapshot(current, incoming) {
  if (!current) return 'newer';
  return incoming.exportedAtMs > current.exportedAtMs ? 'newer' : incoming.exportedAtMs === current.exportedAtMs ? 'same' : 'older';
}
export function inOutlookRange(snapshot, key) { return !!snapshot && key >= snapshot.rangeStart && key < snapshot.rangeEnd; }
function monthDay(key) { return `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`; }
export function outlookStatus(snapshot, now = Date.now()) {
  if (!snapshot) return null;
  const exported = parseJstDateTime(snapshot.exportedAt);
  return { stale: now - snapshot.exportedAtMs >= OUTLOOK_STALE_HOURS * HOUR, exportedLabel: `${monthDay(exported.date)} ${exported.time}`, rangeLabel: `${monthDay(snapshot.rangeStart)}〜${monthDay(addDaysKey(snapshot.rangeEnd, -1))}` };
}
/** 1件の予定を、カレンダーの日ごとの表示に分けます（取込範囲の外は表示しません）。 */
export function outlookCalendarEvents(snapshot) {
  if (!snapshot) return [];
  const rows = [];
  snapshot.events.forEach((event, index) => {
    let first, last; const start = event.isAllDay ? null : parseJstDateTime(event.start), end = event.isAllDay ? null : parseJstDateTime(event.end);
    if (event.isAllDay) { first = event.start; last = addDaysKey(event.end, -1); }
    else { first = start.date; last = end.midnight && end.date > start.date ? addDaysKey(end.date, -1) : end.date; }
    if (first < snapshot.rangeStart) first = snapshot.rangeStart;
    const lastInRange = addDaysKey(snapshot.rangeEnd, -1); if (last > lastInRange) last = lastInRange;
    for (let day = first, guard = 0; day <= last && guard < 40; day = addDaysKey(day, 1), guard++) {
      let timeLabel = '終日', startsAt = dayStartMs(day) - 1;
      if (!event.isAllDay) {
        const isFirst = day === start.date, isLast = day === end.date || (end.midnight && day === addDaysKey(end.date, -1));
        if (isFirst) startsAt = start.ms;
        timeLabel = isFirst && isLast ? (start.ms === end.ms ? start.time : `${start.time}〜${end.midnight && end.date > start.date ? '24:00' : end.time}`) : isFirst ? `${start.time}〜` : isLast && !end.midnight ? `〜${end.time}` : '終日';
      }
      rows.push({ id: `outlook-${index}-${day}`, outlookIndex: index, title: event.subject || '（件名なし）', date: day, type: 'outlook', source: 'outlook', startsAt, timeLabel });
    }
  });
  return rows;
}

/** OneDrive上のOutlook取込フォルダー（読み取りのみ）。To Do取込とは別に保存します。 */
export class OutlookFolder {
  constructor({ environment = globalThis, store = new ImportFolderStore(undefined, 'outlook-events') } = {}) {
    this.environment = environment; this.store = store; this.handle = null; this.permission = 'prompt'; this.warning = ''; this.requireReset = false;
    this.supported = !!environment.isSecureContext && typeof environment.showDirectoryPicker === 'function';
  }
  async initialize() {
    if (!this.supported || this.handle || this.requireReset) return;
    try {
      const handle = await this.store.load();
      if (handle?.kind === 'directory' && typeof handle.getFileHandle === 'function' && typeof handle.queryPermission === 'function' && typeof handle.requestPermission === 'function') {
        this.handle = handle; this.permission = await handle.queryPermission({ mode: 'read' });
      }
    } catch { this.warning = '保存したOutlook取込フォルダーの設定を開けません。設定し直してください。'; }
  }
  async choose() {
    if (!this.supported) throw new OutlookImportError('unsupported');
    let handle;
    try { handle = await this.environment.showDirectoryPicker({ id: 'my-work-outlook-import', mode: 'read' }); }
    catch (error) {
      if (['NotAllowedError', 'SecurityError'].includes(error.name)) throw new OutlookImportError('unsupported');
      throw error;
    }
    this.handle = handle; this.permission = 'granted'; this.warning = ''; this.requireReset = false;
    try { await this.store.save(handle); }
    catch { this.warning = 'フォルダー設定を保存できませんでした。この画面では使えますが、次回は設定し直してください。'; }
    return handle.name;
  }
  /** interactive=false（自動取込）のときは、許可の確認画面を出しません。 */
  async readFile({ interactive = false } = {}) {
    if (!this.handle) throw new OutlookImportError('no-folder');
    try {
      this.permission = await this.handle[interactive ? 'requestPermission' : 'queryPermission']({ mode: 'read' });
      if (this.permission !== 'granted') throw new OutlookImportError('permission');
      let fileHandle;
      try { fileHandle = await this.handle.getFileHandle(OUTLOOK_FILE_NAME); }
      catch (error) {
        if (error.name === 'TypeMismatchError') throw new OutlookImportError('no-file');
        if (error.name !== 'NotFoundError') throw error;
        // ファイルが無いのか、フォルダーごと無くなったのかを区別します。
        try { await this.handle.entries().next(); } catch { throw new OutlookImportError('folder-lost'); }
        throw new OutlookImportError('no-file');
      }
      try { return await fileHandle.getFile(); } catch { throw new OutlookImportError('unreadable'); }
    } catch (error) {
      if (error instanceof OutlookImportError) throw error;
      if (['NotAllowedError', 'SecurityError'].includes(error.name)) throw new OutlookImportError('permission');
      if (error.name === 'NotFoundError') throw new OutlookImportError('folder-lost');
      throw new OutlookImportError('unreadable');
    }
  }
  async reset() {
    this.handle = null; this.permission = 'prompt'; this.warning = ''; this.requireReset = true;
    await this.store.clear();
  }
}

/** 取込の流れ（読む→検証→新しい時だけ保存）をまとめます。 */
export class OutlookImportService {
  constructor({ folder = new OutlookFolder(), store = new OutlookSnapshotStore() } = {}) {
    this.folder = folder; this.store = store; this.snapshot = null; this.warning = ''; this.lastError = ''; this.busy = false;
  }
  async initialize() {
    await this.folder.initialize();
    try {
      const stored = await this.store.load();
      if (stored) this.snapshot = fromStoredSnapshot(stored);
    } catch {
      this.snapshot = null; this.warning = '保存していたOutlook予定を読み込めなかったため、消去しました。もう一度取り込んでください。';
      try { await this.store.clear(); } catch { /* 次回の取込で上書きします */ }
    }
    if (!this.store.persistent) this.warning = 'この端末にはOutlook予定を保存できません。画面を閉じると消えます。';
  }
  get events() { return outlookCalendarEvents(this.snapshot); }
  async commit(incoming) {
    const order = compareSnapshot(this.snapshot, incoming);
    if (order === 'older') throw new OutlookImportError('older');
    if (order === 'same') return 'same';
    const stored = toStoredSnapshot(incoming);
    await this.store.save(stored);
    this.snapshot = fromStoredSnapshot(stored); this.lastError = '';
    return 'updated';
  }
  async refresh({ interactive = false } = {}) {
    try {
      const incoming = await readOutlookFile(await this.folder.readFile({ interactive }));
      const result = await this.commit(incoming);
      this.lastError = '';
      return { result, snapshot: incoming };
    } catch (error) { this.lastError = error.message || '取り込めませんでした。'; throw error; }
  }
  async clear() { await this.store.clear(); this.snapshot = null; this.lastError = ''; }
}
