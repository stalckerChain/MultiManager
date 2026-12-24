import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Шаг 2 ТЗ-14: производительность матрицы на 500 аккаунтов.
 *
 * ant-design-vue 4.2.6 не поддерживает `virtual` у a-table (в es/table и
 * es/vc-table нет virtual, rc-virtual-list отсутствует) — применяется
 * разрешённая TASK.md альтернатива: окно строк через пагинацию a-table.
 * Этот тест фиксирует выбранное поведение альтернативы.
 */
const src = readFileSync(
  new URL('../../gui/src/renderer/views/AutomationMatrix.vue', import.meta.url),
  'utf8'
);

describe('AutomationMatrix: альтернатива виртуализации — окно строк (пагинация)', () => {
  it('a-table пагинирован: :pagination="false" убран, включена пагинация', () => {
    expect(src).not.toContain(':pagination="false"');
    expect(src).toMatch(/:pagination="pagination"/);
    expect(src).toContain('@change="handleTableChange"');
  });

  it('pageSize сохраняется между сессиями через createPageSizeStore (ТЗ-19 шаг 7: 100/250/500/Все, default 500)', () => {
    expect(src).toContain("createPageSizeStore('multimanager.matrix.pageSize'");
    expect(src).toContain("allowed: MATRIX_PAGE_SIZES");
    expect(src).toContain("fallback: '500'");
    expect(src).toContain("const MATRIX_PAGE_SIZES = ['100', '250', '500', 'all']");
    // встроенный size-changer не умеет нечисловые значения → свой a-select
    expect(src).toContain('showSizeChanger: false');
    expect(src).toContain('<a-select-option value="all">');
    expect(src).not.toContain('showSizeChanger: true');
  });

  it('смена фильтра сбрасывает страницу на первую (нет пустой страницы)', () => {
    expect(src).toMatch(/watch\(appliedQuery, \(\) => \{\s*current\.value = 1;\s*\}\)/);
  });
});

describe('AutomationMatrix: debounce поиска и облегчённые ячейки', () => {
  it('поиск профиля дебаунсится ~250 мс и фильтрует по appliedQuery', () => {
    expect(src).toMatch(/setTimeout\(\(\) => \{\s*appliedQuery\.value = value;\s*\}, 250\)/);
    expect(src).toContain('if (!appliedQuery.value) return store.profiles;');
    // raw input value must not drive filtering directly
    expect(src).not.toContain('if (!searchQuery.value) return store.profiles;');
  });

  it('ячейки используют нативный input[type=checkbox], не a-checkbox', () => {
    expect(src).toContain('class="matrix-cell-check"');
    const bodyCell = src.slice(src.indexOf('#bodyCell'), src.indexOf('</a-table>'));
    expect(bodyCell).not.toContain('a-checkbox');
    // один a-checkbox на колонку в шапке остаётся (indeterminate не страдает)
    expect(src).toContain('getProjectSelectedState(column.projectName).indeterminate');
  });

  it('клик по ячейке по-прежнему идёт через handleCellClick (UX не меняем)', () => {
    expect(src).toContain('handleCellClick($event, record.id, column.projectName)');
    expect(src).toContain(':checked="isChecked(record.id, column.projectName)"');
    expect(src).toContain(':disabled="!isCellSelectable(record.id, column.projectName)"');
  });
});

describe('AutomationMatrix: горячие пути без Array.find на ячейку', () => {
  it('isChecked/allowed работают через кэши Set/Map', () => {
    expect(src).toContain('const allowedSets = computed');
    expect(src).toContain('const matrixEnabledKeys = computed');
    expect(src).toMatch(/return matrixEnabledKeys\.value\.has\(key\)/);
    // per-cell Array.find removed
    expect(src).not.toContain('store.matrix.find(');
    expect(src).not.toContain('getActiveProjects().find(');
    expect(src).not.toContain('getResolvedAllowedIds(');
  });

  it('поведение isChecked/selectedCells/shift-выделения сохранено', () => {
    expect(src).toContain('selectedCells.value[key] !== undefined');
    expect(src).toContain('function handleCellClick(');
    expect(src).toContain('event.shiftKey');
    expect(src).toContain('function getEnabledEntries(');
  });
});
