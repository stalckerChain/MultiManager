/**
 * Краткий текст ошибки задачи для tooltip (ТЗ-11 шаг 2).
 * Первая непустая строка сообщения, обрезанная до limit символов;
 * если исходное сообщение длиннее или многострочное — добавляется «…».
 * Полный текст показывается в модальном окне по клику на клетку.
 */
export function shortTaskError(message, limit = 160) {
  if (typeof message !== 'string' || !message.trim()) return '';
  const full = message.trim();
  const firstLine = full.split(/\r?\n/)[0].trim();
  let short = firstLine.length > limit ? firstLine.slice(0, limit) : firstLine;
  if (short.length < full.length) short += '…';
  return short;
}
