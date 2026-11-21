<template>
  <a-modal :open="open" :title="t('settings.storage.clean')" :footer="null" width="820px" @cancel="close">
    <a-alert type="info" class="mb-2" :message="t('settings.storage.groupA')" />
    <a-alert type="warning" class="mb-3" :message="t('settings.storage.neverTouched')" />

    <template v-if="op.status !== 'running' && !showResults">
      <div class="flex items-center gap-2 mb-2">
        <a-button type="primary" danger :disabled="selectedRowKeys.length === 0" @click="confirmClean(false)">
          {{ t('settings.storage.cleanSelected') }} ({{ selectedRowKeys.length }})
        </a-button>
        <a-button danger @click="confirmClean(true)">
          {{ t('settings.storage.cleanAll') }}
        </a-button>
        <a-button @click="loadProfiles">{{ t('common.refresh') }}</a-button>
      </div>
      <a-table
        :columns="columns"
        :data-source="profiles"
        row-key="id"
        size="small"
        :pagination="{ pageSize: 10, showSizeChanger: false }"
        :row-selection="{ selectedRowKeys, onChange: (keys) => { selectedRowKeys = keys; } }"
      />
    </template>

    <div v-if="op.status === 'running'" class="mb-3">
      <a-progress :percent="progressPercent" size="small" />
      <div class="text-xs opacity-60">{{ t('settings.storage.cleaning') }} {{ op.progress.done }}/{{ op.progress.total }}</div>
      <a-button danger size="small" class="mt-2" @click="stopClean">{{ t('settings.storage.stop') }}</a-button>
    </div>

    <template v-if="showResults">
      <div class="font-semibold mb-2">{{ t('settings.storage.results') }}</div>
      <a-table :columns="resultColumns" :data-source="op.results" row-key="profileId" size="small"
        :pagination="{ pageSize: 10, showSizeChanger: false }" />
      <a-button class="mt-3" @click="showResults = false">{{ t('common.back') }}</a-button>
    </template>
  </a-modal>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue';
import { useTranslation } from 'i18next-vue';
import { Modal } from 'ant-design-vue';
import client from '../api/client.js';
import { formatBytes } from '../utils/format-bytes.js';

const props = defineProps({ open: Boolean });
const emit = defineEmits(['update:open']);
const { t } = useTranslation();

const profiles = ref([]);
const selectedRowKeys = ref([]);
const op = ref({ status: 'idle', progress: { done: 0, total: 0 }, results: [] });
const showResults = ref(false);
let pollTimer = null;

const columns = computed(() => [
  { title: t('settings.storage.profile'), dataIndex: 'name', key: 'name' },
  { title: t('settings.storage.status'), dataIndex: 'status', key: 'status' },
]);

const resultColumns = computed(() => [
  { title: t('settings.storage.profile'), dataIndex: 'name', key: 'name' },
  { title: t('settings.storage.status'), dataIndex: 'statusText', key: 'status' },
  { title: t('settings.storage.freed'), dataIndex: 'freedText', key: 'freed' },
  { title: t('settings.storage.reason'), dataIndex: 'reasonText', key: 'reason' },
]);

const progressPercent = computed(() => {
  const { done, total } = op.value.progress;
  return total > 0 ? Math.round((done / total) * 100) : 0;
});

async function loadProfiles() {
  try {
    const { data } = await client.get('/api/profiles');
    profiles.value = data;
  } catch { profiles.value = []; }
}

async function fetchOp() {
  try {
    const { data } = await client.get('/api/profiles/clean-cache');
    op.value = {
      ...data,
      results: (data.results || []).map((r) => ({
        ...r,
        statusText: t(`settings.storage.result_${r.status}`),
        freedText: r.freedBytes != null ? formatBytes(r.freedBytes) : '—',
        reasonText: r.reason === 'profile_running' ? t('settings.storage.runningProfile') : (r.reason || ''),
      })),
    };
    if (data.status !== 'running') {
      stopPolling();
      if (data.status === 'done' || data.status === 'stopped') showResults.value = true;
    }
  } catch { /* следующий poll */ }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(fetchOp, 1000);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function confirmClean(all) {
  Modal.confirm({
    title: t('settings.storage.cleanConfirmTitle'),
    content: t('settings.storage.cleanConfirm'),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    okButtonProps: { danger: true },
    onOk: () => startClean(all),
  });
}

async function startClean(all) {
  try {
    const payload = all ? { all: true } : { profileIds: selectedRowKeys.value };
    await client.post('/api/profiles/clean-cache', payload);
    showResults.value = false;
    await fetchOp();
    startPolling();
  } catch (err) {
    op.value = { ...op.value, status: 'error', error: err.message };
  }
}

async function stopClean() {
  try {
    await client.post('/api/profiles/clean-cache/stop');
    await fetchOp();
  } catch { /* ignore */ }
}

function close() {
  stopPolling();
  emit('update:open', false);
}

watch(() => props.open, async (isOpen) => {
  if (isOpen) {
    showResults.value = false;
    selectedRowKeys.value = [];
    await loadProfiles();
    await fetchOp();
    if (op.value.status === 'running') startPolling();
  } else {
    stopPolling();
  }
});

onUnmounted(stopPolling);
</script>
