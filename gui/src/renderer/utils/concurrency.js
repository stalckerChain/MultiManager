/**
 * Ограниченный параллелизм (ТЗ-11 шаг 3): одновременно выполняется не более
 * `limit` задач; ошибка одной задачи не прерывает остальные (результат —
 * { status: 'fulfilled', value } | { status: 'rejected', reason }).
 * Порядок результатов соответствует порядку items.
 */
export async function mapLimitSettled(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  // Взятие индекса — один синхронный блок, атомарный в рамках тика event loop.
  const takeIndex = () => {
    const i = index;
    index = i + 1;
    return i;
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = takeIndex();
      if (i >= items.length) break;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i], i) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}
