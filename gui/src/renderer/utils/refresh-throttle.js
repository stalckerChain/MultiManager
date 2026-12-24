// Коалесцирование обновлений (ТЗ-19 шаг 3): пачки WS-событий
// (run_task_update — 2-3 на задачу × N потоков) не должны порождать fetch
// на каждое событие. Первое событие открывает окно длиной intervalMs,
// события внутри окна схлопываются, после окна вызов гарантированно
// выполняется (trailing) — данные не теряются, частота ≤ 1/intervalMs.

export function createIntervalThrottle(fn, intervalMs) {
  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, intervalMs);
  }
  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
  return { schedule, cancel };
}
