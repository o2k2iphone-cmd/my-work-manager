import { escapeHtml as e, icon } from './helpers.js';
import { showDialog, errorArea } from './dialog.js';
import { shortDate } from '../domain/model.js';
import { OUTLOOK_FILE_NAME, OUTLOOK_STALE_HOURS, outlookStatus, readOutlookFile, parseJstDateTime, addDaysKey } from '../integrations/outlook-import.js';

/** 予定画面に置く、Outlook予定の取込状況パネル。 */
export function outlookPanel(view) {
  if (!view) return '';
  const status = outlookStatus(view.snapshot);
  const summary = status ? `書き出し ${e(status.exportedLabel)}・範囲 ${e(status.rangeLabel)}・${view.snapshot.events.length}件` : 'まだ取り込んでいません';
  const notes = [];
  if (status?.stale) notes.push(`<p class="outlook-note warn" role="status">最後の書き出しから${OUTLOOK_STALE_HOURS}時間以上たっています。Outlookの最新の予定と違う可能性があります。</p>`);
  if (view.error) notes.push(`<p class="outlook-note error" role="alert">${e(view.error)}</p>`);
  if (!status && !view.error) notes.push(`<p class="outlook-note">「設定」から、OneDriveの取込フォルダーを選んでください。</p>`);
  if (view.hasFolder && view.permission !== 'granted' && !view.error) notes.push('<p class="outlook-note">続けて読み取るには「Outlook予定を更新」を押して、読取を許可してください。</p>');
  if (view.snapshot?.skippedCount) notes.push(`<p class="outlook-note">形式が正しくない予定 ${view.snapshot.skippedCount}件は表示していません。</p>`);
  if (view.warning) notes.push(`<p class="outlook-note warn">${e(view.warning)}</p>`);
  return `<section class="outlook-panel" aria-label="Outlook予定の取込"><div class="outlook-panel-main"><span class="outlook-mark">${icon('calendar')}</span><div><strong>Outlook予定（読み取りのみ）</strong><p class="field-hint">${summary}</p></div><div class="outlook-actions"><button class="button small" data-outlook-refresh ${view.busy ? 'disabled' : ''}>${view.busy ? '読み込み中…' : 'Outlook予定を更新'}</button><button class="button small" data-outlook-settings>設定</button></div></div>${notes.join('')}</section>`;
}

function previewHtml(snapshot) {
  const status = outlookStatus(snapshot);
  return `<div class="todo-result-summary"><span>書き出し：${e(status.exportedLabel)}</span><span>範囲：${e(status.rangeLabel)}</span><span>予定：${snapshot.events.length}件</span>${snapshot.skipped.length ? `<span>形式エラーで除外：${snapshot.skipped.length}件</span>` : ''}${snapshot.cancelled ? `<span>キャンセル済みを除外：${snapshot.cancelled}件</span>` : ''}</div>${snapshot.skipped.length ? `<p class="field-hint">除外した行：${snapshot.skipped.slice(0, 10).map(row => `${row.row}行目（${e(row.field)}）`).join('、')}${snapshot.skipped.length > 10 ? ' ほか' : ''}</p>` : ''}`;
}
const resultMessage = result => result === 'same' ? 'すでに最新の内容です。' : 'Outlook予定を取り込みました。';

