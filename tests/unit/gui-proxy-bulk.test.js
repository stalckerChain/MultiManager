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

describe('ТЗ-16 п.10: распределение прокси выбранным аккаунтам (GUI)', () => {
  const profilesPath = 'gui/src/renderer/views/Profiles.vue';
  const previewPath = 'gui/src/renderer/components/ProxyPreviewModal.vue';
  const i18n = (loc) => `gui/src/renderer/i18n/${loc}.json`;

  it('Profiles: кнопка в bulk-панели disabled без выделения и открывает модалку', () => {
    const vue = read(profilesPath);
    expect(vue).toMatch(
      /:disabled="selectedRowKeys\.length === 0" @click="openProxyDistribute">\{\{ t\('proxies\.distributeSelected'\)\s*\}\}/
    );
  });

  it('Profiles: модалка выбора — radio источника, галка «только без прокси», счётчик, «Далее»', () => {
    const vue = read(profilesPath);
    expect(vue).toContain("t('proxies.distributeSelectedCount'");
    expect(vue).toContain('<a-radio value="all">');
    expect(vue).toContain('<a-radio value="used">');
    expect(vue).toContain("proxyDistOnlyWithoutProxy");
    expect(vue).toContain("t('common.next')");
  });

  it('Profiles: превью получает выборку, подтверждение дистрибьютит с опциями', () => {
    const vue = read(profilesPath);
    expect(vue).toMatch(/<ProxyPreviewModal[^>]*:profile-ids="proxyDistIds"/s);
    expect(vue).toMatch(/:only-without-proxy="proxyDistOnlyWithoutProxy"/);
    const i = vue.indexOf('async function confirmProxyDistribution');
    expect(i).toBeGreaterThan(-1);
    const seg = vue.slice(i, i + 700);
    expect(seg).toContain('proxiesStore.distributeProxies(');
    expect(seg).toContain('profileIds: proxyDistIds.value');
    expect(seg).toContain('onlyWithoutProxy: proxyDistOnlyWithoutProxy.value');
  });

  it('Profiles: снимок выделения при открытии (выборка не меняется под модалкой)', () => {
    const vue = read(profilesPath);
    const i = vue.indexOf('function openProxyDistribute');
    expect(i).toBeGreaterThan(-1);
    expect(vue.slice(i, i + 400)).toContain('[...selectedRowKeys.value]');
  });

  it('ProxyPreviewModal: пропсы profileIds/onlyWithoutProxy уходят в preview', () => {
    const vue = read(previewPath);
    expect(vue).toContain('profileIds: { type: Array, default: () => [] }');
    expect(vue).toContain('onlyWithoutProxy: { type: Boolean, default: false }');
    const i = vue.indexOf('await proxiesStore.previewProxies(');
    expect(i).toBeGreaterThan(-1);
    const seg = vue.slice(i, i + 250);
    expect(seg).toContain('profileIds: props.profileIds');
    expect(seg).toContain('onlyWithoutProxy: props.onlyWithoutProxy');
  });

  it('ProxyPreviewModal: при восстановлении активной операции сверяется выборка', () => {
    const vue = read(previewPath);
    expect(vue).toContain('function matchesSelection');
    const i = vue.indexOf('async function loadActiveOperation');
    expect(vue.slice(i, i + 500)).toContain('matchesSelection(item)');
    expect(vue.slice(vue.indexOf('ALREADY_RUNNING'), vue.indexOf('ALREADY_RUNNING') + 600))
      .toContain('matchesSelection(existing)');
  });

  it('i18n: ключи распределения выбранным есть во всех локалях', () => {
    const keys = [
      'distributeSelected', 'distributeSelectTitle', 'distributeSelectedCount',
      'distributeSource', 'distributeSourceAll', 'distributeSourceUsed', 'distributeOnlyWithout',
    ];
    for (const loc of ['ru', 'en', 'zh']) {
      const json = JSON.parse(read(i18n(loc)));
      for (const k of keys) {
        expect(json.proxies[k], `${loc}.proxies.${k}`).toBeTruthy();
      }
      expect(json.common.next, `${loc}.common.next`).toBeTruthy();
    }
  });
});
