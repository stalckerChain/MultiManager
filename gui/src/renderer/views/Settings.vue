<template>
  <div>
    <h1 class="text-xl font-bold mb-6">{{ t('settings.title') }}</h1>

    <a-tabs v-model:activeKey="activeTab">
      <a-tab-pane key="general" :tab="t('settings.tabs.general')">
        <a-card :title="t('settings.server')" class="mb-4 max-w-lg">
          <a-descriptions :column="1" bordered size="small">
            <a-descriptions-item :label="t('settings.port')">
              <span class="font-mono">{{ appStore.port }}</span>
            </a-descriptions-item>
            <a-descriptions-item :label="t('settings.token')">
              <div class="flex items-center gap-2">
                <span class="font-mono select-all">{{ showToken ? appStore.token : '••••••••' }}</span>
                <a-button size="small" type="text" @click="showToken = !showToken">
                  <EyeInvisibleOutlined v-if="showToken" />
                  <EyeOutlined v-else />
                </a-button>
                <a-button size="small" type="text" @click="copyToken">Copy</a-button>
                <a-button size="small" type="primary" danger :loading="regeneratingToken" @click="confirmRegenerateToken">
                  {{ t('settings.regenerateToken') }}
                </a-button>
              </div>
            </a-descriptions-item>
          </a-descriptions>
        </a-card>

        <a-card :title="t('settings.theme')" class="mb-4 max-w-lg">
          <a-radio-group v-model:value="theme" button-style="solid" @change="handleThemeChange">
            <a-radio-button value="dark">{{ t('settings.themes.dark') }}</a-radio-button>
            <a-radio-button value="light">{{ t('settings.themes.light') }}</a-radio-button>
            <a-radio-button value="system">{{ t('settings.themes.system') }}</a-radio-button>
          </a-radio-group>
        </a-card>

        <a-card :title="t('settings.language')" class="mb-4 max-w-lg">
          <a-radio-group v-model:value="language" button-style="solid" @change="handleLanguageChange">
            <a-radio-button value="en">English</a-radio-button>
            <a-radio-button value="ru">Русский</a-radio-button>
            <a-radio-button value="zh">中文</a-radio-button>
          </a-radio-group>
        </a-card>

        <a-card :title="t('settings.zoom')" class="mb-4 max-w-lg">
          <div class="flex items-center gap-4">
            <a-slider v-model:value="zoomPercent" :min="50" :max="200" :step="10" class="flex-1" @afterChange="applyZoomPercent" />
            <span class="font-mono w-12 text-right">{{ zoomPercent }}%</span>
            <a-button @click="resetZoom">{{ t('settings.zoomReset') }}</a-button>
          </div>
          <div class="text-xs opacity-60 mt-2">{{ t('settings.zoomHelp') }}</div>
        </a-card>
      </a-tab-pane>

      <a-tab-pane key="automation" :tab="t('settings.tabs.automation')">
        <a-card :title="t('settings.automation')" class="mb-4 max-w-lg">
          <a-form layout="vertical">
            <a-form-item :label="t('settings.stAuto0Path')">
              <div class="flex gap-2">
                <a-input v-model:value="automation.stAuto0Path" :placeholder="t('settings.stAuto0PathPlaceholder')" class="flex-1" />
                <a-button @click="browseStAuto0">
                  <FolderOpenOutlined />
                </a-button>
              </div>
            </a-form-item>
            <a-form-item :label="t('settings.pythonPath')">
              <div class="flex gap-2">
                <a-input v-model:value="automation.pythonPath" :placeholder="t('settings.pythonPathPlaceholder')" class="flex-1" />
                <a-button @click="browsePython">
                  <FolderOpenOutlined />
                </a-button>
              </div>
            </a-form-item>
            <a-form-item :label="t('settings.parallelLimit')" :help="t('settings.parallelLimitHelp')">
              <a-input-number v-model:value="automation.parallelLimit" :min="1" :max="20" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.proxyCheckParallel')" :help="t('settings.proxyCheckParallelHelp')">
              <a-input-number v-model:value="automation.proxyCheckParallel" :min="1" :max="10" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.browserStartParallel')" :help="t('settings.browserStartParallelHelp')">
              <a-input-number v-model:value="automation.browserStartParallel" :min="1" :max="10" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.taskStartDelay')" :help="t('settings.taskStartDelayHelp')">
              <div class="flex gap-2 items-center">
                <a-input-number v-model:value="automation.taskStartDelayMin" :min="0" :max="3600" class="flex-1" />
                <span>—</span>
                <a-input-number v-model:value="automation.taskStartDelayMax" :min="0" :max="3600" class="flex-1" />
                <span class="text-xs opacity-60">{{ t('settings.seconds') }}</span>
              </div>
            </a-form-item>
            <a-form-item :label="t('settings.defaultRunParallelLimit')" :help="t('settings.defaultRunParallelLimitHelp')">
              <a-input-number v-model:value="automation.defaultRunParallelLimit" :min="1" :max="20" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.defaultScheduleParallelLimit')" :help="t('settings.defaultScheduleParallelLimitHelp')">
              <a-input-number v-model:value="automation.defaultScheduleParallelLimit" :min="1" :max="20" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.defaultScheduleMaxAttempts')" :help="t('settings.defaultScheduleMaxAttemptsHelp')">
              <a-input-number v-model:value="automation.defaultScheduleMaxAttempts" :min="1" :max="5" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.defaultRetryParallelLimit')" :help="t('settings.defaultRetryParallelLimitHelp')">
              <a-input-number v-model:value="automation.defaultRetryParallelLimit" :min="1" :max="20" class="w-full" />
            </a-form-item>
            <a-form-item :label="t('settings.telegramEnabled')" :help="t('settings.telegramEnabledHelp')">
              <a-switch v-model:checked="automation.telegramEnabled" />
            </a-form-item>
            <a-form-item :label="t('settings.telegramToken')" :help="t('settings.telegramTokenHelp')">
              <a-input-password v-model:value="telegramToken" :placeholder="automation.telegramHasToken ? '••••••••' : t('settings.telegramTokenPlaceholder')" autocomplete="off" />
            </a-form-item>
            <a-form-item :label="t('settings.telegramChatIds')" :help="t('settings.telegramChatIdsHelp')">
              <a-input v-model:value="telegramChatIdsText" :placeholder="t('settings.telegramChatIdsPlaceholder')" />
            </a-form-item>
            <a-form-item v-if="automation.availableProjects && automation.availableProjects.length > 0" :label="t('settings.availableProjects')">
              <div class="flex flex-wrap gap-1 mb-2">
                <a-tag v-for="proj in automation.availableProjects" :key="proj">{{ proj }}</a-tag>
              </div>
            </a-form-item>
            <a-form-item v-if="projectList.length > 0" :label="t('settings.projectList')">
              <div class="border rounded max-h-64 overflow-y-auto">
                <div
                  v-for="proj in projectList"
                  :key="proj.name"
                  class="flex items-center justify-between px-3 py-2 border-b last:border-b-0 hover:bg-gray-50 dark:hover:bg-gray-800"
                >
                  <div class="flex items-center gap-2">
                    <a-checkbox :checked="proj.is_active === 1" @change="toggleProjectActive(proj)">
                      {{ proj.display_name || proj.name }}
                    </a-checkbox>
                    <a-tag v-if="proj.is_active === 1" color="green" size="small">active</a-tag>
                    <a-tag v-else color="default" size="small">inactive</a-tag>
                  </div>
                  <a-button type="text" danger size="small" @click="confirmDeleteProject(proj)">
                    <DeleteOutlined />
                  </a-button>
                </div>
              </div>
            </a-form-item>
            <div class="flex gap-2">
              <a-button type="primary" :loading="savingAutomation" @click="saveAutomationSettings">
                {{ t('settings.saveAutomation') }}
              </a-button>
              <a-button :loading="syncingProjects" @click="handleSyncProjects">
                {{ t('settings.syncProjects') }}
              </a-button>
            </div>
          </a-form>
        </a-card>
      </a-tab-pane>

      <a-tab-pane key="storage" :tab="t('settings.tabs.storage')">
        <a-card :title="t('settings.profilesDir')" class="mb-4 max-w-lg">
          <a-form layout="vertical">
            <a-form-item :label="t('settings.profilesDir')" :help="t('settings.profilesDirHelp')">
              <div class="flex gap-2">
                <a-input v-model:value="automation.profilesDir" :placeholder="automation.profilesDirDefault || ''" class="flex-1" />
                <a-button @click="browseProfilesDir">
                  <FolderOpenOutlined />
                </a-button>
                <a-button @click="resetProfilesDir">{{ t('settings.resetToDefault') }}</a-button>
              </div>
            </a-form-item>
            <a-button type="primary" :loading="savingAutomation" @click="saveProfilesDir">
              {{ t('settings.saveAutomation') }}
            </a-button>
          </a-form>
        </a-card>

        <a-card :title="t('settings.storage.maintenance')" class="mb-4 max-w-lg">
          <div class="flex flex-col gap-3">
            <div>
              <a-button @click="statsOpen = true">{{ t('settings.storage.stats') }}</a-button>
              <div class="text-xs opacity-60 mt-1">{{ t('settings.storage.statsHint') }}</div>
            </div>
            <div>
              <a-button danger @click="cleanOpen = true">{{ t('settings.storage.clean') }}</a-button>
              <div class="text-xs opacity-60 mt-1">{{ t('settings.storage.cleanHint') }}</div>
            </div>
            <div>
              <a-button danger @click="orphansOpen = true">{{ t('settings.storage.orphans') }}</a-button>
              <div class="text-xs opacity-60 mt-1">{{ t('settings.storage.orphansHintShort') }}</div>
            </div>
            <div>
              <a-button @click="backupsOpen = true">{{ t('settings.storage.backups') }}</a-button>
              <div class="text-xs opacity-60 mt-1">{{ t('settings.storage.backupsHintShort') }}</div>
            </div>
          </div>
        </a-card>

        <StorageStatsModal v-model:open="statsOpen" />
        <CacheCleanModal v-model:open="cleanOpen" />
        <OrphanFoldersModal v-model:open="orphansOpen" />
        <BackupsModal v-model:open="backupsOpen" />
      </a-tab-pane>

      <a-tab-pane key="browser" :tab="t('settings.tabs.browser')">
        <a-card :title="t('settings.cloakbrowserPath')" class="mb-4 max-w-lg">
          <a-form layout="vertical">
            <a-form-item :label="t('settings.cloakbrowserPath')" :help="t('settings.cloakbrowserPathHelp')">
              <div class="flex gap-2">
                <a-input v-model:value="automation.cloakbrowserPath" :placeholder="automation.cloakbrowserPathDetected || t('settings.cloakbrowserPathPlaceholder')" class="flex-1" />
                <a-button @click="browseCloakbrowser">
                  <FolderOpenOutlined />
                </a-button>
                <a-button @click="resetCloakbrowserPath">{{ t('settings.resetToDefault') }}</a-button>
              </div>
            </a-form-item>
            <a-button type="primary" :loading="savingAutomation" @click="saveCloakbrowserPath">
              {{ t('settings.saveAutomation') }}
            </a-button>
          </a-form>
        </a-card>

        <a-card :title="t('settings.browserDiagnostics')" class="mb-4 max-w-lg">
          <div v-if="diagnostics" class="text-sm flex flex-col gap-2 mb-3">
            <div class="flex items-center gap-2">
              <span class="w-28">CloakBrowser</span>
              <a-tag :color="diagnostics.browser.installed ? 'green' : 'red'">
                {{ diagnostics.browser.installed ? t('settings.installed') : t('settings.notInstalled') }}
              </a-tag>
              <span v-if="diagnostics.browser.version" class="font-mono text-xs">{{ diagnostics.browser.version }}</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-28">CLI</span>
              <a-tag :color="diagnostics.cli.found ? 'green' : 'red'">
                {{ diagnostics.cli.found ? t('settings.found') : t('settings.notFound') }}
              </a-tag>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-28">Node.js</span>
              <a-tag :color="diagnostics.node.installed ? 'green' : 'default'">
                {{ diagnostics.node.installed ? diagnostics.node.version : t('settings.notInstalled') }}
              </a-tag>
            </div>
            <div class="flex items-center gap-2">
              <span class="w-28">npm</span>
              <a-tag :color="diagnostics.npm.installed ? 'green' : 'default'">
                {{ diagnostics.npm.installed ? diagnostics.npm.version : t('settings.notInstalled') }}
              </a-tag>
            </div>
            <div class="text-xs opacity-60">{{ t('settings.nodeNotRequired') }}</div>
          </div>
          <a-spin v-else-if="diagLoading" />
          <div class="flex gap-2">
            <a-button :loading="diagLoading" @click="loadDiagnostics">{{ t('common.refresh') }}</a-button>
            <a-button type="primary" :loading="browserInstalling" @click="installBrowserFromSettings">
              {{ t('settings.installBrowser') }}
            </a-button>
          </div>
          <div v-if="browserInstallError" class="text-red-400 text-xs mt-2">{{ browserInstallError }}</div>
        </a-card>
      </a-tab-pane>

      <!-- Датасеты: переключаемая папка данных (ТЗ-18) -->
      <a-tab-pane key="data" :tab="t('settings.tabs.data')">
        <a-alert
          v-if="datasetsInfo && datasetsInfo.missingPath"
          type="warning" show-icon class="mb-4 max-w-2xl"
          :message="t('settings.data.missingTitle')"
          :description="t('settings.data.missingDesc', { path: datasetsInfo.missingPath })"
        />
        <a-card :title="t('settings.data.title')" class="mb-4 max-w-2xl">
          <div class="text-xs opacity-60 mb-3">{{ t('settings.data.help') }}</div>
          <div class="flex flex-col gap-3">
            <div
              v-for="row in datasetRows" :key="row.id"
              class="flex items-center gap-3 border rounded px-3 py-2"
              :class="row.id === activeDatasetId ? 'border-blue-500' : 'border-gray-700'"
            >
              <a-radio :checked="row.id === activeDatasetId" @click="requestDatasetSwitch(row)" />
              <div class="flex-1 min-w-0">
                <div class="font-medium truncate">
                  {{ row.name }}
                  <a-tag v-if="row.id === activeDatasetId" color="blue">{{ t('settings.data.active') }}</a-tag>
                </div>
                <div class="text-xs opacity-60 font-mono truncate">{{ row.path }}</div>
              </div>
              <div v-if="row.id !== 'default'" class="flex gap-1">
                <a-button size="small" type="text" @click="startRenameDataset(row)">
                  <EditOutlined />
                </a-button>
                <a-button size="small" type="text" danger @click="removeDataset(row)">
                  <DeleteOutlined />
                </a-button>
              </div>
            </div>
          </div>
          <div class="flex gap-2 mt-4">
            <a-button @click="addDataset">{{ t('settings.data.add') }}</a-button>
            <a-button @click="createDataset">{{ t('settings.data.create') }}</a-button>
          </div>
        </a-card>
      </a-tab-pane>
    </a-tabs>

    <a-modal v-model:open="deleteProjectOpen" :title="t('settings.deleteProjectConfirmTitle')"
      :message="t('confirmDelete.warning')" :loading="deleteProjectLoading"
      @confirm="handleConfirmDeleteProject" />

    <a-modal v-model:open="renameOpen" :title="t('settings.data.rename')" @ok="confirmRenameDataset">
      <a-input
        v-model:value="renameName" :maxlength="100"
        :placeholder="t('settings.data.renamePlaceholder')"
        @pressEnter="confirmRenameDataset"
      />
    </a-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { EyeOutlined, EyeInvisibleOutlined, FolderOpenOutlined, DeleteOutlined, EditOutlined } from '@ant-design/icons-vue';
