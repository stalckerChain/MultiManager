import { describe, it, expect, vi } from 'vitest';

const captured = vi.hoisted(() => ({ onRejected: null }));

vi.mock('axios', () => ({
  default: {
    create: () => ({
      interceptors: {
        request: { use: vi.fn() },
        response: {
          use: (_onOk, onErr) => { captured.onRejected = onErr; },
        },
      },
    }),
  },
}));

// Реальный client.js: перехватываем его response-интерсептор через мок axios.
import '../../gui/src/renderer/api/client.js';

describe('client response interceptor', () => {
  it('пробрасывает details конфликта email в объект ошибки', async () => {
    const axiosError = {
      message: 'Request failed with status code 409',
      response: {
        status: 409,
        data: {
          error: 'Email уже назначен другому профилю',
          code: 'EMAIL_ALREADY_ASSIGNED',
          details: { email: 'dup@example.com', owner: { id: 'p1', name: 'auto_001' } },
        },
      },
    };
    await expect(captured.onRejected(axiosError)).rejects.toMatchObject({
      message: 'Email уже назначен другому профилю',
      code: 'EMAIL_ALREADY_ASSIGNED',
      status: 409,
      details: { email: 'dup@example.com', owner: { id: 'p1', name: 'auto_001' } },
    });
  });

  it('пробрасывает details[] валидации 400', async () => {
    const axiosError = {
      message: 'Request failed with status code 400',
      response: {
        status: 400,
        data: { error: 'Ошибка валидации', details: [{ field: 'name', message: 'name обязателен' }] },
      },
    };
    const err = await captured.onRejected(axiosError).catch((e) => e);
    expect(err.details).toEqual([{ field: 'name', message: 'name обязателен' }]);
    expect(err.status).toBe(400);
    expect(err.code).toBe('ERR_UNKNOWN');
  });

  it('сетевая ошибка: details не выдумывается', async () => {
    const err = await captured.onRejected(new Error('Network Error')).catch((e) => e);
    expect(err.details).toBeUndefined();
    expect(err.message).toBe('Network Error');
  });
});
