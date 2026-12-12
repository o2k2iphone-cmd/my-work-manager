import { reservationsPanel } from './reservations.js';
import { dateKey, shortDate } from '../domain/model.js';
import { calendarEvents } from '../integrations/outlook.js';
import { escapeHtml as e, icon, empty } from './helpers.js';
import { itemRow } from './manage.js';
import { outlookPanel } from './outlook-import.js';
import { inOutlookRange, outlookStatus } from '../integrations/outlook-import.js';
export function schedulePage(state, ui) {
  const month = new Date(ui.calendarYear, ui.calendarMonth, 1);
  const events = calendarEvents(state.items, ui.externalEvents || []);
  const offset = (month.getDay() + (state.settings.weekStartsMonday ? 6 : 0)) % 7;
  const dayCount = new Date(ui.calendarYear, ui.calendarMonth + 1, 0).getDate();
  const cells = Math.ceil((offset + dayCount) / 7) * 7;
  const days = Array.from({ length: cells }, (_, index) => {
    const date = new Date(ui.calendarYear, ui.calendarMonth, index - offset + 1);
    const key = dateKey(date), dayEvents = events.filter(event => event.date === key);
    return `<button class="calendar-day ${date.getMonth() !== ui.calendarMonth ? 'outside-month' : ''} ${key === dateKey() ? 'is-today' : ''} ${key === ui.selectedDate ? 'selected' : ''}" data-calendar-date="${key}" aria-label="${e(key)}、${dayEvents.length}件の予定" ${key === ui.selectedDate ? 'aria-pressed="true"' : 'aria-pressed="false"'}><span class="day-number">${date.getDate()}</span><span class="calendar-event-lines">${dayEvents.slice(0, 2).map(event => `<span class="calendar-event ${e(event.type)}">${e(event.title)}</span>`).join('')}${dayEvents.length > 2 ? `<span class="event-more">ほか${dayEvents.length - 2}件</span>` : ''}</span>${dayEvents.length ? `<span class="event-dots" aria-hidden="true">${dayEvents.slice(0, 3).map(event => `<i class="${e(event.type)}"></i>`).join('')}</span>` : ''}</button>`;
  }).join('');
  const weekdays = state.settings.weekStartsMonday ? ['月', '火', '水', '木', '金', '土', '日'] : ['日', '月', '火', '水', '木', '金', '土'];
  const agenda = events.filter(event => event.date === ui.selectedDate).sort((a, b) => a.startsAt - b.startsAt);
  const snapshot = ui.outlook?.snapshot;
  const outOfRange = snapshot && !inOutlookRange(snapshot, ui.selectedDate) ? `<p class="info-note outlook-range-note">この日はOutlook予定の取込範囲外です（範囲 ${e(outlookStatus(snapshot).rangeLabel)}）。</p>` : '';
  const agendaRow = event => event.itemId ? itemRow(state.items.find(item => item.id === event.itemId))
    : event.source === 'outlook' ? `<button type="button" class="item-row outlook-row" data-outlook-event="${e(event.outlookIndex)}"><span class="outlook-time">${e(event.timeLabel)}</span><span class="item-title">${e(event.title)}</span><span class="row-source">Outlook</span></button>`
    : `<div class="item-row"><span class="item-title">【${e(shortDate(event.date))}】${e(event.title)}</span><span class="row-source">Outlook</span></div>`;
  return `<div class="page-heading"><div><p class="eyebrow">MY SCHEDULE</p><h1>予定</h1><p class="page-description">自分の期限、Outlook予定、Teams送信予約を確認。</p></div><button class="button primary" data-new-item="task" data-default-date="${e(ui.selectedDate)}">${icon('plus')}新規登録</button></div><div id="alerts"></div>${outlookPanel(ui.outlook)}<section class="calendar-card"><div class="calendar-toolbar"><h2>${icon('calendar')} 自分の予定</h2><div class="calendar-controls"><button class="icon-button" data-month-step="-1" aria-label="前の月">${icon('chevronLeft')}</button><strong>${ui.calendarYear}年${ui.calendarMonth + 1}月</strong><button class="icon-button" data-month-step="1" aria-label="次の月">${icon('chevronRight')}</button><button class="button small" data-calendar-today>今日</button></div></div><div class="calendar-weekdays">${weekdays.map(day => `<span class="${day === '日' ? 'sunday' : day === '土' ? 'saturday' : ''}">${day}</span>`).join('')}</div><div class="calendar-grid">${days}</div><div class="calendar-legend"><span><i class="task"></i>期限付き作業</span><span><i class="memo"></i>メモ</span><span><i class="review"></i>あとで確認</span><span><i class="outlook"></i>Outlook予定</span><small>完了した作業は表示されません</small></div></section><section class="list-section agenda"><header class="section-heading"><h2>${e(shortDate(ui.selectedDate))}の予定 <span class="count-badge">${agenda.length}</span></h2><span class="section-note">${e(ui.selectedDate)}</span></header>${outOfRange}${agenda.length ? agenda.map(agendaRow).join('') : empty('この日の予定はありません', '期限を設定した情報とOutlook予定がカレンダーに表示されます')}</section>${reservationsPanel(state, ui.reservationFilter || 'pending', ui.reservationExport)}`;
}