import { useTranslation } from 'i18next-vue';
import { useAppStore } from '../stores/app.js';
import { useAutomationStore } from '../stores/automation.js';
import client from '../api/client.js';
import { message, Modal } from 'ant-design-vue';
import ConfirmDeleteModal from '../components/ConfirmDeleteModal.vue';
import StorageStatsModal from '../components/StorageStatsModal.vue';
import CacheCleanModal from '../components/CacheCleanModal.vue';
import OrphanFoldersModal from '../components/OrphanFoldersModal.vue';
import BackupsModal from '../components/BackupsModal.vue';
import { zoomToPercent, percentToZoom } from '../utils/zoom.js';

const { t } = useTranslation();
const appStore = useAppStore();
const route = useRoute();

const SETTINGS_TABS = ['general', 'automation', 'storage', 'browser', 'data'];
const activeTab = ref(SETTINGS_TABS.includes(route.query.tab) ? route.query.tab : 'general');
const statsOpen = ref(false);
const cleanOpen = ref(false);
const orphansOpen = ref(false);
const backupsOpen = ref(false);
const showToken = ref(false);
const theme = ref(appStore.theme);
const language = ref(appStore.language);

// Масштаб GUI (ТЗ-12 шаг 1): слайдер синхронизирован с Ctrl+=/−/0 через
// событие app:zoom-changed; персист — в renderer main.js (localStorage).
const zoomPercent = ref(100);
let offZoomChanged = null;

