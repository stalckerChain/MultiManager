import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? '.', '../..');
function read(rel) {
  return readFileSync(resolve(root, rel), 'utf-8');
}

const modalPath = 'gui/src/renderer/views/ProfileModal.vue';

describe('ТЗ-16 п.5: очистка прокси у аккаунта (ProfileModal)', () => {
  it('handleOk нормализует undefined → null, чтобы бэкенд очистил прокси', () => {
    const vue = read(modalPath);
    const i = vue.indexOf('function handleOk');
    expect(i).toBeGreaterThan(-1);
    const seg = vue.slice(i, i + 900);
    expect(seg).toContain('payload.proxy_id === undefined');
    expect(seg).toMatch(/payload\.proxy_id = null/);
  });

  it('select прокси имеет allow-clear (снятие крестиком)', () => {
    const vue = read(modalPath);
    expect(vue).toMatch(/<a-select v-model:value="form\.proxy_id"[^>]*allow-clear/);
  });

  it('бэкенд: PUT /api/profiles/:id чистит прокси по null', () => {
    const api = read('src/api/profiles.js');
    expect(api).toContain('proxy_id: proxy_id !== undefined ? proxy_id : profile.proxy_id');
    const validate = read('src/api/validate.js');
    expect(validate).toMatch(/proxy_id: z\.number\(\)\.int\(\)\.positive\(\)\.nullable\(\)\.optional\(\)/);
  });
});
