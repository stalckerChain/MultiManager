<template>
  <a-modal v-model:open="visible" :title="t('proxies.previewTitle')" :footer="operation && operation.status === 'running' ? undefined : false">
    <a-alert v-if="operation" :type="operation.status === 'failed' ? 'error' : operation.truncated ? 'warning' : 'info'"
      :message="`${t('profiles.setup.stage')}: ${stageLabel}`"
      :description="operation.truncated ? t('proxies.previewTruncated') : (operation.error || undefined)" show-icon />
    <div v-if="operation" class="mt-3 space-y-1 text-sm">
      <div>{{ t('proxies.previewChecked', { count: operation.checked_count }) }}</div>
      <div>{{ t('proxies.previewWorking', { count: operation.working_count }) }}</div>
      <div>{{ t('proxies.previewFailed', { count: operation.failed_count }) }}</div>
      <div class="pt-1 font-medium">{{ t('proxies.previewProfiles', { count: operation.profiles_count }) }}</div>
    </div>
    <template v-if="operation && operation.status === 'running'" #footer>
      <a-button @click="visible = false">{{ t('common.cancel') }}</a-button>
      <a-button danger @click="stop">{{ t('profiles.setup.stop') }}</a-button>
    </template>
  </a-modal>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import { message } from 'ant-design-vue';
import { useTranslation } from 'i18next-vue';
import client from '../api/client.js';
import { useProxiesStore } from '../stores/proxies.js';

const props = defineProps({
  open: Boolean,
  mode: { type: String, default: 'used' },
  // Целевая выборка аккаунтов (ТЗ-16 п.10): на странице Proxies пустая —
  // операция по всем профилям, как раньше.
  profileIds: { type: Array, default: () => [] },
  onlyWithoutProxy: { type: Boolean, default: false },
});
const emit = defineEmits(['update:open', 'finished']);

const { t } = useTranslation();
const proxiesStore = useProxiesStore();

const visible = computed({ get: () => props.open, set: value => emit('update:open', value) });
const operation = ref(null);
let poll = null;

const stageLabel = computed(() => {
  const map = {
    queued: 'stageQueued',
    checking: 'stageChecking',
    stop_requested: 'stageStopRequested',
    completed: 'stageCompleted',
    stopped: 'stageStopped',
    failed: 'stageFailed',
  };
  const key = map[operation.value?.stage] || 'stageChecking';
  return t(`proxies.${key}`);
});

function stopPolling() {
  if (poll) {
    clearInterval(poll);
    poll = null;
  }
}

function beginPolling() {
  stopPolling();
  poll = setInterval(() => refresh().catch(() => {}), 1500);
}

async function refresh() {
  if (!operation.value?.id) return;
  operation.value = await proxiesStore.getPreview(operation.value.id);
  // Терминальный сигнал — completed_at: после stop воркеры ещё дописывают
  // проверки (дренаж), и статус 'stopped' появляется раньше завершения пула.
  if (operation.value.completed_at) {
    stopPolling();
    emit('finished', operation.value);
  }
}

// Сверка целевой выборки: не подхватывать чужую операцию (другие аккаунты/фильтр).
function matchesSelection(op) {
  const opIds = [...(op.profile_ids || [])].sort().join(',');
  const wantIds = [...(props.profileIds || [])].sort().join(',');
  return opIds === wantIds && Boolean(op.only_without_proxy) === Boolean(props.onlyWithoutProxy);
}

async function loadActiveOperation() {
  const { data } = await client.get('/api/proxies/distribute/preview');
  const active = data.find(item =>
    item.mode === props.mode &&
    (item.status === 'running' || (item.status === 'stopped' && !item.completed_at)) &&
    matchesSelection(item)
  );
  if (active) {
    operation.value = active;
    beginPolling();
    return true;
  }
  return false;
}

async function start() {
  try {
    operation.value = await proxiesStore.previewProxies(props.mode, {
      profileIds: props.profileIds,
      onlyWithoutProxy: props.onlyWithoutProxy,
    });
    beginPolling();
  } catch (err) {
    if (err.code === 'ALREADY_RUNNING' && err.operationId) {
      const existing = await proxiesStore.getPreview(err.operationId).catch(() => null);
      if (existing && matchesSelection(existing)) {
        message.info(t('proxies.alreadyRunning'));
        operation.value = existing;
        beginPolling();
      } else {
        // Чужая операция (другая выборка): свою запустить нельзя — выходим.
        message.info(t('proxies.alreadyRunning'));
        visible.value = false;
      }
    } else {
      message.error(err.message || t('proxies.distributePreviewError'));
    }
  }
}

async function stop() {
  try {
    await proxiesStore.stopPreview(operation.value.id);
    await refresh();
  } catch (err) {
    message.error(err.message);
  }
}

watch(() => props.open, async open => {
  if (open) {
    const restored = await loadActiveOperation().catch(() => false);
    if (!restored) {
      operation.value = null;
      await start();
    }
  } else {
    stopPolling();
  }
}, { immediate: true });

onUnmounted(stopPolling);
</script>
