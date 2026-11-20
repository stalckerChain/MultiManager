import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

const mc = require('../../src/api/multi-control.js');

const W = (profileId, x, y, width = 960, height = 520) => ({ profileId, x, y, width, height });

describe('chooseSuccessor (ТЗ-11 шаг 6)', () => {
  // Плитка 2x2: master сверху-слева.
  const grid = [W('tl', 0, 0), W('tr', 960, 0), W('bl', 0, 520), W('br', 960, 520)];
  const rectOf = (id) => {
    const w = grid.find((g) => g.profileId === id);
    return { x: w.x, y: w.y, width: w.width, height: w.height };
  };

  it('master сверху-слева → преемник справа в том же ряду', () => {
    const rest = grid.filter((w) => w.profileId !== 'tl');
    expect(mc.chooseSuccessor(rectOf('tl'), rest).profileId).toBe('tr');
  });

  it('master сверху-справа → следующий ряд ниже, самое левое окно', () => {
    const rest = grid.filter((w) => w.profileId !== 'tr');
    expect(mc.chooseSuccessor(rectOf('tr'), rest).profileId).toBe('bl');
  });

  it('master снизу-справа → fallback самое верхнее-левое из оставшихся', () => {
    const rest = grid.filter((w) => w.profileId !== 'br');
    expect(mc.chooseSuccessor(rectOf('br'), rest).profileId).toBe('tl');
  });

  it('master снизу-слева → справа в том же ряду', () => {
    const rest = grid.filter((w) => w.profileId !== 'bl');
    expect(mc.chooseSuccessor(rectOf('bl'), rest).profileId).toBe('br');
  });

  it('без rect master → самое верхнее-левое окно', () => {
    expect(mc.chooseSuccessor(null, [W('b', 500, 400), W('a', 100, 100), W('c', 50, 300)]).profileId).toBe('a');
  });

  it('каскад: ближайшее окно правее (пересечение по вертикали)', () => {
    const master = { x: 100, y: 100, width: 1200, height: 800 };
    const rest = [W('next', 130, 130, 1200, 800), W('far', 160, 160, 1200, 800)];
    expect(mc.chooseSuccessor(master, rest).profileId).toBe('next');
  });

  it('пустой список окон → null', () => {
    expect(mc.chooseSuccessor({ x: 0, y: 0, width: 100, height: 100 }, [])).toBeNull();
    expect(mc.chooseSuccessor(null, [])).toBeNull();
  });

  it('окна только слева/сверху → fallback верхнее-левое', () => {
    const master = { x: 960, y: 520, width: 960, height: 520 };
    const rest = [W('left', 0, 520), W('top', 960, 0)];
    // 'left' в том же ряду, но слева; 'top' выше и не пересекается по вертикали?
    // top: y=0..520, master y=520..1040 — пересечения нет (граничны), ниже никого → fallback
    expect(mc.chooseSuccessor(master, rest).profileId).toBe('top');
  });
});

describe('planPromotion (ТЗ-11 шаг 6)', () => {
  it('нет slave → stop', () => {
    expect(mc.planPromotion([], null, [])).toEqual({ action: 'stop' });
  });

  it('выбирает преемника по геометрии и исключает его из remaining', () => {
    const rect = { x: 0, y: 0, width: 960, height: 520 };
    const candidates = [W('s2', 960, 0), W('s3', 0, 520)];
    const plan = mc.planPromotion(['s1', 's2', 's3'], rect, candidates);
    // s1 окна нет (не в кандидатах) — преемник s2 (справа)
    expect(plan.action).toBe('promote');
    expect(plan.successorId).toBe('s2');
    expect(plan.remaining).toEqual(['s1', 's3']);
  });

  it('без геометрии (нет кандидатов) → первый slave', () => {
    const plan = mc.planPromotion(['s1', 's2'], { x: 0, y: 0, width: 100, height: 100 }, []);
    expect(plan.action).toBe('promote');
    expect(plan.successorId).toBe('s1');
    expect(plan.remaining).toEqual(['s2']);
  });

  it('без rect master → верхнее-левое окно', () => {
    const candidates = [W('s2', 500, 400), W('s1', 10, 10)];
    const plan = mc.planPromotion(['s2', 's1'], null, candidates);
    expect(plan.successorId).toBe('s1');
  });
});

describe('master promotion — source-level invariants (ТЗ-11 шаг 6)', () => {
  const browserSrc = readFileSync(new URL('../../src/api/browser.js', import.meta.url), 'utf-8');
  const mcSrc = readFileSync(new URL('../../src/api/multi-control.js', import.meta.url), 'utf-8');
  const wsSrc = readFileSync(new URL('../../gui/src/renderer/composables/useWebSocket.js', import.meta.url), 'utf-8');

  it('browser.js уведомляет обработчиков при смерти процесса и при stopProfile', () => {
    expect(browserSrc).toContain('function onProfileStopped');
    expect(browserSrc).toContain('module.exports.onProfileStopped = onProfileStopped');
    const cleanupStart = browserSrc.indexOf('function cleanupProfile');
    const cleanupEnd = browserSrc.indexOf('function startHealthCheck');
    expect(browserSrc.slice(cleanupStart, cleanupEnd)).toContain('notifyProfileStopped(profileId)');
    const stopStart = browserSrc.indexOf('async function stopProfile');
    const stopEnd = browserSrc.indexOf("router.post('/:id/stop'", stopStart);
    expect(browserSrc.slice(stopStart, stopEnd)).toContain('notifyProfileStopped(profileId)');
  });

  it('multi-control регистрирует обработчик только для смерти master', () => {
    expect(mcSrc).toContain('onProfileStopped((profileId) => {');
    expect(mcSrc).toContain('controller.active && controller.masterId === profileId');
  });

  it('promotion перезапускает sync и рассылает WS-событие', () => {
    expect(mcSrc).toContain('stopSyncInternal();');
    expect(mcSrc).toContain('await startSyncInternal(plan.successorId);');
    expect(mcSrc).toContain("type: 'multi_control_master_changed'");
    expect(mcSrc).toContain('promotionInProgress');
  });

  it('GUI обрабатывает WS-событие смены master', () => {
    expect(wsSrc).toContain("case 'multi_control_master_changed'");
    expect(wsSrc).toContain('syncStore.fetchStatus()');
  });
});
