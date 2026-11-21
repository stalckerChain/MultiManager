<template>
  <a-modal :open="open" :title="t('settings.storage.stats')" :footer="null" width="760px" @cancel="close">
    <div class="flex items-center gap-3 mb-3">
      <a-button type="primary" :loading="state.status === 'running'" @click="startScan">
        {{ t('settings.storage.recalc') }}
      </a-button>
      <a-button v-if="state.status === 'running'" danger @click="stopScan">
        {{ t('settings.storage.stop') }}
      </a-button>
      <span v-if="state.result && state.result.scannedAt" class="text-xs opacity-60">
        {{ t('settings.storage.lastScan') }}: {{ formatTime(state.result.scannedAt) }}
      </span>
    </div>

    <div v-if="state.status === 'running'" class="mb-3">
      <a-progress :percent="progressPercent" size="small" />
      <div class="text-xs opacity-60">
        {{ t('settings.storage.scanning') }} {{ state.progress.done }}/{{ state.progress.total }}
        <span v-if="state.progress.current"> — {{ state.progress.current }}</span>
        ({{ formatBytes(state.progress.bytes) }})
      </div>
    </div>

    <a-alert v-if="state.status === 'error'" type="error" :message="state.error" class="mb-3" />
    <a-alert v-if="state.result && state.result.stopped" type="warning" :message="t('settings.storage.stoppedPartial')" class="mb-3" />

    <template v-if="state.result && state.result.entries.length > 0">
      <div class="mb-2 font-semibold">
        {{ t('settings.storage.total') }}: {{ formatBytes(state.result.totalBytes) }}
        ({{ state.result.totalFiles }} {{ t('settings.storage.files') }})
      </div>
      <a-table
        :columns="columns"
        :data-source="sortedEntries"
        row-key="name"
        size="small"
        :pagination="{ pageSize: 10, showSizeChanger: false }"
      />
    </template>
    <a-empty v-else-if="state.status !== 'running'" :description="t('settings.storage.noScan')" />
  </a-modal>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue';
import { useTranslation } from 'i18next-vue';
import client from '../api/client.js';
import { formatBytes } from '../utils/format-bytes.js';

const props = defineProps({ open: Boolean });
const emit = defineEmits(['update:open']);
const { t } = useTranslation();

const state = ref({ status: 'idle', progress: { done: 0, total: 0, bytes: 0, files: 0, current: null }, result: null, error: null });
let pollTimer = null;

const columns = computed(() => [
  { title: t('settings.storage.profile'), dataIndex: 'displayName', key: 'name' },
  { title: t('settings.storage.size'), dataIndex: 'sizeText', key: 'bytes', sorter: (a, b) => a.bytes - b.bytes, defaultSortOrder: 'descend' },
  { title: t('settings.storage.files'), dataIndex: 'files', key: 'files' },
]);

const sortedEntries = computed(() => {
  const entries = (state.value.result && state.value.result.entries) || [];
  return entries.map((e) => ({
    ...e,
    displayName: e.profileName || e.name,
    sizeText: formatBytes(e.bytes),
  }));
});

const progressPercent = computed(() => {
  const { done, total } = state.value.progress;
  return total > 0 ? Math.round((done / total) * 100) : 0;
});

function formatTime(iso) {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

async function fetchState() {
  try {
    const { data } = await client.get('/api/profiles/storage-scan');
    state.value = data;
    if (data.status !== 'running') stopPolling();
  } catch { /* сеть моргнула — следующий poll */ }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(fetchState, 1000);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function startScan() {
  try {
    await client.post('/api/profiles/storage-scan');
    await fetchState();
    startPolling();
  } catch (err) {
    state.value = { ...state.value, status: 'error', error: err.message };
  }
}

async function stopScan() {
  try {
    await client.post('/api/profiles/storage-scan/stop');
    await fetchState();
  } catch { /* ignore */ }
}

function close() {
  stopPolling();
  emit('update:open', false);
}

// При открытии показываем только кэш последнего скана — автозапуска нет
// (200 профилей × сотни тысяч файлов не должны сканироваться сами).
watch(() => props.open, async (isOpen) => {
  if (isOpen) {
    await fetchState();
    if (state.value.status === 'running') startPolling();
  } else {
    stopPolling();
  }
});

onUnmounted(stopPolling);
</script>
