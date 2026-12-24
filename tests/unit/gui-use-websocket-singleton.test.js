import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

// Антидрен: i18n и API-клиент не нужны для логики сокета.
vi.mock('../../gui/src/renderer/i18n/index.js', () => ({
  default: { changeLanguage: vi.fn(), t: vi.fn((k) => k) },
}));
vi.mock('../../gui/src/renderer/api/client.js', () => ({
  setBaseURL: vi.fn(),
  setAuthToken: vi.fn(),
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    if (this.onopen) this.onopen();
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    if (this.onclose) this.onclose();
  }

  send() {}
}

// vi.resetModules() сбрасывает реестр целиком, поэтому vue/pinia/сторы
// импортируются заново динамически — иначе тест работал бы с двумя копиями
// vue (старой статической и новой) и scheduler не совпал бы.
let vue;
async function loadModule() {
  vi.resetModules();
  const piniaLib = await import('pinia');
  vue = await import('vue');
  piniaLib.setActivePinia(piniaLib.createPinia());
  const ws = await import('../../gui/src/renderer/composables/useWebSocket.js');
  const appStoreModule = await import('../../gui/src/renderer/stores/app.js');
  return { useWebSocket: ws.useWebSocket, useAppStore: appStoreModule.useAppStore };
}

describe('ТЗ-19 шаг 6: useWebSocket — синглтон соединения', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    globalThis.WebSocket = FakeWebSocket;
    globalThis.window = globalThis.window || { dispatchEvent: vi.fn() };
  });

  afterEach(() => {
    delete globalThis.WebSocket;
  });

  it('повторный connect() не плодит сокеты (OPEN и CONNECTING — no-op)', async () => {
    const { useWebSocket, useAppStore } = await loadModule();
    const appStore = useAppStore();
    appStore.port = 3000;
    appStore.token = 'tok';

    const consumerA = useWebSocket();
    consumerA.connect();
    consumerA.connect(); // сокет ещё CONNECTING — второй не создаётся

    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.instances[0].open();
    consumerA.connect(); // уже OPEN
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('два потребителя → watchers port/token регистрируются один раз', async () => {
    const { useWebSocket, useAppStore } = await loadModule();
    const appStore = useAppStore();
    appStore.port = 3000;
    appStore.token = 'tok1';

    useWebSocket(); // например Layout
    useWebSocket(); // например Profiles

    // Смена токена: один переподключающий цикл, а не по циклу на потребителя
    appStore.token = 'tok2';
    await vue.nextTick();

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toContain('tok2');

    // Повторная смена порта — снова ровно один новый сокет
    appStore.port = 3001;
    await vue.nextTick();
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances[1].url).toContain('3001');
  });

  it('присвоение того же значения port не вызывает переподключение', async () => {
    const { useWebSocket, useAppStore } = await loadModule();
    const appStore = useAppStore();
    appStore.port = 3000;
    appStore.token = 'tok';

    useWebSocket();
    appStore.port = 3000; // то же значение — watcher не срабатывает
    await vue.nextTick();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('источник: refcount на unmount, общий сокет, watchers в detached scope', () => {
    const src = readFileSync(
      new URL('../../gui/src/renderer/composables/useWebSocket.js', import.meta.url), 'utf-8'
    );
    // закрытие только последним потребителем
    expect(src).toContain('if (subscribers <= 0) disconnect()');
    expect(src).toMatch(/subscribers \+= 1/);
    expect(src).toMatch(/subscribers -= 1/);
    // watchers вне scope компонентов
    expect(src).toContain('effectScope(true)');
    expect(src).not.toMatch(/onUnmounted\(\(\) => disconnect\(\)\)/);
    // состояние сокета — на уровне модуля
    expect(src).toMatch(/^const connected = ref\(false\);/m);
    expect(src).toMatch(/^let ws = null;/m);
  });
});
