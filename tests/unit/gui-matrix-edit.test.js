import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildLocalMatrixMap, getCellKey } from '../../gui/src/renderer/utils/matrix-edit.js';

/**
 * ТЗ-14 шаг 3: предзаполнение матрицы из расписания и из ранса.
 */

const matrixSrc = readFileSync(
  new URL('../../gui/src/renderer/views/AutomationMatrix.vue', import.meta.url),
  'utf8'
);
const schedulerSrc = readFileSync(
  new URL('../../gui/src/renderer/views/AutomationScheduler.vue', import.meta.url),
  'utf8'
);
const runsSrc = readFileSync(
  new URL('../../gui/src/renderer/views/AutomationRuns.vue', import.meta.url),
  'utf8'
);

describe('buildLocalMatrixMap — локальная карта из tasks[]', () => {
  const projects = [{ name: 'concrete' }, { name: 'allscale' }];
  const profiles = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }];

  it('пары шаблона отмечены, остальные ячейки сняты', () => {
    const map = buildLocalMatrixMap(
      [{ project_name: 'concrete', profile_id: 'p1' }],
      projects,
      profiles
    );
    expect(map[getCellKey('p1', 'concrete')]).toBe(true);
    expect(map[getCellKey('p2', 'concrete')]).toBe(false);
    expect(map[getCellKey('p1', 'allscale')]).toBe(false);
    expect(map[getCellKey('p3', 'allscale')]).toBe(false);
    // полная карта: активные проекты × профили
    expect(Object.keys(map).length).toBe(projects.length * profiles.length);
  });

  it('игнорирует задачи неактивных/неизвестных проектов и профилей', () => {
    const map = buildLocalMatrixMap(
      [
        { project_name: 'inactive_proj', profile_id: 'p1' },
        { project_name: 'concrete', profile_id: 'ghost' },
      ],
      projects,
      profiles
    );
    expect(Object.values(map).every(v => v === false)).toBe(true);
    expect(getCellKey('ghost', 'concrete') in map).toBe(false);
  });

  it('устойчив к пустому/отсутствующему tasks', () => {
    const map = buildLocalMatrixMap(undefined, projects, profiles);
    expect(Object.values(map).every(v => v === false)).toBe(true);
    expect(Object.keys(map).length).toBe(6);
  });

  it('формат ключа — profileId::projectName (совпадает с матрицей)', () => {
    expect(getCellKey('p1', 'concrete')).toBe('p1::concrete');
    const map = buildLocalMatrixMap([], [{ name: 'c' }], [{ id: 'x' }]);
    expect(Object.keys(map)).toEqual(['x::c']);
  });
});

describe('GUI: точки входа в режим редактирования', () => {
  it('расписание: кнопка «Редактировать задачи» ведёт в матрицу с editSchedule', () => {
    expect(schedulerSrc).toContain('automation.editTasks');
    expect(schedulerSrc).toMatch(/query: \{ editSchedule: record\.id \}/);
  });

  it('ранс: кнопка Edit между Duplicate и Start, видна для любого статуса', () => {
    expect(runsSrc).toContain('handleEditTasks(run)');
    const dup = runsSrc.indexOf("openCloneModal(run, 'duplicate')");
    const edit = runsSrc.indexOf('handleEditTasks(run)');
    const start = runsSrc.indexOf("v-if=\"run.status === 'pending'\"");
    expect(dup).toBeGreaterThan(-1);
    expect(edit).toBeGreaterThan(dup);
    expect(edit).toBeLessThan(start);
    // без v-if — видна для любого статуса
    const editBtn = runsSrc.slice(runsSrc.lastIndexOf('<a-button', edit), edit);
    expect(editBtn).not.toContain('v-if=');
  });

  it('матрица: баннер режима + предвыбранное расписание + кнопка Отмена', () => {
    expect(matrixSrc).toContain('v-if="editMode"');
    expect(matrixSrc).toContain('automation.editingSchedule');
    expect(matrixSrc).toContain('automation.editingRun');
    expect(matrixSrc).toContain('handleUpdateSchedulePreselected');
    expect(matrixSrc).toContain('cancelEditMode');
    // в режиме расписания кнопка «Обновить расписание» показана в баннере
    const banner = matrixSrc.slice(matrixSrc.indexOf('v-if="editMode"'));
    expect(banner).toContain('automation.updateSchedule');
  });

  it('предзаполнение: schedule → template_run_id → GET /api/runs/:id, run → GET /api/runs/:id', () => {
    expect(matrixSrc).toContain('sched.template_run_id');
    expect(matrixSrc).toMatch(/client\.get\(`\/api\/runs\/\$\{sched\.template_run_id\}`\)/);
    expect(matrixSrc).toMatch(/client\.get\(`\/api\/runs\/\$\{target\.id\}`\)/);
    // карта строится чистой функцией, серверное состояние не смешивается
    expect(matrixSrc).toContain('buildLocalMatrixMap(tasks, activeProjects.value, store.profiles)');
    expect(matrixSrc).toContain('selectedCells.value = buildLocalMatrixMap');
  });

  it('ошибки предзаполнения: 404/не найдено → message + выход из режима', () => {
    expect(matrixSrc).toContain('automation.scheduleNotFound');
    expect(matrixSrc).toContain('automation.runNotFound');
    expect(matrixSrc).toContain('exitEditMode()');
  });

  it('409 от «Обновить расписание» → warning и остаёмся в режиме', () => {
    expect(matrixSrc).toMatch(/err\.response\?\.status === 409/);
    expect(matrixSrc).toContain('automation.scheduleProcessing');
    // ветка 409 не делает exitEditMode
    const idx = matrixSrc.indexOf('=== 409');
    const branch = matrixSrc.slice(idx, idx + 400);
    expect(branch).not.toContain('exitEditMode');
    expect(branch).not.toContain('router.push');
  });

  it('в режиме editRun «Создать run» шлёт pairs и не вызывает PUT /api/matrix', () => {
    const idx = matrixSrc.indexOf("editMode.value?.mode === 'run'");
    expect(idx).toBeGreaterThan(-1);
    const branch = matrixSrc.slice(idx, matrixSrc.indexOf('const entries = getEnabledEntries();'));
    expect(branch).toContain('pairs,');
    expect(branch).toContain('store.createRun(');
    expect(branch).not.toContain('updateMatrix');
  });
});
