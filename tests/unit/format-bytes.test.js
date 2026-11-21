import { describe, it, expect } from 'vitest';
import { formatBytes } from '../../gui/src/renderer/utils/format-bytes.js';

describe('formatBytes (ТЗ-12 шаг 2)', () => {
  it('байты и границы', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
  });

  it('KB/MB/GB/TB', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576)).toBe('1.0 MB');
    expect(formatBytes(1073741824)).toBe('1.0 GB');
    expect(formatBytes(1099511627776)).toBe('1.0 TB');
    expect(formatBytes(5 * 1099511627776)).toBe('5.0 TB');
  });

  it('>=100 — без дробной части', () => {
    expect(formatBytes(150 * 1024)).toBe('150 KB');
    expect(formatBytes(250 * 1048576)).toBe('250 MB');
  });

  it('невалидное — прочерк', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(NaN)).toBe('—');
    expect(formatBytes(-5)).toBe('—');
    expect(formatBytes('abc')).toBe('—');
  });
});
