import { escapeHtml as e, icon } from './helpers.js';
import { showDialog } from './dialog.js';
import { AI_EXPORT_FILE_NAME, AI_COMPLETED_DAYS } from '../domain/ai-export.js';

const INCLUDED = ['参照番号（元のIDを変換した12桁。元のIDは出しません）', '種類（作業・メモ・あとで確認）', '状態（未完了・完了・保管）と期限超過かどうか', '期限の日付・時刻', '完了日時・更新日時', '取込元（Planner・To Do・手動）', 'タイトル（「タイトルを含める」をONにした時だけ）'];
const EXCLUDED = ['本文・メモ', 'Teamsリンク', 'Planner・To Do・TeamsのIDやURL', 'アラーム', 'Teams送信予約', 'Outlook予定', '設定・削除履歴'];

function exportedLabel(value) {
  if (!value) return 'まだ書き出していません';
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  return m ? `${Number(m[2])}/${Number(m[3])} ${Number(m[4])}:${m[5]}` : 'まだ書き出していません';
}

/** 「その他」画面の「AI連携（サニタイズ済みJSON）」パネル。 */
export function aiExportPanel(view) {
  if (!view) return '';
  const { settings } = view;
  const counts = settings.lastCounts;
  const status = settings.enabled ? '<span class="ai-badge on">有効</span>' : '<span class="ai-badge">無効</span>';
  const folderRow = view.supported
    ? `<div class="setting-row"><span>書き出し先フォルダー<small>Google Drive for desktop の「MyWorkAgent_Data」を選びます</small></span><strong>${e(view.folderName || '未設定')}</strong></div><div class="ai-buttons"><button class="button small" data-ai-folder-choose>${view.folderName ? 'フォルダーを選び直す' : 'フォルダーを選ぶ'}</button>${view.folderName ? '<button class="button small" data-ai-folder-reset>フォルダー設定を解除</button>' : ''}</div>`
    : '<p class="info-note">このブラウザはフォルダーへの自動書き出しに対応していません。下の「JSONをダウンロード」で同じ内容を保存し、Googleドライブの「MyWorkAgent_Data」へ入れてください。</p>';
  const notes = [];
  if (view.needsPermission && settings.enabled) notes.push('<p class="outlook-note warn" role="status">フォルダーへの書き込みの再許可が必要です。<button class="text-button" data-ai-permission>再許可して書き出す</button></p>');
  if (settings.lastMessage) notes.push(`<p class="outlook-note ${settings.lastOk === false ? 'error' : ''}" role="status">直近の結果：${e(settings.lastMessage)}</p>`);
  if (view.warning) notes.push(`<p class="outlook-note warn">${e(view.warning)}</p>`);
  return `<section class="settings-card" id="ai-export-section"><div class="panel-heading"><div><h2>${icon('upload')} AI連携（サニタイズ済みJSON） ${status}</h2><p class="field-hint">作業の状態だけを <code>${e(AI_EXPORT_FILE_NAME)}</code> に書き出し、AIエージェントが期限や完了状況を確認できるようにします。本文やIDは出しません。</p></div></div>
    <div class="setting-row"><span>書き出し<small>${settings.enabled ? 'ONです。データを変更した3秒後などに自動で書き出します' : 'OFFです。ONにすると内容の確認画面が出ます'}</small></span>${settings.enabled ? '<button class="button small" data-ai-disable>OFFにする</button>' : '<button class="button small primary" data-ai-enable>AI連携を有効にする</button>'}</div>
    <label class="setting-row"><span>タイトルを含める<small>タイトルには業務の内容が入ります。社外（個人のGoogleドライブ）へ出してよいか確認してからONにしてください</small></span><input type="checkbox" data-ai-title ${settings.includeTitle ? 'checked' : ''} aria-label="タイトルを含める"></label>
    ${folderRow}
    <div class="todo-result-summary"><span>最終書き出し：${e(exportedLabel(settings.lastExportedAt))}</span>${counts ? `<span>未完了：${counts.open}件</span><span>期限超過：${counts.overdue}件</span><span>完了（${AI_COMPLETED_DAYS}日以内）：${counts.completedListed}件</span>` : ''}</div>
    ${notes.join('')}
    <div class="ai-buttons">${view.supported ? `<button class="button" data-ai-export-now ${view.busy || !settings.enabled || !view.folderName ? 'disabled' : ''}>今すぐ書き出し</button>` : ''}<button class="button" data-ai-download ${settings.enabled ? '' : 'disabled'}>${icon('download')}JSONをダウンロード</button></div>
    <p class="field-hint">内容に変更がない時はファイルを書き直しません。同じフォルダーにある別のファイル（Outlook予定のファイルなど）には触れません。</p></section>`;
}

/** ONにする前の同意ダイアログ。「同意して有効にする」を押した時だけONになります。 */
export function aiExportConsentDialog() {
  return showDialog('AI連携を有効にしますか？', `<p><strong>社外（個人のGoogleドライブ）へ、作業の状態が出力されます。</strong>AIエージェント（Gemini）がこのファイルを読みます。会社のルールで問題ないことを確認してから有効にしてください。</p>
    <h3 class="ai-list-title">含まれる項目</h3><ul class="ai-list">${INCLUDED.map(text => `<li>${e(text)}</li>`).join('')}</ul>
    <h3 class="ai-list-title">含まれない項目</h3><ul class="ai-list">${EXCLUDED.map(text => `<li>${e(text)}</li>`).join('')}</ul>
    <p class="info-note">対象：未完了のすべてと、${AI_COMPLETED_DAYS}日以内に完了したもの（最大300件）。完了していない保管分は件数だけです。いつでもOFFにでき、フォルダー設定も解除できます。</p>
    <div class="dialog-actions"><button class="button" data-cancel>やめる</button><button class="button primary" data-ai-consent>同意して有効にする</button></div>`, { wide: true });
}
