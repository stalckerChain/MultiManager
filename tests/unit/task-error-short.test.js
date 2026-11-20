import { describe, it, expect } from 'vitest';
import { shortTaskError } from '../../gui/src/renderer/utils/task-error.js';

describe('shortTaskError (ТЗ-11 шаг 2)', () => {
  it('returns empty string for null/undefined/non-string/blank', () => {
    expect(shortTaskError(null)).toBe('');
    expect(shortTaskError(undefined)).toBe('');
    expect(shortTaskError(42)).toBe('');
    expect(shortTaskError('   \n  ')).toBe('');
  });

  it('returns short single-line message unchanged', () => {
    expect(shortTaskError('Proxy connection refused')).toBe('Proxy connection refused');
  });

  it('trims surrounding whitespace', () => {
    expect(shortTaskError('  error text  \n')).toBe('error text');
  });

  it('takes only the first line of a multiline message and adds ellipsis', () => {
    const msg = 'First line summary\nTraceback details\nMore details';
    expect(shortTaskError(msg)).toBe('First line summary…');
  });

  it('truncates long first line to limit with ellipsis', () => {
    const msg = 'x'.repeat(300);
    const short = shortTaskError(msg, 160);
    expect(short.length).toBe(161); // 160 + «…»
    expect(short.endsWith('…')).toBe(true);
  });

  it('respects custom limit', () => {
    expect(shortTaskError('abcdefghij', 5)).toBe('abcde…');
  });

  it('no ellipsis when first line equals whole trimmed message', () => {
    expect(shortTaskError('single line')).toBe('single line');
  });

  it('handles CRLF line endings', () => {
    expect(shortTaskError('line one\r\nline two')).toBe('line one…');
  });

  it('skips nothing when first line is empty but message has content', () => {
    // первая строка пустая → краткий текст пустой, но многострочность не теряется:
    // full.trim() убирает ведущие пустые строки, поэтому первая содержательная строка wins
    expect(shortTaskError('\n\nreal error\nrest')).toBe('real error…');
  });
});
