<template>
  <a-modal :open="open" :title="t('settings.storage.backups')" :footer="null" width="760px" @cancel="close">
    <a-alert type="info" class="mb-3" :message="t('settings.storage.backupsHint')" />
    <a-alert v-if="restoreResult" :type="restoreResult.status === 'restored' ? 'success' : 'error'" class="mb-3"
      :message="restoreResult.status === 'restored' ? t('settings.storage.restoreOk') : t('settings.storage.restoreFailed', { error: restoreResult.error || '' })" />

    <div class="flex items-center gap-2 mb-3">
      <a-button type="primary" :loading="creating" @click="createAndDownload">
        {{ t('settings.storage.createAndDownload') }}
      </a-button>
      <a-button danger :loading="restoring" @click="pickAndRestore">
        {{ t('settings.storage.restoreFromFile') }}
      </a-button>
      <a-button :loading="loading" @click="load">{{ t('common.refresh') }}</a-button>
    </div>

    <a-table :columns="columns" :data-source="backups" row-key="name" size="small" :loading="loading"
      :pagination="{ pageSize: 8, showSizeChanger: false }">
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'action'">
          <a-button size="small" @click="download(record.name)">{{ t('settings.storage.download') }}</a-button>
        </template>
      </template>
    </a-table>
    <a-empty v-if="!loading && backups.length === 0" :description="t('settings.storage.noBackups')" />
  </a-modal>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import { Modal, message } from 'ant-design-vue';
import client from '../api/client.js';
import { useAppStore } from '../stores/app.js';
import { formatBytes } from '../utils/format-bytes.js';

const props = defineProps({ open: Boolean });
const emit = defineEmits(['update:open']);
const { t } = useTranslation();
const appStore = useAppStore();

const backups = ref([]);
const loading = ref(false);
const creating = ref(false);
const restoring = ref(false);
const restoreResult = ref(null);

const columns = computed(() => [
  { title: t('settings.storage.backupName'), dataIndex: 'name', key: 'name' },
  { title: t('settings.storage.modified'), dataIndex: 'mtimeText', key: 'mtime' },
  { title: t('settings.storage.size'), dataIndex: 'sizeText', key: 'bytes' },
  { title: '', key: 'action' },
]);

async function load() {
  loading.value = true;
  try {
    const { data } = await client.get('/api/settings/backups');
    backups.value = (data.backups || []).map((b) => ({
      ...b,
      mtimeText: b.mtime ? new Date(b.mtime).toLocaleString() : '—',
      sizeText: formatBytes(b.bytes),
    }));
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    loading.value = false;
  }
}

async function download(name) {
  if (!window.electronAPI?.backupSaveAs) return;
  try {
    const result = await window.electronAPI.backupSaveAs(name);
    if (result.saved) message.success(t('settings.storage.savedTo', { path: result.path }));
  } catch (err) {
    message.error(err.message || t('common.error'));
  }
}

async function createAndDownload() {
  creating.value = true;
  try {
    const { data } = await client.post('/api/settings/backups/create');
    await load();
    await download(data.name);
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    creating.value = false;
  }
}

async function pickAndRestore() {
  if (!window.electronAPI?.selectFile || !window.electronAPI?.coreRestart) return;
  const file = await window.electronAPI.selectFile([{ name: 'SQLite database', extensions: ['db'] }]);
  if (!file) return;
  restoring.value = true;
  try {
    // Валидация + safety-бэкап + staged на стороне Core; свап — при рестарте.
    await client.post('/api/settings/backups/restore', { filePath: file });
    Modal.confirm({
      title: t('settings.storage.restartConfirmTitle'),
      content: t('settings.storage.restartConfirm'),
      okText: t('common.confirm'),
      cancelText: t('common.cancel'),
      onOk: async () => {
        try {
          await window.electronAPI.coreRestart();
          await appStore.init();
          const { data } = await client.get('/api/settings/backups/restore-status');
          restoreResult.value = data.result;
          if (data.result && data.result.status === 'restored') {
            message.success(t('settings.storage.restoreOk'));
          } else {
            message.error(t('settings.storage.restoreFailed', { error: (data.result && data.result.error) || '' }));
          }
        } catch (err) {
          message.error(err.message || t('common.error'));
        }
      },
    });
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    restoring.value = false;
  }
}

function close() {
  emit('update:open', false);
}

watch(() => props.open, async (isOpen) => {
  if (isOpen) {
    restoreResult.value = null;
    await load();
    try {
      const { data } = await client.get('/api/settings/backups/restore-status');
      if (data.result && Date.now() - new Date(data.result.at).getTime() < 120000) {
        restoreResult.value = data.result;
      }
    } catch { /* ignore */ }
  }
});
</script>
