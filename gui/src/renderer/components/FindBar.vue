<template>
  <div v-if="open" class="fixed top-14 left-1/2 -translate-x-1/2 z-40" data-testid="find-bar">
    <div class="flex items-center gap-2 bg-slate-800 border border-slate-700 rounded-lg shadow-2xl px-3 py-2">
      <input
        ref="inputRef"
        v-model="query"
        type="text"
        data-testid="find-input"
        class="w-64 rounded border border-slate-600 bg-slate-900 px-2 py-1 text-sm text-white outline-none focus:border-blue-500"
        :placeholder="t('find.placeholder')"
        @keydown.enter.exact.prevent="search({ next: true, forward: true })"
        @keydown.enter.shift.exact.prevent="search({ next: true, forward: false })"
        @keydown.esc.prevent="close"
      />
      <span class="whitespace-nowrap text-xs text-slate-400 select-none" data-testid="find-counter">
        {{ t('find.matches', { current: counter.current, total: counter.total }) }}
      </span>
      <button
        type="button"
        class="rounded border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
        :title="t('find.prev')"
        data-testid="find-prev"
        @click="search({ next: true, forward: false })"
      >&#9650;</button>
      <button
        type="button"
        class="rounded border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
        :title="t('find.next')"
        data-testid="find-next"
        @click="search({ next: true, forward: true })"
      >&#9660;</button>
      <button
        type="button"
        class="rounded border border-slate-600 px-2 py-1 text-xs text-slate-300 hover:bg-slate-700"
        :title="t('find.close')"
        data-testid="find-close"
        @click="close"
      >&times;</button>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useTranslation } from 'i18next-vue';

const { t } = useTranslation();
const route = useRoute();

const open = ref(false);
const query = ref('');
const inputRef = ref(null);
const counter = ref({ current: 0, total: 0 });
let lastSearched = '';
let offOpen = null;
let offResult = null;

function resetCounter() {
  counter.value = { current: 0, total: 0 };
}

function stopFind() {
  window.electronAPI?.stopFindInPage?.();
  resetCounter();
}

async function search({ next = false, forward = true } = {}) {
  const text = query.value;
  if (!text) {
    lastSearched = '';
    stopFind();
    return;
  }
  // Новый текст — всегда свежий поиск; Enter по уже найденному — переход к следующему.
  const fresh = text !== lastSearched;
  lastSearched = text;
  try {
    await window.electronAPI?.findInPage?.(text, { findNext: next && !fresh, forward });
  } catch { /* панель остаётся, счётчик обновит found-in-page */ }
}

async function openBar() {
  open.value = true;
  await nextTick();
  const el = inputRef.value;
  if (el) {
    el.focus();
    el.select();
  }
  if (query.value) search();
}

function close() {
  open.value = false;
}

function resetState() {
  lastSearched = '';
  stopFind();
}

watch(query, () => {
  if (open.value) search();
});
watch(open, (val) => {
  if (!val) resetState();
});
// Уход со страницы (смена маршрута) — снять подсветку и закрыть панель.
watch(() => route.fullPath, () => {
  if (open.value) close();
});

onMounted(() => {
  const api = window.electronAPI;
  if (!api) return;
  offOpen = api.onFindInPageOpen?.(() => { openBar(); });
  offResult = api.onFindInPageResult?.((result) => {
    counter.value = {
      current: result?.activeMatch || 0,
      total: result?.matches || 0,
    };
  });
});

onBeforeUnmount(() => {
  offOpen?.();
  offResult?.();
  if (open.value) resetState();
});
</script>
