import { describe, it, expect } from 'vitest';
import {
  displayWidth,
  padEndWidth,
  truncateWidth,
  renderMatrixPage,
} from '../../src/notify/telegram.js';

const RUN = { id: 'r1', name: 'Run X', status: 'partial' };

function makeData({ accounts, projects, statuses = {} }) {
  const cells = new Map();
  let ai = 0;
  for (const acc of accounts) {
    let pi = 0;
    for (const proj of projects) {
      const key = `${acc.id}|${proj}`;
      if (Object.prototype.hasOwnProperty.call(statuses, key)) {
        cells.set(`${ai}|${pi}`, statuses[key]);
      }
      pi += 1;
    }
    ai += 1;
  }
  const counts = { success: 0, failed: 0, pending: 0, running: 0, queued: 0 };
  for (const status of cells.values()) counts[status] += 1;
  return {
    run: RUN,
    accounts: accounts.map((a) => ({ ...a })),
    projects,
    cells,
    tasks: new Map(),
    counts,
  };
}

describe('ширина строк и обрезка (матрица Telegram)', () => {
  it('эмодзи занимает 2 колонки, латиница — 1', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('✅')).toBe(2);
    expect(displayWidth('❌')).toBe(2);
    expect(displayWidth('a✅b')).toBe(4);
  });

  it('padEndWidth выравнивает по видимой ширине', () => {
    expect(padEndWidth('✅', 4)).toBe('✅  ');
    expect(padEndWidth('ab', 4)).toBe('ab  ');
    expect(padEndWidth('abcd', 4)).toBe('abcd');
  });

  it('truncateWidth режет по ширине и добавляет многоточие', () => {
    expect(truncateWidth('abcdef', 4)).toBe('abc…');
    expect(truncateWidth('ab', 4)).toBe('ab');
    expect(displayWidth(truncateWidth('✅✅✅✅', 4))).toBeLessThanOrEqual(4);
  });
});

