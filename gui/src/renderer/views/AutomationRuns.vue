<template>
  <div>
    <div class="flex items-center justify-between mb-4">
      <h1 class="text-xl font-bold">{{ t('automation.runsTitle') }}</h1>
      <a-button @click="refresh">
        <ReloadOutlined />
      </a-button>
    </div>

    <div v-if="store.runs.length === 0 && !store.loading" class="text-center py-16 text-slate-400">
      {{ t('automation.runsEmpty') }}
    </div>

    <div v-else class="space-y-3">
      <div
        v-for="run in store.runs"
        :key="run.id"
        class="bg-slate-800 rounded-lg border border-slate-700 overflow-hidden"
      >
        <div
          class="flex items-center gap-4 px-4 py-3 cursor-pointer hover:bg-slate-750 transition-colors"
          @click="toggleExpand(run.id)"
        >
          <div class="flex-1 min-w-0">
            <div class="font-medium truncate">{{ run.name || run.id }}</div>
            <div class="text-xs text-slate-400 mt-0.5">
              {{ formatDate(run.created_at) }}
              <template v-if="durationText(run)">
                <span class="ml-2 text-slate-500">·</span>
                <span>{{ t('automation.duration') }}: {{ durationText(run) }}</span>
              </template>
            </div>
          </div>
          <div class="flex items-center gap-3">
            <a-tag :color="statusColor(run.status)">
              {{ t(`automation.status.${run.status}`) }}
            </a-tag>
            <div class="text-sm text-slate-300 whitespace-nowrap">
              {{ run.completed_tasks || 0 }}/{{ run.total_tasks || 0 }}
            </div>
            <a-progress
              type="circle"
              :percent="progressPercent(run)"
              :size="32"
              :stroke-color="progressColor(run)"
              :show-info="false"
            />
          </div>
          <div class="flex items-center gap-2 ml-2">
            <a-button
              size="small"
              @click.stop="openCloneModal(run, 'retry')"
            >
              {{ t('automation.retry') }}
            </a-button>
            <a-button
              size="small"
              @click.stop="openCloneModal(run, 'duplicate')"
            >
              {{ t('automation.duplicate') }}
            </a-button>
            <a-button
              size="small"
              @click.stop="handleEditTasks(run)"
            >
              {{ t('automation.edit') }}
            </a-button>
            <a-button
              size="small"
              :loading="exportingId === run.id"
              @click.stop="handleExportReport(run)"
            >
              <DownloadOutlined /> {{ t('automation.exportReport') }}
            </a-button>
            <a-button
              v-if="run.status === 'pending'"
              size="small"
              type="primary"
              @click.stop="handleStart(run)"
            >
              {{ t('automation.start') }}
            </a-button>
            <a-button
              v-if="run.status === 'running'"
              size="small"
              danger
              @click.stop="handleCancel(run)"
            >
              {{ t('automation.stop') }}
            </a-button>
          </div>
        </div>

        <div v-if="expandedId === run.id" class="border-t border-slate-700 p-4">
          <div v-if="runTasks[run.id]">
            <div class="flex items-center gap-4 mb-3 text-xs text-slate-400">
              <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-slate-600 inline-block"></span> {{ t('automation.status.pending') }}</span>
              <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-blue-500 inline-block"></span> {{ t('automation.status.running') }}</span>
              <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-green-500 inline-block"></span> {{ t('automation.status.success') }}</span>
              <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-red-500 inline-block"></span> {{ t('automation.status.failed') }}</span>
              <span class="flex items-center gap-1"><span class="w-3 h-3 rounded bg-yellow-500 inline-block"></span> {{ t('automation.status.cancelled') }}</span>
            </div>
            <div class="max-h-[calc(100vh-300px)] overflow-auto">
              <table class="w-full text-xs border-collapse">
                <thead>
                  <tr>
                    <th class="text-left p-2 border border-slate-600 bg-slate-700 whitespace-nowrap sticky top-0 z-10">{{ t('automation.columns.profile') }}</th>
                    <th class="text-left p-2 border border-slate-600 bg-slate-700 whitespace-nowrap sticky top-0 z-10">{{ t('automation.columns.profileId') }}</th>
                    <th class="text-center p-2 border border-slate-600 bg-slate-700 whitespace-nowrap sticky top-0 z-10">{{ t('automation.columns.actions') }}</th>
                    <th
                      v-for="proj in expandedMatrix.projects"
                      :key="proj"
                      class="text-center p-2 border border-slate-600 bg-slate-700 whitespace-nowrap sticky top-0 z-10"
                    >
                      {{ proj }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                      v-for="(group, profileKey, index) in expandedMatrix.groups"
                      :key="profileKey"
                      :class="index % 5 === 0 ? 'striped-row' : ''"
                    >
                    <td class="p-2 border border-slate-600 font-medium whitespace-nowrap">{{ group.profileName }}</td>
                    <td class="p-2 border border-slate-600 text-xs text-slate-400 whitespace-nowrap">{{ group.profileId }}</td>
                    <td class="p-2 border border-slate-600 text-center whitespace-nowrap">
                      <a-button
                        size="small"
                        type="primary"
                        :loading="startingProfiles[group.profileId]"
                        @click.stop="handleStartProfile(run, group)"
                      >
                        {{ t('automation.startProfile') }}
                      </a-button>
                    </td>
                    <td
                      v-for="proj in expandedMatrix.projects"
                      :key="proj"
                      class="p-1 border border-slate-600 text-center"
                    >
                      <div
                        v-if="getTaskStatus(run.id, proj, profileKey)"
                        class="w-full h-full min-h-[24px] flex items-center justify-center"
                      >
                        <a-tooltip v-if="getTaskError(run.id, proj, profileKey)">
                          <template #title>
                            <span class="text-red-400">{{ shortTaskError(getTaskError(run.id, proj, profileKey)) }}</span>
                          </template>
                          <div
                            class="w-4 h-4 rounded cursor-pointer relative"
                            :class="cellColorClass(getTaskStatus(run.id, proj, profileKey))"
                            @click="openTaskError(run.id, proj, profileKey)"
                          >
                            <span class="absolute -top-1 -right-1 text-[8px] text-red-400 font-bold">!</span>
                          </div>
                        </a-tooltip>
                        <div
                          v-else
                          class="w-4 h-4 rounded cursor-pointer"
                          :class="cellColorClass(getTaskStatus(run.id, proj, profileKey))"
                          :title="getTaskStatus(run.id, proj, profileKey)"
                          @click="openTaskError(run.id, proj, profileKey)"
                        />
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div v-else class="text-center text-slate-500 py-4">
            <a-spin size="small" />
          </div>
        </div>
      </div>
    </div>

    <div v-if="store.runsTotal > store.runsPageSize" class="flex justify-end mt-3">
      <a-pagination
        :current="store.runsPage"
        :page-size="store.runsPageSize"
        :total="store.runsTotal"
        :page-size-options="['50', '100']"
        show-size-changer
        size="small"
        @change="handleRunsPageChange"
      />
    </div>

    <a-modal
      v-model:open="taskErrorOpen"
      :title="taskErrorInfo ? `${taskErrorInfo.projectName} × ${taskErrorInfo.profileName}` : ''"
      :footer="null"
      width="720px"
      :body-style="{ resize: 'both', overflow: 'auto', minWidth: '360px', minHeight: '220px' }"
    >
      <div v-if="taskErrorInfo" class="space-y-3">
        <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
          <span>{{ t('automation.taskError.status') }}: {{ taskErrorInfo.task.status }}</span>
          <span>{{ t('automation.taskError.attempts') }}: {{ taskErrorInfo.task.attempts ?? '—' }}</span>
          <span>{{ t('automation.taskError.started') }}: {{ taskErrorInfo.task.started_at || '—' }}</span>
          <span>{{ t('automation.taskError.completed') }}: {{ taskErrorInfo.task.completed_at || '—' }}</span>
        </div>
        <pre class="bg-slate-900 border border-slate-600 rounded p-3 text-xs text-red-400 whitespace-pre-wrap break-words max-h-[50vh] overflow-auto select-text">{{ taskErrorDisplay }}</pre>
        <div class="flex justify-end gap-2">
          <a-button :disabled="!taskErrorDisplay" @click="copyTaskError">{{ t('automation.taskError.copy') }}</a-button>
          <a-button type="primary" @click="openLog(taskErrorInfo.task.log_file_path)">{{ t('automation.taskError.openLog') }}</a-button>
        </div>
      </div>
    </a-modal>

    <a-modal
      v-model:open="showCloneModal"
      :title="cloneMode === 'retry' ? t('automation.retryTitle') : t('automation.duplicateTitle')"
      :confirm-loading="cloning"
      :ok-text="t('automation.create')"
      :cancel-text="t('automation.cancel')"
      @ok="handleCloneConfirm"
    >
      <a-form layout="vertical">
        <a-form-item :label="t('automation.runName')">
          <a-input v-model:value="cloneName" :placeholder="t('automation.runNamePlaceholder')" :maxlength="200" />
        </a-form-item>
        <a-form-item :label="t('automation.parallelLimit')">
          <a-input-number v-model:value="cloneLimit" :min="1" :max="50" class="w-full" />
        </a-form-item>
      </a-form>
    </a-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useTranslation } from 'i18next-vue';