async function initZoom() {
  if (!window.electronAPI?.getZoom) return;
  try {
    const factor = await window.electronAPI.getZoom();
    zoomPercent.value = zoomToPercent(factor);
  } catch { /* зум по умолчанию */ }
  offZoomChanged = window.electronAPI.onZoomChanged((factor) => {
    zoomPercent.value = zoomToPercent(factor);
  });
}

async function applyZoomPercent(percent) {
  if (!window.electronAPI?.setZoom) return;
  try {
    const factor = await window.electronAPI.setZoom(percentToZoom(percent));
    zoomPercent.value = zoomToPercent(factor);
  } catch (err) {
    message.error(err.message || t('common.error'));
  }
}

function resetZoom() {
  applyZoomPercent(100);
}

// Диагностика CloakBrowser/Node (ТЗ-12 шаг 5) — вкладка Браузер.
const diagnostics = ref(null);
const diagLoading = ref(false);
const browserInstalling = ref(false);
const browserInstallError = ref('');
let browserListenerRegistered = false;

async function loadDiagnostics() {
  if (!window.electronAPI?.invoke) return;
  diagLoading.value = true;
  try {
    diagnostics.value = await window.electronAPI.invoke('browser:diagnostics');
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    diagLoading.value = false;
  }
}

async function installBrowserFromSettings() {
  if (!window.electronAPI?.invoke) return;
  browserInstalling.value = true;
  browserInstallError.value = '';
  if (!browserListenerRegistered) {
    browserListenerRegistered = true;
    window.electronAPI.onBrowserInstallComplete((data) => {
      browserInstalling.value = false;
      if (data.success) {
        message.success(t('settings.installBrowserSuccess'));
        loadDiagnostics();
      } else {
        browserInstallError.value = data.error || t('common.error');
      }
    });
  }
  try {
    await window.electronAPI.invoke('browser:install');
  } catch (err) {
    browserInstalling.value = false;
    browserInstallError.value = err.message || t('common.error');
  }
}

