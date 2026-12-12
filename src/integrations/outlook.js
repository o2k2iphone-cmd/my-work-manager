import { dueAt } from '../domain/model.js';
/** ローカル期限と、取り込んだOutlook予定（outlook-import.js）を共通CalendarEventとして表示します。 */
export function calendarEvents(items, externalEvents = []) {
  return [...items.filter(item => item.dueDate && !item.archived).map(item => ({ id: item.id, itemId: item.id, title: item.title, date: item.dueDate, time: item.dueTime, type: item.type, source: 'local', startsAt: dueAt(item) })), ...externalEvents];
}
