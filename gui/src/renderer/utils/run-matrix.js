// Геометрия разворота прогона (ТЗ-19 шаг 2): один проход по задачам →
// группы по профилям, мапа ячеек (профиль × проект) и список проектов.
// Чистая функция: вычисляется один раз на изменение задач (computed в
// AutomationRuns), а не на каждый вызов из шаблона — иначе стоимость
// кадра растёт как ячейки × задачи.

// НUL-сепаратор не встречается в id/именах — коллизии ключей нет.
export function cellKey(profileKey, projectName) {
  return `${profileKey}\u0000${projectName}`;
}

export function buildRunMatrix(tasks) {
  const groups = {};
  const cellTasks = new Map(); // cellKey → task
  const projects = [];
  const seenProjects = new Set();
  for (const task of tasks || []) {
    const profileKey = task.profile_id;
    let group = groups[profileKey];
    if (!group) {
      group = { profileName: task.profile_name || task.profile_id, profileId: task.profile_id, tasks: [] };
      groups[profileKey] = group;
    }
    group.tasks.push(task);
    cellTasks.set(cellKey(profileKey, task.project_name), task);
    if (!seenProjects.has(task.project_name)) {
      seenProjects.add(task.project_name);
      projects.push(task.project_name);
    }
  }
  return { groups, cellTasks, projects };
}
