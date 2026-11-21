import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Antd from 'ant-design-vue';
import 'ant-design-vue/dist/reset.css';
import './style.css';
import App from './App.vue';
import router from './router.js';
import { i18nPlugin, i18next } from './i18n/index.js';
import { useAppStore } from './stores/app.js';

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);
app.use(Antd);
app.use(i18nPlugin, { i18next });

// Init app (port + token) before mounting to prevent 401 on first API call
const appStore = useAppStore();
appStore.init().then(() => {
  app.mount('#app');
}).catch((err) => {
  console.error('[MAIN] init failed:', err);
  app.mount('#app');
});

// Масштаб GUI (ТЗ-12 шаг 1): восстанавливаем сохранённый зум и персистим
// изменения (горячие клавиши Ctrl+=/−/0 и слайдер в настройках).
if (window.electronAPI?.setZoom) {
  try {
    const saved = Number(localStorage.getItem('mm-gui-zoom'));
    if (Number.isFinite(saved) && saved >= 0.5 && saved <= 2) {
      window.electronAPI.setZoom(saved);
    }
  } catch { /* localStorage недоступен — зум по умолчанию */ }
  window.electronAPI.onZoomChanged((factor) => {
    try { localStorage.setItem('mm-gui-zoom', String(factor)); } catch { /* ignore */ }
  });
}
