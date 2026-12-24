import { describe, it, expect } from 'vitest';
import { buildRunMatrix, cellKey } from '../../gui/src/renderer/utils/run-matrix.js';

const TASK = (profileId, projectName, extra = {}) => ({
  profile_id: profileId,
  profile_name: `Name ${profileId}`,
  project_name: projectName,
  status: 'success',
  ...extra,
});

describe('ТЗ-19 шаг 2: buildRunMatrix — кэш геометрии разворота', () => {
  it('группирует задачи по профилям, сохраняя порядок и состав', () => {
    const matrix = buildRunMatrix([
      TASK('p1', 'projA'),
      TASK('p2', 'projA'),
      TASK('p1', 'projB'),
    ]);

    expect(Object.keys(matrix.groups)).toEqual(['p1', 'p2']);
    expect(matrix.groups.p1.tasks).toHaveLength(2);
    expect(matrix.groups.p2.profileName).toBe('Name p2');
    expect(matrix.groups.p1.tasks.map((t) => t.project_name)).toEqual(['projA', 'projB']);
  });

  it('мапа ячеек даёт задачу по профилю и проекту за один lookup', () => {
    const task = TASK('p1', 'projB', { status: 'failed', error_message: 'boom', log_file_path: 'C:\\l.log' });
    const matrix = buildRunMatrix([TASK('p1', 'projA'), task]);

    expect(matrix.cellTasks.get(cellKey('p1', 'projB'))).toBe(task);
    expect(matrix.cellTasks.get(cellKey('p1', 'projB')).status).toBe('failed');
    expect(matrix.cellTasks.get(cellKey('p9', 'projB'))).toBeUndefined();
  });

  it('список проектов — уникальные, в порядке первого встречания', () => {
    const matrix = buildRunMatrix([
      TASK('p1', 'beta'),
      TASK('p2', 'alpha'),
      TASK('p3', 'beta'),
      TASK('p4', 'gamma'),
    ]);

    expect(matrix.projects).toEqual(['beta', 'alpha', 'gamma']);
  });

  it('пустой/отсутствующий список задач — пустая матрица', () => {
    expect(buildRunMatrix([])).toEqual({ groups: {}, cellTasks: new Map(), projects: [] });
    expect(buildRunMatrix(null)).toEqual({ groups: {}, cellTasks: new Map(), projects: [] });
  });

  it('профиль без имени подставляет id (как прежний groupedTasks)', () => {
    const matrix = buildRunMatrix([{ profile_id: 'p7', project_name: 'projA', status: 'queued' }]);

    expect(matrix.groups.p7.profileName).toBe('p7');
  });
});