import { message } from 'ant-design-vue';
import { ReloadOutlined, DownloadOutlined } from '@ant-design/icons-vue';
import { useAutomationStore } from '../stores/automation.js';
import { useBrowserStore } from '../stores/browser.js';
import client from '../api/client.js';
import { formatLocalDateTime, getTimestampMs } from '../utils/dateTime.js';
import { shortTaskError } from '../utils/task-error.js';
import { buildRunMatrix, cellKey } from '../utils/run-matrix.js';
import { createIntervalThrottle } from '../utils/refresh-throttle.js';
import { createPageSizeStore } from '../utils/page-size.js';

const { t } = useTranslation();
const store = useAutomationStore();
const browserStore = useBrowserStore();
const router = useRouter();

const expandedId = ref(null);
const runTasks = ref({});

// Кэш геометрии разворота (ТЗ-19 шаг 2): группировка, мапы ячеек и список
// проектов вычисляются один раз на изменение runTasks[expandedId], а не на
// каждый вызов из шаблона — раньше каждая ячейка строила группировку по
// всем задачам прогона, и стоимость кадра росла как ячейки × задачи.
const expandedMatrix = computed(() => buildRunMatrix(
  (expandedId.value && runTasks.value[expandedId.value]) || [],
));

const showCloneModal = ref(false);
const cloning = ref(false);
const cloneMode = ref('retry');
const cloneSourceRun = ref(null);
const cloneName = ref('');
const cloneLimit = ref(1);

