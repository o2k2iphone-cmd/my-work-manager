import { ImportFolderStore } from '../storage/import-folder.js';
import { AI_EXPORT_FILE_NAME, AI_EXPORT_SOURCE, buildAiExport, serializeAiExport, aiExportFingerprint } from '../domain/ai-export.js';

/**
 * AI連携用JSON（my-work-tasks.json）をGoogle Drive for desktopの同期フォルダーへ書き出します。
 * クラウドとの通信はしません（同期はGoogle Drive for desktopが行います）。
 * フォルダーハンドルと設定は、業務データ・バックアップとは別のDBに保存します。
 */
const DB_NAME = 'my-shigoto-ai-export-folder-v1';
const MAX_EXISTING_BYTES = 1024 * 1024;
export const AI_AUTO_DEBOUNCE_MS = 3000;
export const AI_VISIBLE_INTERVAL_MS = 5 * 60000;
export const AI_EXPORT_DEFAULTS = Object.freeze({ enabled: false, includeTitle: false, lastExportedAt: null, lastHash: '', lastCounts: null, lastMessage: '', lastOk: null });

export class AiExportError extends Error {
  constructor(code, message) { super(message); this.name = 'AiExportError'; this.code = code; }
}

export class AiExportFolder {
  constructor({ environment = globalThis, store = new ImportFolderStore(DB_NAME, 'directory') } = {}) {
    this.environment = environment; this.store = store; this.handle = null; this.permission = 'prompt'; this.warning = '';
    this.supported = !!environment.isSecureContext && typeof environment.showDirectoryPicker === 'function';
  }
  async initialize() {
    if (!this.supported) return;
    try {
      const handle = await this.store.load();
      if (handle?.kind === 'directory' && typeof handle.getFileHandle === 'function' && typeof handle.queryPermission === 'function' && typeof handle.requestPermission === 'function') {
        this.handle = handle; this.permission = await handle.queryPermission({ mode: 'readwrite' });
      }
    } catch { this.warning = '書き出し先フォルダーの設定を開けません。フォルダーを選び直してください。'; }
  }
  async choose() {
    if (!this.supported) throw new AiExportError('unsupported', 'このブラウザはフォルダーへの書き出しに対応していません。「JSONをダウンロード」を使ってください。');
    const handle = await this.environment.showDirectoryPicker({ id: 'my-work-ai-export', mode: 'readwrite' });
    this.handle = handle; this.permission = 'granted'; this.warning = '';
    try { await this.store.save(handle); }
    catch { this.warning = 'フォルダー設定を保存できませんでした。この画面では使えますが、次回は選び直してください。'; }
    return handle.name;
  }
  /** ボタン操作の中でだけ呼びます（自動書き出しでは許可画面を出しません）。 */
  async requestPermission() {
    if (!this.handle) throw new AiExportError('no-folder', '書き出し先フォルダー（MyWorkAgent_Data）を選んでください。');
    this.permission = await this.handle.requestPermission({ mode: 'readwrite' });
    if (this.permission !== 'granted') throw new AiExportError('permission', 'フォルダーへの書き込みが許可されていません。「再許可」を押して許可してください。');
  }
  async currentPermission() {
    if (!this.handle) return 'prompt';
    try { this.permission = await this.handle.queryPermission({ mode: 'readwrite' }); } catch { this.permission = 'prompt'; }
    return this.permission;
  }
  /** 同名ファイルがこのアプリの書き出しファイルである時だけ上書きします。 */
  async write(text) {
    const handle = this.handle;
    if (!handle) throw new AiExportError('no-folder', '書き出し先フォルダー（MyWorkAgent_Data）を選んでください。');
    if (await this.currentPermission() !== 'granted') throw new AiExportError('permission', '書き込みの再許可が必要です。「再許可」を押してください。');
    const file = await handle.getFileHandle(AI_EXPORT_FILE_NAME, { create: true });
    const existing = await file.getFile();
    if (existing.size) {
      if (existing.size > MAX_EXISTING_BYTES) throw new AiExportError('foreign', `同じ名前のファイル（${AI_EXPORT_FILE_NAME}）が大きすぎるため上書きしません。`);
      let previous;
      try { previous = JSON.parse(await existing.text()); } catch { throw new AiExportError('foreign', `同じ名前のファイル（${AI_EXPORT_FILE_NAME}）の中身を確認できないため上書きしません。`); }
      if (!previous || previous.source !== AI_EXPORT_SOURCE || previous.schemaVersion !== 1) throw new AiExportError('foreign', `同じ名前の別のファイルがあるため上書きしません（${AI_EXPORT_FILE_NAME}）。`);
    }
    const writable = await file.createWritable({ keepExistingData: false });
    try { await writable.write(text); await writable.close(); }
    catch (error) { try { await writable.abort(); } catch { /* 元のエラーを表示 */ } throw new AiExportError('write', '書き込みに失敗しました。元のファイルはそのままです。'); }
  }
  async reset() { this.handle = null; this.permission = 'prompt'; this.warning = ''; await this.store.clear(); }
}

