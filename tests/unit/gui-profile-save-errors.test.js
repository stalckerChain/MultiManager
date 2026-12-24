import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('ant-design-vue', () => ({
  notification: { error: vi.fn() },
  message: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../gui/src/renderer/api/client.js', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

import { notification } from 'ant-design-vue';
import client from '../../gui/src/renderer/api/client.js';
import { useProfilesStore } from '../../gui/src/renderer/stores/profiles.js';
import { showProfileSaveError } from '../../gui/src/renderer/utils/profile-save-error.js';
import i18next from '../../gui/src/renderer/i18n/index.js';

const root = resolve(import.meta.dirname ?? '.', '../..');
function read(rel) {
  return readFileSync(resolve(root, rel), 'utf-8');
}

function fnBody(src, name) {
  const m = src.match(new RegExp(`async function ${name}\\([^)]*\\) \\{([\\s\\S]*?)\\n\\}`));
  return m ? m[1] : null;
}

function emailTakenError() {
  return Object.assign(new Error('Email уже назначен другому профилю'), {
    code: 'EMAIL_ALREADY_ASSIGNED',
    details: { email: 'stalckertaiko@gmail.com', owner: { id: 'p1', name: 'auto_042' } },
  });
}

describe('profiles store: ошибки сохранения пробрасываются', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('create пробрасывает ошибку с code и details', async () => {
    client.post.mockRejectedValue(emailTakenError());
    const store = useProfilesStore();
    await expect(store.create({ name: 'x', platform: 'windows', timezone: 'UTC' })).rejects.toMatchObject({
      code: 'EMAIL_ALREADY_ASSIGNED',
      details: { email: 'stalckertaiko@gmail.com', owner: { id: 'p1', name: 'auto_042' } },
    });
    expect(store.profiles.length).toBe(0);
  });

  it('update пробрасывает ошибку с code и details', async () => {
    client.put.mockRejectedValue(emailTakenError());
    const store = useProfilesStore();
    await expect(store.update('p1', { name: 'x' })).rejects.toMatchObject({ code: 'EMAIL_ALREADY_ASSIGNED' });
    expect(store.profiles.length).toBe(0);
  });
});

describe('showProfileSaveError', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('дубль email: popup с именем аккаунта-владельца (ru)', async () => {
    await i18next.changeLanguage('ru');
    showProfileSaveError(emailTakenError());
    expect(notification.error).toHaveBeenCalledTimes(1);
    const arg = notification.error.mock.calls[0][0];
    expect(arg.message).toBe('Не удалось сохранить профиль');
    expect(arg.description).toContain('auto_042');
    expect(arg.description).toContain('stalckertaiko@gmail.com');
    expect(arg.description).toContain('занят аккаунтом');
  });

  it('дубль email без владельца: показывается только email', async () => {
    await i18next.changeLanguage('ru');
    const err = Object.assign(new Error('Email уже назначен другому профилю'), {
      code: 'EMAIL_ALREADY_ASSIGNED',
      details: { email: 'dup@example.com', owner: null },
    });
    showProfileSaveError(err);
    const arg = notification.error.mock.calls[0][0];
    expect(arg.description).toContain('dup@example.com');
  });

  it('400 валидация: текст сервера + первая деталь поля, без code/status', async () => {
    await i18next.changeLanguage('ru');
    const err = Object.assign(new Error('Ошибка валидации'), {
      code: 'ERR_UNKNOWN',
      status: 400,
      details: [{ field: 'name', message: 'name обязателен' }],
    });
    showProfileSaveError(err);
    const arg = notification.error.mock.calls[0][0];
    expect(arg.description).toContain('Ошибка валидации');
    expect(arg.description).toContain('name обязателен');
    expect(arg.description).not.toContain('ERR_UNKNOWN');
    expect(arg.description).not.toContain('400');
  });

  it('400 валидация: показываются ВСЕ детали полей, а не только первая (баг 1)', async () => {
    await i18next.changeLanguage('ru');
    const err = Object.assign(new Error('Ошибка валидации'), {
      status: 400,
      details: [
        { field: 'name', message: 'name обязателен' },
        { field: 'timezone', message: 'timezone обязателен' },
        { field: 'proxy_id', message: 'proxy_id должен быть положительным числом' },
      ],
    });
    showProfileSaveError(err);
    const arg = notification.error.mock.calls[0][0];
    expect(arg.description).toContain('name обязателен');
    expect(arg.description).toContain('timezone обязателен');
    expect(arg.description).toContain('proxy_id должен быть положительным числом');
  });

  it('400: поля уже перечислены в тексте сервера — не дублируются в деталях', async () => {
    await i18next.changeLanguage('ru');
    const err = Object.assign(new Error('Ошибка валидации: name, timezone'), {
      status: 400,
      details: [
        { field: 'name', message: 'name обязателен' },
        { field: 'timezone', message: 'timezone обязателен' },
      ],
    });
    showProfileSaveError(err);
    const arg = notification.error.mock.calls[0][0];
    expect(arg.description).toContain('Ошибка валидации: name, timezone');
    expect(arg.description).toContain('name обязателен');
    expect(arg.description).toContain('timezone обязателен');
    // названия полей не дублируются после двоеточия
    expect(arg.description).not.toContain('name: name обязателен');
  });

  it('сетевая ошибка: показывается только текст ошибки', async () => {
    await i18next.changeLanguage('ru');
    showProfileSaveError(new Error('Network Error'));
    const arg = notification.error.mock.calls[0][0];
    expect(arg.description).toBe('Network Error');
  });

  it('en: дубль email на английском', async () => {
    await i18next.changeLanguage('en');
    showProfileSaveError(emailTakenError());
    const arg = notification.error.mock.calls[0][0];
    expect(arg.message).toBe('Failed to save profile');
    expect(arg.description).toContain('already taken by account');
    expect(arg.description).toContain('auto_042');
  });
});

describe('views: handleSave показывает ошибку и не закрывает модалку', () => {
  const profiles = read('gui/src/renderer/views/Profiles.vue');
  const proxies = read('gui/src/renderer/views/Proxies.vue');

  it('Profiles.handleSave: try/catch + showProfileSaveError, модалка закрывается только при успехе', () => {
    const body = fnBody(profiles, 'handleSave');
    expect(body).toMatch(/try \{/);
    expect(body).toMatch(/await profilesStore\.(update|create)\(/);
    expect(body).toMatch(/modalOpen\.value = false/);
    const catchBlock = body.match(/catch \(err\) \{([\s\S]*?)\}/)[1];
    expect(catchBlock).toContain('showProfileSaveError(err)');
    expect(catchBlock).not.toMatch(/modalOpen/);
  });

  it('Profiles.handleOneClick: ошибка создания тоже показывается', () => {
    const body = fnBody(profiles, 'handleOneClick');
    expect(body).toMatch(/showProfileSaveError\(err\)/);
  });

  it('Proxies.handleSaveProfile: тот же паттерн, profileModalOpen', () => {
    const body = fnBody(proxies, 'handleSaveProfile');
    expect(body).toMatch(/try \{/);
    expect(body).toMatch(/await profilesStore\.update\(/);
    expect(body).toMatch(/profileModalOpen\.value = false/);
    const catchBlock = body.match(/catch \(err\) \{([\s\S]*?)\}/)[1];
    expect(catchBlock).toContain('showProfileSaveError(err)');
    expect(catchBlock).not.toMatch(/profileModalOpen/);
  });
});
