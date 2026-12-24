import { defineStore } from 'pinia';
import { ref } from 'vue';
import { message } from 'ant-design-vue';
import client from '../api/client.js';

export const useProfilesStore = defineStore('profiles', () => {
  const profiles = ref([]);
  const loading = ref(false);

  async function fetchAll() {
    // ТЗ-19 шаг 5 (stale-while-revalidate): гейт loading — только когда
    // данных ещё нет (первый вход); при уже загруженном списке обновление
    // идёт в фоне и таблица не показывает спиннер.
    const hasData = profiles.value.length > 0;
    if (!hasData) loading.value = true;
    try {
      const { data } = await client.get('/api/profiles');
      profiles.value = data;
    } catch (err) {
      // Ошибка фонового обновления не затирает существующие данные —
      // пустой список остаётся только если его и не было.
      if (!hasData) profiles.value = [];
      console.error('[Profiles] fetchAll failed:', err.message || err);
    } finally {
      if (!hasData) loading.value = false;
    }
  }

  async function create(profile) {
    const { data } = await client.post('/api/profiles', profile);
    profiles.value.push(data);
    return data;
  }

  async function update(id, updates) {
    const { data } = await client.put(`/api/profiles/${id}`, updates);
    const idx = profiles.value.findIndex(p => p.id === id);
    if (idx !== -1) profiles.value[idx] = data;
    return data;
  }

  async function remove(id) {
    try {
      await client.delete(`/api/profiles/${id}`);
      profiles.value = profiles.value.filter(p => p.id !== id);
    } catch (err) {
      const msg = err.response?.data?.error || 'Ошибка удаления профиля';
      message.error(msg);
      throw err;
    }
  }

  async function regenerate(id) {
    const { data } = await client.post(`/api/profiles/${id}/regenerate`);
    const idx = profiles.value.findIndex(p => p.id === id);
    if (idx !== -1) profiles.value[idx] = data;
    return data;
  }

  function updateStatus(id, status) {
    const profile = profiles.value.find(p => p.id === id);
    if (profile) {
      profile.status = status;
    }
  }

  return { profiles, loading, fetchAll, create, update, remove, regenerate, updateStatus };
});
