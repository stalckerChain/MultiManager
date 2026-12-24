import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createIntervalThrottle } from '../../gui/src/renderer/utils/refresh-throttle.js';

describe('ТЗ-19 шаг 3: createIntervalThrottle — коалесцирование обновлений', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('пачка событий за окно → ровно один вызов после окна (trailing)', () => {
    const fn = vi.fn();
    const t = createIntervalThrottle(fn, 1000);

    for (let i = 0; i < 50; i++) t.schedule();
    expect(fn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('повторные события внутри окна не продлевают его', () => {
    const fn = vi.fn();
    const t = createIntervalThrottle(fn, 1000);

    t.schedule();
    vi.advanceTimersByTime(900);
    t.schedule(); // внутри окна — не сдвигает
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('окно после срабатывания открывается заново', () => {
    const fn = vi.fn();
    const t = createIntervalThrottle(fn, 1000);

    t.schedule();
    vi.advanceTimersByTime(1000);
    t.schedule();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('cancel() отменяет отложенный вызов', () => {
    const fn = vi.fn();
    const t = createIntervalThrottle(fn, 1000);

    t.schedule();
    t.cancel();
    vi.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();

    // после cancel окно открывается заново
    t.schedule();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('schedule без активного окна — no-op, пока таймер жив', () => {
    const fn = vi.fn();
    const t = createIntervalThrottle(fn, 1000);

    t.schedule();
    t.schedule();
    t.schedule();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('ТЗ-19 шаг 3: источники — WS и Runs используют троттлинг', () => {
  const wsSrc = readFileSync(
    new URL('../../gui/src/renderer/composables/useWebSocket.js', import.meta.url), 'utf-8'
  );
  const runsSrc = readFileSync(
    new URL('../../gui/src/renderer/views/AutomationRuns.vue', import.meta.url), 'utf-8'
  );

  it('useWebSocket: run_task_update планирует fetchRuns через троттлер', () => {
    expect(wsSrc).toContain('runsRefresh.schedule()');
    expect(wsSrc).not.toMatch(/case 'run_task_update'[\s\S]{0,200}fetchRuns\(1, 50\)/);
  });

  it('AutomationRuns: событие run-task-update идёт через троттлер с cancel на unmount', () => {
    expect(runsSrc).toContain('runTasksRefresh.schedule()');
    expect(runsSrc).toContain('runTasksRefresh.cancel()');
  });
});