/** 設定（ON/OFF・タイトル・前回の結果）。業務データやバックアップには含めません。 */
export class AiExportSettingsStore {
  constructor(store = new ImportFolderStore(DB_NAME, 'settings')) { this.store = store; this.memory = null; }
  async load() {
    let raw;
    try { raw = await this.store.load(); } catch { raw = this.memory; }
    const value = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: value.enabled === true, includeTitle: value.includeTitle === true,
      lastExportedAt: typeof value.lastExportedAt === 'string' ? value.lastExportedAt : null,
      lastHash: typeof value.lastHash === 'string' ? value.lastHash : '',
      lastCounts: value.lastCounts && typeof value.lastCounts === 'object' ? { open: Number(value.lastCounts.open) || 0, overdue: Number(value.lastCounts.overdue) || 0, completedListed: Number(value.lastCounts.completedListed) || 0 } : null,
      lastMessage: typeof value.lastMessage === 'string' ? value.lastMessage : '', lastOk: typeof value.lastOk === 'boolean' ? value.lastOk : null,
    };
  }
  async save(settings) {
    const value = { enabled: settings.enabled === true, includeTitle: settings.includeTitle === true, lastExportedAt: settings.lastExportedAt, lastHash: settings.lastHash, lastCounts: settings.lastCounts, lastMessage: settings.lastMessage, lastOk: settings.lastOk };
    try { await this.store.save(value); } catch { this.memory = value; }
  }
}

/** 書き出しのタイミング（起動・変更後3秒・画面復帰5分・ボタン）と、変更なしの省略をまとめます。 */
export class AiExportService {
  constructor({ folder = new AiExportFolder(), settingsStore = new AiExportSettingsStore(), getState = () => null, environment = globalThis } = {}) {
    this.folder = folder; this.settingsStore = settingsStore; this.getState = getState; this.environment = environment;
    this.settings = { ...AI_EXPORT_DEFAULTS }; this.busy = false; this.timer = null; this.lastAutoAt = 0; this.onChange = () => {};
  }
  async initialize() { await this.folder.initialize(); this.settings = await this.settingsStore.load(); }
  async update(patch) { this.settings = { ...this.settings, ...patch }; await this.settingsStore.save(this.settings); this.onChange(); }
  /** 同意ダイアログの「同意して有効にする」からだけ呼びます。 */
  async enable() { await this.update({ enabled: true, lastHash: '' }); }
  async disable() { this.cancelSchedule(); await this.update({ enabled: false }); }
  async setIncludeTitle(value) { await this.update({ includeTitle: value === true, lastHash: '' }); }
  async resetFolder() { this.cancelSchedule(); await this.folder.reset(); await this.update({ lastHash: '', lastMessage: '', lastOk: null }); }
  async payload(now = Date.now()) { return buildAiExport(this.getState(), { includeTitle: this.settings.includeTitle, now }); }
  needsPermission() { return !!this.folder.handle && this.folder.permission !== 'granted'; }
  cancelSchedule() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  /** 業務データの保存後に呼びます。3秒以内の変更は1回にまとめます。 */
  schedule() {
    if (!this.settings.enabled || !this.folder.handle) return;
    this.cancelSchedule();
    this.timer = setTimeout(() => { this.timer = null; this.auto().catch(() => {}); }, AI_AUTO_DEBOUNCE_MS);
  }
  /** 画面に戻った時は、前回の自動書き出しから5分以上空いている時だけ。 */
  onVisible(now = Date.now()) { if (now - this.lastAutoAt >= AI_VISIBLE_INTERVAL_MS) return this.auto(); return Promise.resolve('skipped'); }
  /** 自動書き出し：許可済みの時だけ。許可画面は出しません。 */
  async auto() {
    if (!this.settings.enabled || !this.folder.handle) return 'skipped';
    this.lastAutoAt = Date.now();
    if (await this.folder.currentPermission() !== 'granted') { this.onChange(); return 'permission'; }
    return this.run({ force: false });
  }
  /** 「今すぐ書き出し」「再許可」ボタン用。 */
  async exportNow() {
    if (!this.settings.enabled) throw new AiExportError('disabled', '先に「AI連携を有効にする」で内容を確認して同意してください。');
    await this.folder.requestPermission();
    return this.run({ force: true });
  }
  async run({ force }) {
    const locks = this.environment.navigator?.locks;
    return locks ? locks.request('my-work-ai-json-export', () => this.runUnlocked({ force })) : this.runUnlocked({ force });
  }
  async runUnlocked({ force }) {
    if (this.busy) return 'busy';
    this.busy = true;
    try {
      // 別のタブが書いた結果も反映するため、ロックの中で設定を読み直します。
      const stored = await this.settingsStore.load();
      this.settings = { ...this.settings, lastHash: stored.lastHash, lastExportedAt: stored.lastExportedAt };
      const payload = await this.payload();
      const hash = await aiExportFingerprint(payload);
      if (!force && hash === this.settings.lastHash) return 'unchanged';
      await this.folder.write(serializeAiExport(payload));
      await this.update({ lastHash: hash, lastExportedAt: payload.exportedAt, lastCounts: { open: payload.counts.open, overdue: payload.counts.overdue, completedListed: payload.counts.completedListed }, lastMessage: '書き出しました。', lastOk: true });
      return 'written';
    } catch (error) {
      await this.update({ lastMessage: error.message || '書き出せませんでした。', lastOk: false });
      throw error;
    } finally { this.busy = false; }
  }
  /** 非対応ブラウザ向け：同じ内容のJSON文字列を返します（ダウンロード用）。 */
  async downloadText() {
    if (!this.settings.enabled) throw new AiExportError('disabled', '先に「AI連携を有効にする」で内容を確認して同意してください。');
    return serializeAiExport(await this.payload());
  }
}
