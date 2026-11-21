import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isRateLimitExempt } from '../../src/core/app.js';

describe('rate limit exempt (фикс keyboard-sync 429)', () => {
  it('os-keyboard исключён из общего лимитера', () => {
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/multi-control/os-keyboard' })).toBe(true);
  });

  it('health исключён', () => {
    expect(isRateLimitExempt({ baseUrl: '', path: '/health' })).toBe(true);
  });

  it('остальные /api маршруты лимитируются', () => {
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/profiles' })).toBe(false);
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/multi-control/start' })).toBe(false);
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/settings/automation' })).toBe(false);
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/browser/123/start' })).toBe(false);
  });

  it('похожие, но другие пути не исключаются', () => {
    expect(isRateLimitExempt({ baseUrl: '/api', path: '/multi-control/os-keyboard-extra' })).toBe(false);
    // Полный путь в path (без baseUrl) — тот же целевой маршрут, исключается.
    expect(isRateLimitExempt({ baseUrl: '', path: '/api/multi-control/os-keyboard' })).toBe(true);
    expect(isRateLimitExempt({})).toBe(false);
  });

  it('limiter реально использует предикат', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/app.js'), 'utf8');
    expect(src).toContain('skip: isRateLimitExempt');
  });
});
