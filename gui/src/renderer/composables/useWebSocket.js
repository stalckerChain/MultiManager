import { ref, watch, onUnmounted, effectScope } from 'vue';
import { message } from 'ant-design-vue';
import { useAppStore } from '../stores/app.js';
import { useProfilesStore } from '../stores/profiles.js';
import { useAutomationStore } from '../stores/automation.js';
import { useSyncStore } from '../stores/sync.js';
import { createIntervalThrottle } from '../utils/refresh-throttle.js';
import i18next from '../i18n/index.js';

// ТЗ-19 шаг 3: пачки run_task_update коалесцируются — fetchRuns уходит не
// чаще раза в секунду (trailing), а не на каждое событие. Событие
// 'run-task-update' продолжает доставляться по одному на сообщение — его
// троттлит потребитель (AutomationRuns).
const RUNS_REFRESH_MS = 1000;
const runsRefresh = createIntervalThrottle(() => {
  try {
    const store = useAutomationStore();
    // ТЗ-19 шаг 7: обновляем текущую страницу Runs, а не всегда первую.
    store.fetchRuns(store.runsPage, store.runsPageSize, { replace: true }).catch(() => {});
  } catch { /* store недоступен — не мешаем */ }
}, RUNS_REFRESH_MS);

// ─── Синглтон соединения (ТЗ-19 шаг 6) ─────────────────────────────────────
// Один WS-сокет на всё приложение: состояние и сокет — на уровне модуля,
// watchers port/token регистрируются один раз в detached effectScope (не
// привязаны к scope компонента). Раньше каждый потребитель создавал своих
// watchers и при размонтировании рвал общий сокет (onUnmounted → disconnect).
const connected = ref(false);
let ws = null;
let reconnectDelay = 1000;
let reconnectTimer = null;
let manualDisconnect = false;
let subscribers = 0;
let initScope = null;
let profilesStore = null;

function ensureInit() {
  if (initScope) return;
  initScope = effectScope(true); // detached: живёт всё время приложения
  profilesStore = useProfilesStore();
  initScope.run(() => {
    const appStore = useAppStore();
    watch(() => appStore.port, (newPort) => {
      if (newPort) {
        disconnect();
        connect();
      }
    });
    watch(() => appStore.token, () => {
      disconnect();
      connect();
    });
  });
}

function connect() {
  const appStore = useAppStore();
  if (!appStore.port) return;
  // Идемпотентность: повторный вызов при открытом или ещё устанавливаемом
  // сокете — no-op (раньше проверялся только OPEN, и CONNECTING создавал
  // дубль-сокет).
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  manualDisconnect = false;

  const url = `ws://127.0.0.1:${appStore.port}/ws?token=${appStore.token}`;
  console.log('[WS] Connecting to', `ws://127.0.0.1:${appStore.port}/ws`);
  ws = new WebSocket(url);

  ws.onopen = () => {
    connected.value = true;
    reconnectDelay = 1000;
    profilesStore.fetchAll();
    try {
      const automationStore = useAutomationStore();
      automationStore.fetchSchedules().catch(() => {});
      automationStore.fetchMissed().catch(() => {});
    } catch {}
    console.log('[WS] Connected');
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);

      switch (msg.type) {
        case 'status':
          profilesStore.updateStatus(msg.profileId, msg.status);
          if (msg.pid !== undefined) {
            const profile = profilesStore.profiles.find(p => p.id === msg.profileId);
            if (profile) profile.pid = msg.pid;
          }
          break;

        case 'log':
          console.log(`[Profile ${msg.profileId}] ${msg.level}: ${msg.message}`);
          break;

        case 'profiles_update':
          profilesStore.fetchAll();
          break;

        case 'scheduled_run_update': {
          try {
            const automationStore = useAutomationStore();
            const sr = msg.scheduled_run;
            const idx = automationStore.missedRuns.findIndex(r => r.id === sr.id);
            if (sr.status === 'missed') {
              if (idx === -1) automationStore.missedRuns.unshift(sr);
              else automationStore.missedRuns[idx] = sr;
            } else {
              if (idx !== -1) automationStore.missedRuns.splice(idx, 1);
            }
            // also update schedules next run if needed
            automationStore.fetchSchedules().catch(() => {});
          } catch {}
          break;
        }
        case 'schedule_update': {
          try {
            const automationStore = useAutomationStore();
            // if deleted, remove; else update
            if (msg.schedule && msg.schedule._deleted) {
              automationStore.schedules = automationStore.schedules.filter(s => s.id !== msg.schedule.id);
            } else if (msg.schedule) {
              const idx = automationStore.schedules.findIndex(s => s.id === msg.schedule.id);
              if (idx === -1) automationStore.schedules.push(msg.schedule);
              else automationStore.schedules[idx] = msg.schedule;
            }
          } catch {}
          break;
        }
        case 'run_task_update': {
          try {
            runsRefresh.schedule();
            window.dispatchEvent(new CustomEvent('run-task-update', { detail: msg }));
          } catch {}
          break;
        }

        case 'multi_control_master_changed': {
          // Авто-передача master (ТЗ-11 шаг 6): обновляем статус синхронизации
          // и показываем нового master (или остановку, если slave не осталось).
          try {
            const syncStore = useSyncStore();
            syncStore.fetchStatus().catch(() => {});
            if (msg.masterId) {
              const p = profilesStore.profiles.find((pr) => pr.id === msg.masterId);
              message.info(i18next.t('sync.masterChanged', { name: p?.name || msg.masterId }));
            } else {
              message.info(i18next.t('sync.masterChangedStopped'));
            }
          } catch {}
          break;
        }

        default:
          console.log('[WS] Unknown message type:', msg.type);
      }
    } catch (e) {
      console.error('[WS] Parse error:', e);
    }
  };

  ws.onclose = () => {
    connected.value = false;
    console.log('[WS] Disconnected. Reconnecting in', reconnectDelay, 'ms');
    if (!manualDisconnect) {
      scheduleReconnect();
    }
  };

  ws.onerror = (err) => {
    console.error('[WS] Error:', err);
    ws.close();
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectDelay = Math.min(reconnectDelay * 2, 8000);
    connect();
  }, reconnectDelay);
}

function disconnect() {
  manualDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
}

function send(data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

export function useWebSocket() {
  ensureInit();
  subscribers += 1;
  onUnmounted(() => {
    subscribers -= 1;
    // Сокет общий: закрываем только когда уходит последний потребитель
    // (Layout — на teardown приложения). Уход со страницы (Profiles)
    // соединение не рвёт.
    if (subscribers <= 0) disconnect();
  });

  return { connected, send, connect, disconnect };
}