describe('renderMatrixPage: клетка — это кнопка', () => {
  const accounts = [
    { id: 'p1', number: 1, name: 'auto_001' },
    { id: 'p2', number: 2, name: 'auto_002' },
  ];

  it('сетка из кнопок: № аккаунта + по одной кнопке на проект, без текстовой таблицы', () => {
    const projects = ['projA', 'projB'];
    const statuses = {};
    for (const acc of accounts) for (const proj of projects) statuses[`${acc.id}|${proj}`] = 'success';
    const page = renderMatrixPage(makeData({ accounts, projects, statuses }), 0, 0);

    expect(page.text).not.toContain('```');
    const gridRows = page.keyboard.slice(0, 2);
    expect(gridRows[0][0].text).toBe('01');
    expect(gridRows[0][1].text).toBe('✅');
    expect(gridRows[0][1].callback_data).toBe(`mxcell:${RUN.id}:0:0`);
    expect(gridRows[0][2].callback_data).toBe(`mxcell:${RUN.id}:1:0`);
    expect(gridRows[1][0].callback_data).toBe(`mxacc:${RUN.id}:1`);
    // в строке не больше 8 кнопок (№ + 7 проектов)
    for (const row of page.keyboard) expect(row.length).toBeLessThanOrEqual(8);
  });

  it('имена проектов есть в легенде — иначе кнопки нечитаемы', () => {
    const projects = Array.from({ length: 9 }, (_, i) => `project-${i}`);
    const statuses = {};
    for (const acc of accounts) for (const proj of projects) statuses[`${acc.id}|${proj}`] = 'pending';
    const page = renderMatrixPage(makeData({ accounts, projects, statuses }), 0, 0);

    expect(page.text).toContain('Проекты: 1. project… · 2. project…');
    expect(page.text).toMatch(/Проекты 1-7\/9/);
    expect(page.text).toMatch(/Акк\. 1-2\/2/);
    expect(page.text).toContain('Нажмите на ячейку');
  });

  it('не больше 8 колонок: 7 проектов на странице, остальные листаются', () => {
    const projects = Array.from({ length: 12 }, (_, i) => `proj${i}`);
    const statuses = {};
    for (const acc of accounts) for (const proj of projects) statuses[`${acc.id}|${proj}`] = 'failed';
    const page = renderMatrixPage(makeData({ accounts, projects, statuses }), 0, 0);

    expect(page.keyboard[0]).toHaveLength(8); // № + 7 проектов
    const next = page.keyboard.flat().find((b) => b.text.includes('Проекты ▶'));
    expect(next.callback_data).toBe(`mx:${RUN.id}:5:0`); // последняя полная страница
    // проект с индексом 7 на этой странице не рисуется
    expect(page.keyboard.some((row) => row.some((b) => b.callback_data === `mxcell:${RUN.id}:7:0`))).toBe(false);
  });

  it('сдвиг проектов показывает хвост списка и клампится границей', () => {
    const projects = Array.from({ length: 12 }, (_, i) => `proj${i}`);
    const statuses = {};
    for (const acc of accounts) for (const proj of projects) statuses[`${acc.id}|${proj}`] = 'success';
    const page = renderMatrixPage(makeData({ accounts, projects, statuses }), 7, 0);

    expect(page.text).toMatch(/Проекты 6-12\/12/);
    expect(page.text).toContain('12. proj11');
    expect(page.keyboard.some((row) => row.some((b) => b.callback_data === `mxcell:${RUN.id}:11:0`))).toBe(true);
    expect(page.keyboard.some((row) => row.some((b) => b.callback_data === `mxcell:${RUN.id}:0:0`))).toBe(false);
  });

  it('10 аккаунтов на странице; кнопки аккаунтов листаются', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, number: i + 1, name: `auto_${i}` }));
    const projects = ['projA'];
    const statuses = {};
    for (const acc of many) statuses[`${acc.id}|projA`] = 'pending';
    const page = renderMatrixPage(makeData({ accounts: many, projects, statuses }), 0, 0);

    const gridRows = page.keyboard.filter((row) => row[0].callback_data.startsWith('mxacc:'));
    expect(gridRows).toHaveLength(10);
    expect(gridRows[9][0].callback_data).toBe(`mxacc:${RUN.id}:9`);
    const flat = page.keyboard.flat();
    expect(flat.some((b) => b.text.includes('Аккаунты ⬇'))).toBe(true);
    // на первой странице «вверх» тоже видна (нажатие ничего не делает)
    expect(flat.some((b) => b.text.includes('⬆ Аккаунты'))).toBe(true);
    expect(page.text).toMatch(/Акк\. 1-10\/30/);
  });

  it('отсутствующая пара аккаунт×проект отличается от «ожидает»', () => {
    const page = renderMatrixPage(
      makeData({ accounts, projects: ['projA', 'projB'], statuses: { 'p1|projA': 'success' } }),
      0,
      0
    );
    const labels = page.keyboard.flat().map((b) => b.text);
    expect(labels).toContain('✅');
    expect(labels).toContain('⚫');
    expect(page.text).toContain('⚫ Не выбрано');
    expect(page.text).toContain('⏳ Ожидает');
  });

  it('сдвиг за пределы клампится, текст валиден', () => {
    const projects = ['projA'];
    const statuses = { 'p1|projA': 'success' };
    const page = renderMatrixPage(makeData({ accounts, projects, statuses }), 999, 999);
    expect(page.projStart).toBe(0);
    expect(page.accStart).toBe(0);
    expect(page.accEnd).toBe(2);
    expect(page.text.length).toBeLessThanOrEqual(4096);
  });

  it('пустая матрица не падает: нет сетки, но есть действия и «Назад»', () => {
    const page = renderMatrixPage(makeData({ accounts: [], projects: [], statuses: {} }), 0, 0);
    expect(page.text).toContain('Аккаунтов: 0');
    const flat = page.keyboard.flat();
    expect(flat.some((b) => b.callback_data === 'menuback')).toBe(true);
    expect(flat.some((b) => b.callback_data.startsWith('retry:'))).toBe(true);
    expect(flat.some((b) => b.callback_data.startsWith('dup:'))).toBe(true);
  });
});
