/**
 * ТЗ-14 шаг 3: предзаполнение матрицы в режиме редактирования задач
 * расписания/ранса. Чистые функции без зависимостей от Vue/сторов.
 */

export function getCellKey(profileId, projectName) {
  return `${profileId}::${projectName}`;
}

/**
 * Строит локальную карту ячеек из задач шаблона (tasks[]):
 * все ячейки активных проектов × профилей сброшены в false,
 * пары из tasks — отмечены true (только для активных проектов).
 *
 * В режиме редактирования эта карта полностью определяет isChecked:
 * серверное состояние матрицы не смешивается.
 *
 * @param {{project_name: string, profile_id: string}[]} tasks
 * @param {{name: string}[]} activeProjects — только активные проекты
 * @param {{id: string}[]} profiles
 * @returns {Record<string, boolean>}
 */
export function buildLocalMatrixMap(tasks, activeProjects, profiles) {
  const map = {};
  const activeNames = new Set(activeProjects.map(p => p.name));

  for (const proj of activeProjects) {
    for (const prof of profiles) {
      map[getCellKey(prof.id, proj.name)] = false;
    }
  }

  for (const task of tasks || []) {
    if (!task || !activeNames.has(task.project_name)) continue;
    const key = getCellKey(task.profile_id, task.project_name);
    if (key in map) map[key] = true;
  }

  return map;
}
