import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? '.', '../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');

const modalSrc = read('gui/src/renderer/components/AccountSetupModal.vue');
const apiSrc = read('src/api/account-setup.js');

// Баг 2 (1.13.1): коллизия имён между датасетами (глобальный seed store) —
// вместо падения «Requested account name already exists» модалка получает
// занятые имена и следующий свободный номер, выставляет номер в поле и ждёт
// ЯВНОГО подтверждения запуска пользователем (без автосдвига и автозапуска).
describe('коллизия имён: structured failed event в account-setup API', () => {
  it('id-less failed-событие копирует conflicts и next_start_number', () => {
    expect(apiSrc).toContain('Array.isArray(event.conflicts)');
    expect(apiSrc).toContain('Number.isInteger(event.next_start_number)');
  });

  it('publicOperation не отрезает новые поля (они не секретны)', () => {
    const { publicOperation } = require('../../src/api/account-setup');
    const op = publicOperation({
      id: 'a', status: 'failed', stage: 'failed', error: 'Requested account name already exists',
      conflicts: ['auto_004'], next_start_number: 15, password: 'secret', child: { pid: 1 },
    });
    expect(op.conflicts).toEqual(['auto_004']);
    expect(op.next_start_number).toBe(15);
    expect(op.password).toBeUndefined();
    expect(op.child).toBeUndefined();
  });
});

describe('коллизия имён: AccountSetupModal выставляет номер и ждёт подтверждения', () => {
  it('при failed с next_start_number поле обновляется', () => {
    expect(modalSrc).toContain("data.status === 'failed' && Number.isInteger(data.next_start_number)");
    expect(modalSrc).toContain('form.start_number = to');
  });

  it('пользователю показывается сообщение (message.warning) с занятыми именами', () => {
    expect(modalSrc).toContain('message.warning(t(\'profiles.setup.numberShifted\'');
    expect(modalSrc).toContain('conflicts');
  });

  it('автозапуска нет: после failed только stopPolling и emit, повторный POST делает пользователь', () => {
    const i = modalSrc.indexOf('async function refresh()');
    expect(i).toBeGreaterThan(-1);
    const seg = modalSrc.slice(i, modalSrc.indexOf('async function loadActiveOperation'));
    // внутри ветки failed нет client.post — запуск только по кнопке Start
    expect(seg).not.toContain('client.post');
    expect(seg).toContain('stopPolling()');
  });

  it('i18n: ключ numberShifted есть во всех локалях с {{conflicts}} и {{to}}', () => {
    for (const lng of ['ru', 'en', 'zh']) {
      const json = JSON.parse(read(`gui/src/renderer/i18n/${lng}.json`));
      const key = json.profiles?.setup?.numberShifted;
      expect(key, `missing numberShifted in ${lng}`).toBeTruthy();
      expect(key).toContain('{{conflicts}}');
      expect(key).toContain('{{to}}');
    }
  });
});
