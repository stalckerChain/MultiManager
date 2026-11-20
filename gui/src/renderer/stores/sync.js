import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import client from '../api/client.js';

export const useSyncStore = defineStore('sync', () => {
  const active = ref(false);
  const masterId = ref(null);
  const slaves = ref([]);
  const loading = ref(false);

  const slaveCount = computed(() => slaves.value.length);

  async function fetchStatus() {
    try {
      const { data } = await client.get('/api/multi-control/status');
      active.value = data.active;
      masterId.value = data.masterId;
      slaves.value = data.slaves || [];
    } catch {
      active.value = false;
      masterId.value = null;
      slaves.value = [];
    }
  }

  async function startSync(masterProfileId, allRunningIds) {
    if (allRunningIds.length < 2) {
      throw new Error('Для синхронизации нужно минимум 2 запущенных профиля');
    }
    loading.value = true;
    try {
      await client.post('/api/multi-control/start', { masterId: masterProfileId });
      masterId.value = masterProfileId;
      active.value = true;

      if (window.electronAPI?.hooksStart) {
        try { await window.electronAPI.hooksStart(); } catch {}
      }

      const slaveIds = allRunningIds.filter(id => id !== masterProfileId);
      // Параллельное добавление slave'ов (ТЗ-11 шаг 5): операции независимы,
      // ошибка одного slave не роняет старт; предупреждение о неполном составе.
      const results = await Promise.all(slaveIds.map(async (id) => {
        try {
          await client.post('/api/multi-control/slave/add', { profileId: id });
          return { id, ok: true };
        } catch (err) {
          return { id, ok: false, err };
        }
      }));
      const failed = results.filter(r => !r.ok);
      if (failed.length > 0) {
        console.warn('[sync] failed to add slaves:', failed.map(f => f.id));
        if (failed.length === slaveIds.length) {
          throw new Error('Не удалось подключить ни одного slave-профиля');
        }
      }
      await fetchStatus();

      try {
        await client.post('/api/multi-control/focus-windows');
      } catch (e) {
        console.warn('Focus windows failed:', e);
      }
    } catch (err) {
      active.value = false;
      masterId.value = null;
      slaves.value = [];
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function stopSync() {
    loading.value = true;
    try {
      if (window.electronAPI?.hooksStop) {
        try { await window.electronAPI.hooksStop(); } catch {}
      }
      await client.post('/api/multi-control/stop');
      active.value = false;
      masterId.value = null;
      slaves.value = [];
    } finally {
      loading.value = false;
    }
  }

  return { active, masterId, slaves, slaveCount, loading, fetchStatus, startSync, stopSync };
});
