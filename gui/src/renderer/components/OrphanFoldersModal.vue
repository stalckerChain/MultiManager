<template>
  <a-modal :open="open" :title="t('settings.storage.orphans')" :footer="null" width="760px" @cancel="close">
    <a-alert type="warning" class="mb-3" :message="t('settings.storage.orphansHint')" />

    <template v-if="!report">
      <div class="flex items-center gap-2 mb-2">
        <a-button type="primary" danger :disabled="selectedRowKeys.length === 0" :loading="deleting" @click="confirmDelete">
          {{ t('settings.storage.deleteSelected') }} ({{ selectedRowKeys.length }})
        </a-button>
        <a-button :loading="loading" @click="load">{{ t('common.refresh') }}</a-button>
      </div>
      <a-table
        :columns="columns"
        :data-source="orphans"
        row-key="name"
        size="small"
        :loading="loading"
        :pagination="{ pageSize: 10, showSizeChanger: false }"
        :row-selection="{ selectedRowKeys, onChange: (keys) => { selectedRowKeys = keys; } }"
      />
      <a-empty v-if="!loading && orphans.length === 0" :description="t('settings.storage.noOrphans')" />
    </template>

    <template v-else>
      <div class="font-semibold mb-2">{{ t('settings.storage.results') }}</div>
      <a-table :columns="reportColumns" :data-source="report" row-key="name" size="small"
        :pagination="{ pageSize: 10, showSizeChanger: false }" />
      <a-button class="mt-3" @click="report = null">{{ t('common.back') }}</a-button>
    </template>
  </a-modal>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { useTranslation } from 'i18next-vue';
import { Modal, message } from 'ant-design-vue';
import client from '../api/client.js';
import { formatBytes } from '../utils/format-bytes.js';

const props = defineProps({ open: Boolean });
const emit = defineEmits(['update:open']);
const { t } = useTranslation();

const orphans = ref([]);
const selectedRowKeys = ref([]);
const loading = ref(false);
const deleting = ref(false);
const report = ref(null);

const columns = computed(() => [
  { title: t('settings.storage.folder'), dataIndex: 'name', key: 'name' },
  { title: t('settings.storage.size'), dataIndex: 'sizeText', key: 'bytes' },
  { title: t('settings.storage.modified'), dataIndex: 'mtimeText', key: 'mtime' },
  { title: t('settings.storage.type'), dataIndex: 'typeText', key: 'type' },
]);

const reportColumns = computed(() => [
  { title: t('settings.storage.folder'), dataIndex: 'name', key: 'name' },
  { title: t('settings.storage.status'), dataIndex: 'statusText', key: 'status' },
  { title: t('settings.storage.reason'), dataIndex: 'error', key: 'error' },
]);

async function load() {
  loading.value = true;
  try {
    const { data } = await client.get('/api/profiles/orphans');
    orphans.value = (data.orphans || []).map((o) => ({
      ...o,
      sizeText: o.bytes != null ? formatBytes(o.bytes) : t('settings.storage.sizeUnknown'),
      mtimeText: o.mtime ? new Date(o.mtime).toLocaleString() : '—',
      typeText: o.isUuid ? 'UUID' : t('settings.storage.notUuid'),
    }));
    selectedRowKeys.value = [];
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    loading.value = false;
  }
}

function confirmDelete() {
  Modal.confirm({
    title: t('settings.storage.deleteOrphansConfirmTitle'),
    content: t('settings.storage.deleteOrphansConfirm', { count: selectedRowKeys.value.length }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    okButtonProps: { danger: true },
    onOk: () => doDelete(),
  });
}

async function doDelete() {
  deleting.value = true;
  try {
    const { data } = await client.post('/api/profiles/orphans/delete', { names: selectedRowKeys.value });
    report.value = (data.results || []).map((r) => ({
      ...r,
      statusText: r.deleted ? t('settings.storage.deleted') : t('settings.storage.result_error'),
    }));
    await load();
  } catch (err) {
    message.error(err.message || t('common.error'));
  } finally {
    deleting.value = false;
  }
}

function close() {
  emit('update:open', false);
}

watch(() => props.open, (isOpen) => {
  if (isOpen) {
    report.value = null;
    load();
  }
});
</script>
