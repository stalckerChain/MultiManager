import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { setActivePinia, createPinia } from 'pinia';

vi.mock('../../gui/src/renderer/api/client.js', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

import client from '../../gui/src/renderer/api/client.js';
import { useAutomationStore } from '../../gui/src/renderer/stores/automation.js';
import { createPageSizeStore } from '../../gui/src/renderer/utils/page-size.js';

function read(rel) {
  return readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf-8');
}

describe('ТЗ-19 шаг 7: automation store — страницы и replace', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('fetchRuns(page>1, replace) заменяет список (смена страницы в Runs)', async () => {
    const store = useAutomationStore();
    client.get.mockResolvedValueOnce({ data: { items: [{ id: 'r1' }, { id: 'r2' }], total: 120, page: 1 } });
    await store.fetchRuns(1, 50);
    expect(store.runs).toHaveLength(2);

    client.get.mockResolvedValueOnce({ data: { items: [{ id: 'r101' }], total: 120, page: 2 } });
    await store.fetchRuns(2, 50, { replace: true });
    expect(store.runs).toHaveLength(1);
    expect(store.runs[0].id).toBe('r101');
    expect(store.runsPage).toBe(2);
    expect(store.runsTotal).toBe(120);
  });

  it('fetchRuns(page>1) без replace дописывает в конец («Ещё» в Истории)', async () => {
    const store = useAutomationStore();
    client.get.mockResolvedValueOnce({ data: { items: [{ id: 'r1' }], total: 3, page: 1 } });
    await store.fetchRuns(1, 1);
    client.get.mockResolvedValueOnce({ data: { items: [{ id: 'r2' }], total: 3, page: 2 } });
    await store.fetchRuns(2, 1);
    expect(store.runs.map((r) => r.id)).toEqual(['r1', 'r2']);
  });

  it('fetchRuns(1, limit) всегда заменяет и запоминает размер страницы', async () => {
    const store = useAutomationStore();
    client.get.mockResolvedValue({ data: { items: [{ id: 'r1' }], total: 77, page: 1 } });
    await store.fetchRuns(1, 100);
    expect(store.runsPageSize).toBe(100);
    expect(store.runsTotal).toBe(77);
    expect(client.get).toHaveBeenCalledWith('/api/runs', { params: { page: 1, limit: 100 } });
  });

  it('ошибка fetchRuns не трогает состояние страницы', async () => {
    const store = useAutomationStore();
    client.get.mockResolvedValueOnce({ data: { items: [{ id: 'r1' }], total: 1, page: 1 } });
    await store.fetchRuns(1, 50);
    client.get.mockRejectedValueOnce(new Error('down'));
    await store.fetchRuns(2, 50, { replace: true });
    expect(store.runsPage).toBe(1);
    expect(store.runs).toHaveLength(1);
    expect(store.runsError).toBe(true);
  });
});

describe('ТЗ-19 шаг 7: page-size — маркер «Все»', () => {
  beforeEach(() => {
    const data = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("маркер 'all' в allowed → возвращается строкой 'all', не NaN", () => {
    const store = createPageSizeStore('multimanager.matrix.pageSize', {
      allowed: ['100', '250', '500', 'all'],
      fallback: '500',
    });
    store.set('all');
    expect(store.get()).toBe('all');
    store.set(500);
    expect(store.get()).toBe(500);
  });

  it("старое сохранённое 50 вне нового списка матрицы → fallback '500'", () => {
    const store = createPageSizeStore('multimanager.matrix.pageSize', {
      allowed: ['100', '250', '500', 'all'],
      fallback: '500',
    });
    store.set(50);
    expect(store.get()).toBe('500');
  });

  it('PAGE_SIZES включает 250 (для Profiles)', () => {
    const store = createPageSizeStore('multimanager.profiles.pageSize');
    store.set(250);
    expect(store.get()).toBe(250);
  });
});

describe('ТЗ-19 шаг 7: страницы — пагинация в источниках', () => {
  it('Runs: a-pagination 50/100 и обновление текущей страницы', () => {
    const runs = read('gui/src/renderer/views/AutomationRuns.vue');
    expect(runs).toContain('<a-pagination');
    expect(runs).toContain(":page-size-options=\"['50', '100']\"");
    expect(runs).toContain("createPageSizeStore('multimanager.runs.pageSize'");
    expect(runs).toContain('fetchRuns(store.runsPage, store.runsPageSize, { replace: true })');
    // WS-троттлинг обновляет текущую страницу, а не первую
    const ws = read('gui/src/renderer/composables/useWebSocket.js');
    expect(ws).toContain('store.fetchRuns(store.runsPage, store.runsPageSize, { replace: true })');
  });

  it('Матрица: свой селект 100/250/500/Все, дефолт 500', () => {
    const matrix = read('gui/src/renderer/views/AutomationMatrix.vue');
    expect(matrix).toContain('handlePageSizeChange');
    expect(matrix).toContain('<a-select-option value="500">');
    expect(matrix).toContain("fallback: '500'");
    expect(matrix).toContain("t('common.all')");
  });

  it('Профили: 250 в опциях; все три локали содержат common.all', () => {
    const profiles = read('gui/src/renderer/views/Profiles.vue');
    expect(profiles).toMatch(/pageSizeOptions:\s*\['10',\s*'20',\s*'50',\s*'100',\s*'250'\]/);
    for (const locale of ['ru', 'en', 'zh']) {
      const json = JSON.parse(read(`gui/src/renderer/i18n/${locale}.json`));
      expect(typeof json.common.all).toBe('string');
      expect(json.common.all.length).toBeGreaterThan(0);
    }
  });
});