const automation = ref({
  stAuto0Path: '',
  pythonPath: '',
  profilesDir: '',
  profilesDirDefault: '',
  cloakbrowserPath: '',
  cloakbrowserPathDetected: null,
  parallelLimit: 2,
  proxyCheckParallel: 5,
  browserStartParallel: 3,
  taskStartDelayMin: 0,
  taskStartDelayMax: 0,
  defaultRunParallelLimit: 2,
  defaultScheduleParallelLimit: 2,
  defaultScheduleMaxAttempts: 3,
  defaultRetryParallelLimit: 1,
  availableProjects: [],
  telegramEnabled: false,
  telegramHasToken: false,
  telegramChatIds: [],
});
const telegramToken = ref('');
const telegramChatIdsText = ref('');
const savingAutomation = ref(false);
const syncingProjects = ref(false);
const projectList = ref([]);

const deleteProjectOpen = ref(false);
const pendingDeleteProject = ref(null);
const deleteProjectLoading = ref(false);

function handleThemeChange() {
  appStore.setTheme(theme.value);
}

function handleLanguageChange() {
  appStore.setLanguage(language.value);
}

function copyToken() {
  navigator.clipboard.writeText(appStore.token);
}

const regeneratingToken = ref(false);

function confirmRegenerateToken() {
  Modal.confirm({
    title: t('settings.regenerateTokenConfirmTitle'),
    content: t('settings.regenerateTokenConfirm'),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    okButtonProps: { danger: true },
    onOk: () => regenerateToken(),
  });
}