function statusColor(status) {
  const map = {
    pending: 'default',
    running: 'processing',
    completed: 'success',
    partial: 'warning',
    cancelled: 'error',
  };
  return map[status] || 'default';
}

function progressPercent(run) {
  if (!run.total_tasks) return 0;
  return Math.round(((run.completed_tasks || 0) / run.total_tasks) * 100);
}

function progressColor(run) {
  if (run.status === 'running') return '#3b82f6';
  if (run.status === 'completed' && run.failed_tasks === 0) return '#22c55e';
  if (run.status === 'completed' || run.status === 'partial') return '#eab308';
  if (run.status === 'cancelled') return '#ef4444';
  return '#64748b';
}

function formatDate(dateStr) {
  return formatLocalDateTime(dateStr, '');
}

const nowMs = ref(Date.now());

function runDurationMs(run) {
  const start = getTimestampMs(run.started_at);
  if (start == null) return null;
  if (run.status === 'running') {
    return Math.max(0, nowMs.value - start);
  }
  if (run.status === 'completed' || run.status === 'partial' || run.status === 'cancelled') {
    const end = getTimestampMs(run.completed_at);
    if (end == null) return null;
    const d = end - start;
    return d >= 0 ? d : null;
  }
  return null;
}

function durationText(run) {
  const ms = runDurationMs(run);
  if (ms == null) return '';
  const totalSec = Math.floor(ms / 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

async function toggleExpand(runId) {
  if (expandedId.value === runId) {
    expandedId.value = null;
    return;
  }
  expandedId.value = runId;
  if (!runTasks.value[runId]) {
    try {
      const data = await store.fetchRun(runId);
      runTasks.value[runId] = data.tasks || [];
    } catch {
      runTasks.value[runId] = [];
    }
  }
}

function getTask(runId, projectName, profileKey) {
  if (runId !== expandedId.value) return null;
  return expandedMatrix.value.cellTasks.get(cellKey(profileKey, projectName)) || null;
}

function getTaskStatus(runId, projectName, profileKey) {
  const task = getTask(runId, projectName, profileKey);
  return task ? task.status : null;
}

function getTaskLog(runId, projectName, profileKey) {
  const task = getTask(runId, projectName, profileKey);
  return task ? task.log_file_path : null;
}

function getTaskError(runId, projectName, profileKey) {
  const task = getTask(runId, projectName, profileKey);
  return task ? task.error_message : null;
}

// Модалка ошибки задачи (ТЗ-11 шаг 2): клик по квадрату (ТЗ-14 шаг 4 —
// всегда, включая успешные задачи).
const taskErrorOpen = ref(false);
const taskErrorInfo = ref(null);

async function openTaskError(runId, projectName, profileKey) {
  const task = getTask(runId, projectName, profileKey);
  const group = expandedMatrix.value.groups[profileKey];
  if (!task || !group) return;
  taskErrorInfo.value = {
    task,
    profileName: group.profileName,
    projectName,
    logText: '',
    logMissing: false,
    logLoading: false,
  };
  taskErrorOpen.value = true;

  // Пустой error_message → подтянуть текст из лога задачи (ТЗ-14 шаг 4)
  if (!task.error_message) {
    taskErrorInfo.value.logLoading = true;
    try {
      const { data } = await client.get(`/api/runs/${runId}/tasks/${task.id}/log`);
      if (taskErrorInfo.value?.task.id === task.id) {
        taskErrorInfo.value = {
          ...taskErrorInfo.value,
          logLoading: false,
          logMissing: !!data.missing,
          logText: data.content || '',
        };
      }
    } catch (_e) {
      if (taskErrorInfo.value?.task.id === task.id) {
        taskErrorInfo.value = { ...taskErrorInfo.value, logLoading: false, logMissing: true };
      }
    }
  }
}

const taskErrorDisplay = computed(() => {
  const info = taskErrorInfo.value;
  if (!info) return '';
  if (info.task.error_message) return info.task.error_message;
  if (info.logLoading) return t('automation.taskError.loading');
  if (info.logMissing) return t('automation.taskError.logMissing');
  if (info.logText) return info.logText;
  return t('automation.taskError.noText');
});

async function copyTaskError() {
  const value = taskErrorDisplay.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    message.success(t('automation.taskError.copied'));
  } catch (_e) {
    message.error(t('automation.taskError.copyError'));
  }
}

function cellColorClass(status) {
  const map = {
    pending: 'bg-slate-600',
    queued: 'bg-slate-600',
    running: 'bg-blue-500',
    success: 'bg-green-500',
    failed: 'bg-red-500',
    cancelled: 'bg-yellow-500',
  };
  return map[status] || 'bg-slate-700';
}

async function openLog(logPath) {
  if (!logPath) return;
  try {
    await window.electronAPI?.openFile?.(logPath);
  } catch (err) {
    message.error(err.message || t('automation.openLogFailed'));
  }
}

// Запуск профиля из строки группы аккаунта (ТЗ-14 шаг 4): паттерн
// startProfile из Profiles.vue, без перехода на страницу профилей.
const startingProfiles = ref({});

async function handleStartProfile(run, group) {
  const profileId = group.profileId;
  if (startingProfiles.value[profileId]) return;
  startingProfiles.value[profileId] = true;
  try {
    await browserStore.start(profileId);
    message.success(t('automation.profileStarted', { name: group.profileName }));
  } catch (err) {
    const apiMsg = err.response?.data?.error;
    if (err.response?.status === 409) {
      // уже запущен — понятный warning из ответа API
      message.warning(apiMsg || t('automation.profileAlreadyRunning'));
    } else if (err.code === 'PRECONDITION_FAILED') {
      message.warning(apiMsg || err.message);
    } else {
      message.error(apiMsg || err.message);
    }
  } finally {
    startingProfiles.value[profileId] = false;
  }
}

// Экспорт отчёта прогона (ТЗ-14 шаг 4): один .txt через диалог Electron.
const exportingId = ref(null);

function sanitizeReportFileName(name) {
  return String(name == null ? '' : name)
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/[.\s]+$/g, '')
    .slice(0, 100)
    .trim() || 'run';
}

