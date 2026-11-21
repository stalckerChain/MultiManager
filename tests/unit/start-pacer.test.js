import { describe, it, expect, vi, afterEach } from 'vitest';
import { createStartPacer } from '../../src/executor/start-pacer.js';

// Фейковые часы и таймеры: полный контроль над временем без реальных пауз.
function makeFakeClock() {
  let now = 1000000;
  const timers = new Map();
  let nextId = 1;
  return {
    now: () => now,
    advance(ms) {
      const target = now + ms;
      // Срабатывание таймеров в порядке времени
      for (;;) {
        let earliest = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = { id, ...t };
        }
        if (!earliest) break;
        now = earliest.at;
        timers.delete(earliest.id);
        earliest.cb();
      }
      now = target;
    },
    setTimeout(cb, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, cb });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pending: () => timers.size,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('start pacer (ТЗ-12 шаг 6)', () => {
  it('выключено (max=0) — ожидания нет', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    const range = () => ({ min: 0, max: 0 });
    expect(pacer.waitMs(range)).toBe(0);
    pacer.noteStart(range);
    expect(pacer.waitMs(range)).toBe(0);
  });

  it('первый старт без ожидания, следующий — через случайную паузу N1..N2', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    const range = () => ({ min: 5, max: 15 });
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // пауза = 10с
    expect(pacer.waitMs(range)).toBe(0);
    pacer.noteStart(range);
    expect(pacer.waitMs(range)).toBe(10000);
    clock.advance(4000);
    expect(pacer.waitMs(range)).toBe(6000);
    clock.advance(6000);
    expect(pacer.waitMs(range)).toBe(0);
  });

  it('пауза всегда в диапазоне [min, max] при разных random', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    const range = () => ({ min: 2, max: 8 });
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      vi.spyOn(Math, 'random').mockReturnValue(r);
      pacer.noteStart(range);
      const wait = pacer.waitMs(range);
      expect(wait).toBeGreaterThanOrEqual(2000);
      expect(wait).toBeLessThanOrEqual(8000);
      clock.advance(8000);
    }
  });

  it('schedule: один pending-timer, callback после ожидания, повторный вызов игнорируется', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    let fired = 0;
    pacer.schedule(() => { fired += 1; }, 5000);
    pacer.schedule(() => { fired += 1; }, 5000);
    expect(clock.pending()).toBe(1);
    clock.advance(4999);
    expect(fired).toBe(0);
    clock.advance(1);
    expect(fired).toBe(1);
    expect(pacer.hasTimer()).toBe(false);
  });

  it('reset гасит timer и состояние', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    const range = () => ({ min: 5, max: 5 });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    pacer.noteStart(range);
    let fired = 0;
    pacer.schedule(() => { fired += 1; }, 5000);
    pacer.reset();
    expect(clock.pending()).toBe(0);
    expect(pacer.waitMs(range)).toBe(0);
    clock.advance(10000);
    expect(fired).toBe(0);
  });

  it('смена диапазона на 0/0 выключает ожидание сразу', () => {
    const clock = makeFakeClock();
    const pacer = createStartPacer(clock);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    pacer.noteStart(() => ({ min: 10, max: 20 }));
    expect(pacer.waitMs(() => ({ min: 10, max: 20 }))).toBe(15000);
    expect(pacer.waitMs(() => ({ min: 0, max: 0 }))).toBe(0);
  });
});

describe('executor integration (source-level)', () => {
  it('processQueue уважает pacer, noteStart при старте, reset при очистке', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/executor/index.js'), 'utf8');
    expect(src).toContain('startPacer.waitMs(getStartDelayRange)');
    expect(src).toContain('startPacer.schedule(processQueue, paceWait)');
    expect(src).toContain('startPacer.noteStart(getStartDelayRange)');
    expect(src).toContain('startPacer.reset()');
    expect(src).toContain("require('./start-pacer')");
  });
});