async function regenerateToken() {
  regeneratingToken.value = true;
  try {
    const { data } = await client.post('/api/settings/api-token/regenerate');
    appStore.applyToken(data.token);
    message.success(t('settings.regenerateTokenSuccess'));
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    regeneratingToken.value = false;
  }
}

async function fetchAutomation() {
  try {
    const { data } = await client.get('/api/settings/automation');
    automation.value = data;
    loadedProfilesDir = (data.profilesDir || '').trim();
    telegramChatIdsText.value = (data.telegramChatIds || []).join(', ');
  } catch {
  }
}

// Загруженное значение profiles_dir: для confirm-модалки при смене папки.
let loadedProfilesDir = '';

// Смена папки профилей требует подтверждения (ручной перенос данных).
// Используется и полным сохранением Automation, и отдельной кнопкой вкладки Хранилище.
function putWithProfilesDirConfirm(payload) {
  const newDir = (payload.profiles_dir || '').trim();
  if (newDir && newDir !== loadedProfilesDir) {
    Modal.confirm({
      title: t('settings.profilesDirChangeTitle'),
      content: t('settings.profilesDirChangeWarning'),
      okText: t('common.confirm'),
      cancelText: t('common.cancel'),
      onOk: () => putAutomation(payload),
    });
    return;
  }
  return putAutomation(payload);
}