/** 取込フォルダーの設定と、ファイルを直接選んで取り込むダイアログ。 */
export function outlookSettingsDialog({ service, onChanged }) {
  const folder = service.folder;
  const folderBlock = folder.supported
    ? `<div class="setting-row"><span>取込フォルダー<small>OneDriveの「MY 仕事管理 › Outlook取込」を選びます</small></span><strong id="outlook-folder-name">${e(folder.handle?.name || '未設定')}</strong></div><div class="dialog-actions start"><button type="button" class="button primary" id="outlook-folder-choose">${folder.handle ? 'フォルダーを選び直す' : 'フォルダーを選ぶ'}</button></div>${folder.warning ? `<p class="info-note">${e(folder.warning)}</p>` : ''}`
    : '<p class="info-note">このブラウザではフォルダーを覚えておけません。下の「ファイルを選んで取り込む」を使ってください。</p>';
  const dialog = showDialog('Outlook予定の取込設定', `<p class="field-hint">Power Automateが毎日書き出す <code>${e(OUTLOOK_FILE_NAME)}</code> を読み取ります。Outlookの予定を変更・削除することはありません。</p>${folderBlock}<div class="setting-row"><span>ファイルを選んで取り込む<small>フォルダー設定が使えない端末向け</small></span><label class="button small">ファイルを選ぶ<input id="outlook-file" type="file" accept=".json,application/json" hidden></label></div><div id="outlook-preview"></div><p class="field-hint" id="outlook-result" role="status"></p>${errorArea}<div class="dialog-actions"><button type="button" class="button" data-cancel>閉じる</button></div>`, { wide: true });
  const error = dialog.querySelector('[data-form-error]'), preview = dialog.querySelector('#outlook-preview'), result = dialog.querySelector('#outlook-result');
  const showError = err => { error.textContent = err.message || '取り込めませんでした。'; error.hidden = false; };
  const clearMessages = () => { error.hidden = true; result.textContent = ''; };
  dialog.querySelector('#outlook-folder-choose')?.addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true; clearMessages();
    try {
      await folder.choose(); dialog.querySelector('#outlook-folder-name').textContent = folder.handle.name;
      const { result: outcome } = await service.refresh({ interactive: true });
      result.textContent = resultMessage(outcome); onChanged();
    } catch (err) { if (err.name !== 'AbortError') { showError(err); onChanged(); } }
    finally { button.disabled = false; }
  });
  dialog.querySelector('#outlook-file').addEventListener('change', async event => {
    const input = event.target, file = input.files[0]; if (!file) return;
    clearMessages(); preview.innerHTML = '';
    try {
      const snapshot = await readOutlookFile(file);
      preview.innerHTML = `${previewHtml(snapshot)}<div class="dialog-actions start"><button type="button" class="button primary" id="outlook-commit">この内容で取り込む</button></div>`;
      preview.querySelector('#outlook-commit').addEventListener('click', async click => {
        click.currentTarget.disabled = true;
        try { result.textContent = resultMessage(await service.commit(snapshot)); preview.innerHTML = ''; onChanged(); }
        catch (err) { showError(err); click.currentTarget.disabled = false; }
      });
    } catch (err) { showError(err); }
    finally { input.value = ''; }
  });
  return dialog;
}

function eventWhen(event) {
  if (event.isAllDay) {
    const last = addDaysKey(event.end, -1);
    return last === event.start ? `${shortDate(event.start)}（終日）` : `${shortDate(event.start)}〜${shortDate(last)}（終日）`;
  }
  const start = parseJstDateTime(event.start), end = parseJstDateTime(event.end);
  return start.date === end.date ? `${shortDate(start.date)} ${start.time}〜${end.time}` : `${shortDate(start.date)} ${start.time}〜${shortDate(end.date)} ${end.time}`;
}
/** Outlook予定の詳細（読み取りのみ）。 */
export function outlookEventDetail(snapshot, index) {
  const event = snapshot?.events[index];
  if (!event) throw new Error('この予定は見つかりません。もう一度取り込んでください。');
  return showDialog('Outlookの予定', `<dl class="outlook-detail"><div><dt>件名</dt><dd>${e(event.subject || '（件名なし）')}</dd></div><div><dt>日時</dt><dd>${e(eventWhen(event))}</dd></div>${event.location ? `<div><dt>場所</dt><dd>${e(event.location)}</dd></div>` : ''}</dl><p class="info-note">Outlookから取り込んだ予定です。変更はOutlookで行ってください（このアプリでは編集できません）。</p><div class="dialog-actions"><button class="button primary" data-cancel>閉じる</button></div>`);
}
