/**
 * Глобальный pacer стартов профилей (ТЗ-12 шаг 6): случайная задержка
 * N1..N2 секунд между стартами ЛЮБЫХ двух профилей в очереди executor'а
 * (все прогоны). Выключено (max=0) — поведение идентично прежнему.
 *
 * Чистая фабрика с инжектируемым временем/таймерами — unit-тестируется
 * без реальных таймеров. Executor использует экземпляр с реальными.
 */
function createStartPacer(opts = {}) {
  const now = opts.now || (() => Date.now());
  const setT = opts.setTimeout || setTimeout;
  const clearT = opts.clearTimeout || clearTimeout;
  let lastStartAt = 0;
  let nextDelayMs = 0;
  let timer = null;

  return {
    /** Сколько мс ждать перед следующим стартом (0 — можно стартовать). */
    waitMs(getRange) {
      const { max } = getRange();
      if (!(max > 0)) return 0;
      if (lastStartAt === 0) return 0;
      const elapsed = now() - lastStartAt;
      return Math.max(0, nextDelayMs - elapsed);
    },

    /** Фиксация старта: следующий старт не раньше случайной паузы N1..N2. */
    noteStart(getRange) {
      const { min, max } = getRange();
      lastStartAt = now();
      nextDelayMs = max > 0 ? (min + Math.random() * (max - min)) * 1000 : 0;
    },

    /** Один pending-timer на очередь; повторные вызовы игнорируются. */
    schedule(cb, ms) {
      if (timer) return;
      timer = setT(() => {
        timer = null;
        cb();
      }, ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },

    /** Сброс при очистке очереди/тестах: гасит timer и состояние. */
    reset() {
      if (timer) {
        clearT(timer);
        timer = null;
      }
      lastStartAt = 0;
      nextDelayMs = 0;
    },

    hasTimer() {
      return timer !== null;
    },
  };
}

module.exports = { createStartPacer };