async function saveAutomationSettings() {
  const payload = {
    stAuto0Path: automation.value.stAuto0Path,
    pythonPath: automation.value.pythonPath,
    profiles_dir: automation.value.profilesDir || '',
    cloakbrowser_path: automation.value.cloakbrowserPath || '',
    parallelLimit: automation.value.parallelLimit,
    proxy_check_parallel: automation.value.proxyCheckParallel,
    browser_start_parallel: automation.value.browserStartParallel,
    task_start_delay_min: automation.value.taskStartDelayMin,
    task_start_delay_max: automation.value.taskStartDelayMax,
    default_run_parallel_limit: automation.value.defaultRunParallelLimit,
    default_schedule_parallel_limit: automation.value.defaultScheduleParallelLimit,
    default_schedule_max_attempts: automation.value.defaultScheduleMaxAttempts,
    default_retry_parallel_limit: automation.value.defaultRetryParallelLimit,
    telegram_enabled: automation.value.telegramEnabled === true,
    telegram_chat_ids: telegramChatIdsText.value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  };
  // Токен отправляем только если пользователь ввёл новый: GET токен не
  // возвращает, поэтому пустое поле не должно затирать сохранённый токен.
  if (telegramToken.value.trim()) {
    payload.telegram_bot_token = telegramToken.value.trim();
  }
  await putWithProfilesDirConfirm(payload);
}

