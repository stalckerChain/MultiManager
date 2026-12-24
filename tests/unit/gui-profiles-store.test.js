import { describe, it, expect, vi, beforeEach } from 'vitest';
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
import { useProfilesStore } from '../../gui/src/renderer/stores/profiles.js';

describe('ТЗ-19 шаг 5: profiles store — stale-while-revalidate', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('первый вход: loading активен во время запроса, данные загружаются', async () => {
    let resolveGet;
    client.get.mockReturnValue(new Promise((resolve) => { resolveGet = resolve; }));
    const store = useProfilesStore();

    const pending = store.fetchAll();
    expect(store.loading).toBe(true);

    resolveGet({ data: [{ id: 'p1', name: 'auto_001' }] });
    await pending;
    expect(store.loading).toBe(false);
    expect(store.profiles).toHaveLength(1);
  });

  it('повторное обновление: таблица без спиннера, данные обновляются в фоне', async () => {
    client.get.mockResolvedValueOnce({ data: [{ id: 'p1' }] });
    const store = useProfilesStore();
    await store.fetchAll();
    expect(store.loading).toBe(false);

    let resolveGet;
    client.get.mockReturnValueOnce(new Promise((resolve) => { resolveGet = resolve; }));
    const pending = store.fetchAll();
    // во время фонового запроса спиннер не показывается
    expect(store.loading).toBe(false);

    resolveGet({ data: [{ id: 'p1' }, { id: 'p2' }] });
    await pending;
    expect(store.profiles).toHaveLength(2);
  });

  it('ошибка фонового обновления не затирает существующие данные', async () => {
    client.get.mockResolvedValueOnce({ data: [{ id: 'p1' }] });
    const store = useProfilesStore();
    await store.fetchAll();

    client.get.mockRejectedValueOnce(new Error('Network error'));
    await store.fetchAll();

    expect(store.profiles).toHaveLength(1);
    expect(store.loading).toBe(false);
  });

  it('ошибка первого запроса: пустой список + loading снят', async () => {
    client.get.mockRejectedValueOnce(new Error('Network error'));
    const store = useProfilesStore();
    await store.fetchAll();

    expect(store.profiles).toEqual([]);
    expect(store.loading).toBe(false);
  });
});
