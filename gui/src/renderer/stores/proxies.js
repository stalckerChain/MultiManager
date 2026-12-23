import { defineStore } from 'pinia';
import { ref } from 'vue';
import client from '../api/client.js';

export const useProxiesStore = defineStore('proxies', () => {
  const proxies = ref([]);
  const loading = ref(false);

  async function fetchAll() {
    loading.value = true;
    try {
      const { data } = await client.get('/api/proxies');
      proxies.value = data;
    } catch {
      proxies.value = [];
    } finally {
      loading.value = false;
    }
  }

  async function create(proxy) {
    const { data } = await client.post('/api/proxies', proxy);
    proxies.value.push(data);
    return data;
  }

  async function importBulk(text) {
    const { data } = await client.post('/api/proxies/import', { text });
    proxies.value.push(...data.proxies);
    return data;
  }

  async function update(id, updates) {
    const { data } = await client.put(`/api/proxies/${id}`, updates);
    const idx = proxies.value.findIndex(p => p.id === id);
    if (idx !== -1) proxies.value[idx] = data;
    return data;
  }

  async function remove(id) {
    await client.delete(`/api/proxies/${id}`);
    proxies.value = proxies.value.filter(p => p.id !== id);
  }

  async function check(id) {
    const { data } = await client.post(`/api/proxies/${id}/check`);
    return data;
  }

  // opts: { id, profileIds, onlyWithoutProxy } — ТЗ-16 п.10 (целевая выборка
  // аккаунтов). Строковый второй аргумент трактуется как id (обратная совместимость).
  async function previewProxies(mode, opts = {}) {
    const { id, profileIds, onlyWithoutProxy } = typeof opts === 'string' ? { id: opts } : opts;
    const body = { mode };
    if (id) body.id = id;
    if (profileIds && profileIds.length > 0) body.profile_ids = [...profileIds];
    if (onlyWithoutProxy) body.only_without_proxy = true;
    const { data } = await client.post('/api/proxies/distribute/preview', body);
    return data;
  }

  async function getPreview(id) {
    const { data } = await client.get(`/api/proxies/distribute/preview/${id}`);
    return data;
  }

  async function stopPreview(id) {
    const { data } = await client.post(`/api/proxies/distribute/preview/${id}/stop`);
    return data;
  }

  // opts: { profileIds, onlyWithoutProxy } — целевая выборка (ТЗ-16 п.10);
  // без opts распределение идёт по всем профилям, как раньше.
  async function distributeProxies(mode, workingProxyIds, opts = {}) {
    const body = {
      mode,
      working_proxy_ids: workingProxyIds,
    };
    if (opts.profileIds && opts.profileIds.length > 0) body.profile_ids = [...opts.profileIds];
    if (opts.onlyWithoutProxy) body.only_without_proxy = true;
    const { data } = await client.post('/api/proxies/distribute', body);
    return data;
  }

  return {
    proxies,
    loading,
    fetchAll,
    create,
    importBulk,
    update,
    remove,
    check,
    previewProxies,
    getPreview,
    stopPreview,
    distributeProxies,
  };
});