async function saveProfilesDir() {
  await putWithProfilesDirConfirm({ profiles_dir: automation.value.profilesDir || '' });
}

async function saveCloakbrowserPath() {
  await putAutomation({ cloakbrowser_path: automation.value.cloakbrowserPath || '' });
}

async function putAutomation(payload) {
  savingAutomation.value = true;
  try {
    await client.put('/api/settings/automation', payload);
    telegramToken.value = '';
    await fetchAutomation();
    message.success(t('settings.automationSaved'));
  } catch (err) {
    message.error(err.message);
  } finally {
    savingAutomation.value = false;
  }
}

async function browseProfilesDir() {
  if (!window.electronAPI?.selectFolder) return;
  const dir = await window.electronAPI.selectFolder();
  if (dir) {
    automation.value.profilesDir = dir;
  }
}

async function browseCloakbrowser() {
  if (!window.electronAPI?.selectFile) return;
  const file = await window.electronAPI.selectFile([{ name: 'CloakBrowser', extensions: ['exe'] }]);
  if (file) {
    automation.value.cloakbrowserPath = file;
  }
}

async function resetProfilesDir() {
  automation.value.profilesDir = '';
  await putAutomation({ profiles_dir: '' });
}

async function resetCloakbrowserPath() {
  automation.value.cloakbrowserPath = '';
  await putAutomation({ cloakbrowser_path: '' });
}

async function handleSyncProjects() {
  syncingProjects.value = true;
  try {
    const autoStore = useAutomationStore();
    const result = await autoStore.syncProjects();
    message.success(t('settings.syncProjectsResult', { added: result.added || 0, removed: result.removed || 0 }));
    await fetchAutomation();
    await fetchProjectList();
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    syncingProjects.value = false;
  }
}

async function browseStAuto0() {
  if (!window.electronAPI?.selectFolder) return;
  const dir = await window.electronAPI.selectFolder();
  if (dir) {
    automation.value.stAuto0Path = dir;
  }
}

async function browsePython() {
  if (!window.electronAPI?.selectFile) return;
  const file = await window.electronAPI.selectFile([{ name: 'Python', extensions: ['exe', 'bat', 'cmd'] }]);
  if (file) {
    automation.value.pythonPath = file;
  }
}

async function fetchProjectList() {
  try {
    const autoStore = useAutomationStore();
    projectList.value = await autoStore.fetchProjects();
  } catch {
    projectList.value = [];
  }
}

// ─── Датасеты: переключаемая папка данных (ТЗ-18) ───────────────────────────
// Реестр и переключение — в main-процессе (IPC datasets:*), здесь только UI:
// список, выбор с подтверждением (guard → select → reload рендера).

const datasetsInfo = ref(null);
const renameOpen = ref(false);
const renameName = ref('');
let renameTargetId = null;

const activeDatasetId = computed(() => (datasetsInfo.value ? datasetsInfo.value.active : 'default'));

const datasetRows = computed(() => {
  const info = datasetsInfo.value;
  const rows = [{ id: 'default', name: t('settings.data.defaultName'), path: info ? info.home : '' }];
  if (info) {
    rows.push(...info.datasets.map((d) => ({ id: d.id, name: d.name, path: d.path })));
  }
  return rows;
});

async function fetchDatasetsInfo() {
  if (!window.electronAPI?.datasetsInfo) return;
  try {
    datasetsInfo.value = await window.electronAPI.datasetsInfo();
  } catch { /* info — best effort */ }
}