async function handleExportReport(run) {
  if (exportingId.value) return;
  exportingId.value = run.id;
  try {
    const { data } = await client.get(`/api/runs/${run.id}/export`, { responseType: 'text' });
    const fileName = `${sanitizeReportFileName(run.name)}.txt`;
    const result = await window.electronAPI?.exportSaveText?.(fileName, typeof data === 'string' ? data : String(data));
    if (result?.saved) message.success(t('automation.reportSaved', { path: result.path }));
  } catch (err) {
    message.error(err.response?.data?.error || err.message);
  } finally {
    exportingId.value = null;
  }
}

async function handleStart(run) {
  try {
    await store.startRun(run.id);
    message.success(t('automation.runStarted'));
    run.status = 'running';
  } catch (err) {
    message.error(err.message);
  }
}

function handleEditTasks(run) {
  router.push({ path: '/automation/matrix', query: { editRun: run.id } });
}

async function handleCancel(run) {
  try {
    await store.cancelRun(run.id);
    message.success(t('automation.runCancelled'));
    run.status = 'cancelled';
  } catch (err) {
    message.error(err.message);
  }
}

function buildDefaultRunName() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `Run ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function openCloneModal(run, mode) {
  cloneMode.value = mode;
  cloneSourceRun.value = run;
  cloneName.value = buildDefaultRunName();
  // Дефолт берём из Settings → Automation (default_retry_parallel_limit),
  // чтобы UI и серверный дефолт не расходились; поле можно поменять вручную.
  cloneLimit.value = Number.isInteger(store.retryParallelLimit) ? store.retryParallelLimit : 1;
  showCloneModal.value = true;
}

async function handleCloneConfirm() {
  const source = cloneSourceRun.value;
  if (!source) return;
  const trimmed = (cloneName.value || '').trim();
  const nameToSend = trimmed.length ? trimmed : buildDefaultRunName();
  const limitToSend = cloneLimit.value != null ? cloneLimit.value : 1;
  cloning.value = true;
  try {
    const payload = { name: nameToSend, parallel_limit: limitToSend };
    if (cloneMode.value === 'retry') {
      await store.retryRun(source.id, payload);
      message.success(t('automation.retrySuccess'));
    } else {
      await store.duplicateRun(source.id, payload);
      message.success(t('automation.duplicateSuccess'));
    }
    showCloneModal.value = false;
    await store.fetchRuns(1, store.runsPageSize, { replace: true });
  } catch (err) {
    const msg = err?.response?.data?.error || err.message || t('common.error');
    message.error(msg);
  } finally {
    cloning.value = false;
  }
}

async function refresh() {
  // ТЗ-19 шаг 7: обновляем текущую страницу, а не сбрасываем на первую.
  await store.fetchRuns(store.runsPage, store.runsPageSize, { replace: true });
}

// Пагинация списка прогонов (ТЗ-19 шаг 7): 50/100, выбор запоминается.
// Состояние страницы живёт в сторе — WS/таймер-обновления читают его же.
const runsPageSizeStore = createPageSizeStore('multimanager.runs.pageSize', {
  allowed: ['50', '100'],
  fallback: 50,
});

function handleRunsPageChange(page, size) {
  runsPageSizeStore.set(size);
  store.fetchRuns(page, size, { replace: true }).catch(() => {});
}

let refreshTimer = null;
let durationTimer = null;

function startAutoRefresh() {
  stopAutoRefresh();
  refreshTimer = setInterval(async () => {
    const hasRunning = store.runs.some(r => r.status === 'running');
    // runsError: после автоперезапуска core продолжаем опрос, пока список
    // не обновится успешно (TASK 1.13.1, баг 3).
    if (hasRunning || store.runsError) {
      await store.fetchRuns(store.runsPage, store.runsPageSize, { replace: true });
      if (expandedId.value) {
        try {
          const data = await store.fetchRun(expandedId.value);
          runTasks.value[expandedId.value] = data.tasks || [];
        } catch (_e) { /* ignore */ }
      }
    }
  }, 5000);
}

function stopAutoRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

// ТЗ-19 шаг 3: пачки run_task_update раскрытого прогона коалесцируются —
// fetchRun уходит не чаще раза в секунду (trailing), а не на каждое событие.
// Проверка expandedId — на момент выполнения: к моменту таймера прогон мог
// быть свёрнут, тогда fetch не нужен.
const runTasksRefresh = createIntervalThrottle(() => {
  const runId = expandedId.value;
  if (!runId) return;
  store.fetchRun(runId).then(data => {
    runTasks.value[runId] = data.tasks || [];
  }).catch(() => {});
}, 1000);

function handleRunTaskUpdate(e) {
  const msg = e.detail;
  if (msg && msg.run_id === expandedId.value) {
    runTasksRefresh.schedule();
  }
}

onMounted(() => {
  store.fetchRuns(1, runsPageSizeStore.get(), { replace: true });
  store.fetchRetryParallelLimit();
  startAutoRefresh();
  durationTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
  window.addEventListener('run-task-update', handleRunTaskUpdate);
});

onUnmounted(() => {
  stopAutoRefresh();
  runTasksRefresh.cancel();
  if (durationTimer) {
    clearInterval(durationTimer);
    durationTimer = null;
  }
  window.removeEventListener('run-task-update', handleRunTaskUpdate);
});
</script>
