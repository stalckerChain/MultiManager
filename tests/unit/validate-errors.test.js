import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const { validate, accountSetupSchema, profileCreateSchema, profileBatchSchema } = require('../../src/api/validate');

// Баг 1 (1.13.1): ошибка валидации должна ЯВНО называть все невалидные поля —
// раньше текст был безликим («Ошибка валидации»), а рендереры показывали
// только err.response.data.error (например, AccountSetupModal при создании
// пачки без пароля Zerion).
function run(schema, body) {
  const req = { body };
  const res = {
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.payload = obj; return this; },
  };
  let nextCalled = false;
  validate(schema)(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

describe('validate(): агрегация полей в текст ошибки', () => {
  it('создание пачки без пароля: error называет поле password (сценарий пользователя)', () => {
    const { res, nextCalled } = run(accountSetupSchema, {
      mode: 'create',
      count: 5,
      timezone: 'UTC',
      extension_id: 'ext-zerion',
      password: '',
    });
    expect(nextCalled).toBe(false);
    expect(res.statusCode).toBe(400);
    expect(res.payload.error).toContain('Ошибка валидации');
    expect(res.payload.error).toContain('password');
    expect(res.payload.details.some(d => d.field === 'password')).toBe(true);
  });

  it('несколько невалидных полей — все перечислены в error', () => {
    const { res } = run(profileCreateSchema, { name: '', platform: 'amiga' });
    expect(res.payload.error).toContain('name');
    expect(res.payload.error).toContain('platform');
    // details сохраняется для детального показа
    const fields = res.payload.details.map(d => d.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'platform']));
  });

  it('поле с несколькими нарушениями перечисляется один раз', () => {
    const schema = z.object({ a: z.string() }).superRefine((data, ctx) => {
      if (data.a.length < 5) {
        ctx.addIssue({ code: 'custom', path: ['a'], message: 'first' });
        ctx.addIssue({ code: 'custom', path: ['a'], message: 'second' });
      }
    });
    const { res } = run(schema, { a: 'ab' });
    expect(res.payload.error).toBe('Ошибка валидации: a');
    expect(res.payload.details.length).toBe(2);
    expect(res.payload.details.every(d => d.field === 'a')).toBe(true);
  });

  it('валидное тело проходит: next вызван, body заменён результатом', () => {
    const { req, res, nextCalled } = run(profileCreateSchema, {
      name: 'auto_001',
      platform: 'windows',
      timezone: 'UTC',
    });
    expect(nextCalled).toBe(true);
    expect(res.payload).toBeNull();
    expect(req.body.name).toBe('auto_001');
  });

  it('батч: индексированные пути попадают в error (accounts.0.platform)', () => {
    const { res } = run(profileBatchSchema, { accounts: [{ name: 'x' }] });
    expect(res.payload.error).toContain('accounts.0.platform');
  });
});