function applyDatasetResult(res, successKey) {
  if (!res || res.canceled) return;
  if (!res.ok) {
    message.error(res.error || t('common.error'));
    return;
  }
  datasetsInfo.value = res.info;
  message.success(t(successKey));
}

async function addDataset() {
  if (!window.electronAPI?.datasetsAdd) return;
  applyDatasetResult(await window.electronAPI.datasetsAdd(), 'settings.data.added');
}

async function createDataset() {
  if (!window.electronAPI?.datasetsCreate) return;
  applyDatasetResult(await window.electronAPI.datasetsCreate(), 'settings.data.added');
}

async function requestDatasetSwitch(row) {
  const info = datasetsInfo.value;
  if (!info || row.id === info.active) return;
  Modal.confirm({
    title: t('settings.data.switchTitle'),
    content: t('settings.data.switchWarning', { name: row.name }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      // Guard Core: без запущенных профилей/ранов (иначе 409 с причиной).
      try {
        await client.get('/api/settings/dataset/switchable');
      } catch (err) {
        message.error(err.message || t('common.error'));
        return;
      }
      try {
        const res = await window.electronAPI.datasetsSelect(row.id);
        if (!res || !res.ok) {
          message.error((res && res.error) || t('common.error'));
          return;
        }
        // Новый Core на другом датасете: полная перезагрузка рендера
        // (новые port/token/данные).
        window.location.reload();
      } catch (err) {
        message.error(err.message || t('common.error'));
      }
    },
  });
}

function startRenameDataset(row) {
  renameTargetId = row.id;
  renameName.value = row.name;
  renameOpen.value = true;
}

async function confirmRenameDataset() {
  if (!renameTargetId || !window.electronAPI?.datasetsRename) return;
  const res = await window.electronAPI.datasetsRename(renameTargetId, renameName.value);
  renameOpen.value = false;
  if (!res || !res.ok) {
    message.error((res && res.error) || t('common.error'));
    return;
  }
  datasetsInfo.value = res.info;
  message.success(t('settings.data.renamed'));
}

function removeDataset(row) {
  Modal.confirm({
    title: t('settings.data.removeTitle'),
    content: t('settings.data.removeWarning', { name: row.name }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const res = await window.electronAPI.datasetsRemove(row.id);
      if (!res || !res.ok) {
        message.error((res && res.error) || t('common.error'));
        return;
      }
      datasetsInfo.value = res.info;
      message.success(t('settings.data.removed'));
    },
  });
}

async function toggleProjectActive(proj) {
  try {
    const autoStore = useAutomationStore();
    const newActive = proj.is_active === 1 ? 0 : 1;
    await autoStore.updateProject(proj.name, { is_active: newActive });
    proj.is_active = newActive;
    message.success(t('settings.projectUpdated'));
  } catch (err) {
    message.error(err.message || t('common.error'));
  }
}

function confirmDeleteProject(proj) {
  pendingDeleteProject.value = proj;
  deleteProjectOpen.value = true;
}

async function handleConfirmDeleteProject() {
  const target = pendingDeleteProject.value;
  if (!target) return;
  deleteProjectLoading.value = true;
  try {
    const autoStore = useAutomationStore();
    await autoStore.deleteProject(target.name);
    await fetchProjectList();
    deleteProjectOpen.value = false;
    message.success(t('settings.projectDeleted'));
  } catch (err) {
    message.error(err.message || t('common.error'));
    deleteProjectOpen.value = false;
  } finally {
    deleteProjectLoading.value = false;
    pendingDeleteProject.value = null;
  }
}

onMounted(() => {
  fetchAutomation();
  fetchProjectList();
  initZoom();
  loadDiagnostics();
  fetchDatasetsInfo();
});

onUnmounted(() => {
  if (offZoomChanged) offZoomChanged();
});
</script>
