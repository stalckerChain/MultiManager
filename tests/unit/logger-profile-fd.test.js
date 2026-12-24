import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createProfileLogger,
  closeProfileLogger,
  closeAllProfileLoggers,
} from '../../src/logger';

const root = resolve(import.meta.dirname ?? '.', '../..');

// Фикс утечки файловых дескрипторов: pino.destination держит fd открытым,
// раньше каждый вызов createProfileLogger создавал новый дескриптор без
// закрытия — при большом числе стартов/остановок лимит FD исчерпывался и
// профили переставали запускаться.
describe('профильные логгеры: кэш FD вместо утечки', () => {
  afterEach(() => {
    closeAllProfileLoggers();
  });

  it('повторный createProfileLogger того же профиля возвращает тот же экземпляр (один fd)', () => {
    const a = createProfileLogger('fd_cache_p1');
    const b = createProfileLogger('fd_cache_p1');
    expect(a).toBe(b);
  });

  it('разные профили — разные экземпляры', () => {
    const a = createProfileLogger('fd_cache_p2');
    const b = createProfileLogger('fd_cache_p3');
    expect(a).not.toBe(b);
  });

  it('запись через кэшированный логгер работает', () => {
    const logger = createProfileLogger('fd_cache_p4');
    expect(() => logger.info({ test: true }, 'fd cache write')).not.toThrow();
    // повторная запись тем же экземпляром — тоже без ошибок
    expect(() => logger.info('second write')).not.toThrow();
  });

  it('closeProfileLogger убирает из кэша: следующий create открывает новый экземпляр', () => {
    const before = createProfileLogger('fd_cache_p5');
    closeProfileLogger('fd_cache_p5');
    const after = createProfileLogger('fd_cache_p5');
    expect(after).not.toBe(before);
    // запись новым экземпляром после переоткрытия — работает
    expect(() => after.info('after reopen')).not.toThrow();
  });

  it('closeProfileLogger идемпотентен: повторный вызов и неизвестный id не бросают', () => {
    createProfileLogger('fd_cache_p6');
    expect(() => closeProfileLogger('fd_cache_p6')).not.toThrow();
    expect(() => closeProfileLogger('fd_cache_p6')).not.toThrow();
    expect(() => closeProfileLogger('never_created_id')).not.toThrow();
  });

  it('closeAllProfileLoggers закрывает все: после вызова кэш пуст', () => {
    const a = createProfileLogger('fd_all_p1');
    const b = createProfileLogger('fd_all_p2');
    closeAllProfileLoggers();
    // закрытые экземпляры больше не возвращаются из кэша
    expect(createProfileLogger('fd_all_p1')).not.toBe(a);
    expect(createProfileLogger('fd_all_p2')).not.toBe(b);
  });
});

// Регрессия бага 1.13.1 (SonicBoom destroyed): закрытие дескриптора не должно
// превращать последующие записи (child.on('exit') после cleanupProfile/stop)
// в исключение, убивающее core.
describe('запись после закрытия профильного логгера не бросает', () => {
  afterEach(() => {
    closeAllProfileLoggers();
  });

  it('stale-экземпляр пишет без исключения после closeProfileLogger', () => {
    const stale = createProfileLogger('fd_stale_p1');
    closeProfileLogger('fd_stale_p1');
    // В pino 9 запись в логгер с закрытым dest бросает «SonicBoom destroyed»;
    // после перевода в silent — no-op.
    expect(() => stale.info({ profileId: 'fd_stale_p1' }, 'exit after close')).not.toThrow();
    expect(() => stale.error({ profileId: 'fd_stale_p1' }, 'exit after close')).not.toThrow();
  });

  it('после закрытия следующий create даёт рабочий новый экземпляр', () => {
    const stale = createProfileLogger('fd_stale_p2');
    closeProfileLogger('fd_stale_p2');
    const fresh = createProfileLogger('fd_stale_p2');
    expect(fresh).not.toBe(stale);
    expect(() => fresh.info('reopened write')).not.toThrow();
  });
});

describe('обработчики событий процесса профиля защищены от записи в закрытый логгер', () => {
  const browserSrc = readFileSync(resolve(root, 'src/api/browser.js'), 'utf8');
  const indexSrc = readFileSync(resolve(root, 'src/index.js'), 'utf8');

  it("child.on('exit'): запись profileLogger обёрнута в try/catch", () => {
    const i = browserSrc.indexOf("child.on('exit', (code, signal) => {");
    expect(i).toBeGreaterThan(-1);
    const seg = browserSrc.slice(i, i + 1600);
    expect(seg).toContain('try {');
    expect(seg).toContain('catch { /* ignore */ }');
  });

  it("child.on('error'): запись profileLogger обёрнута в try/catch", () => {
    const i = browserSrc.indexOf("child.on('error', (err) => {");
    expect(i).toBeGreaterThan(-1);
    const seg = browserSrc.slice(i, i + 900);
    expect(seg).toContain('try {');
  });

  it('core имеет страховочный uncaughtException/unhandledRejection', () => {
    expect(indexSrc).toContain("process.on('uncaughtException'");
    expect(indexSrc).toContain("process.on('unhandledRejection'");
  });
});

describe('вызовы закрытия логгеров на путях остановки профиля', () => {
  const browserSrc = readFileSync(resolve(root, 'src/api/browser.js'), 'utf8');

  it('cleanupProfile (смерть процесса) закрывает логгер', () => {
    const i = browserSrc.indexOf('function cleanupProfile');
    expect(i).toBeGreaterThan(-1);
    const seg = browserSrc.slice(i, i + 900);
    expect(seg).toContain('closeProfileLogger(profileId)');
  });

  it('stopProfile закрывает логгер после graceful close', () => {
    const i = browserSrc.indexOf('async function stopProfile');
    expect(i).toBeGreaterThan(-1);
    const seg = browserSrc.slice(i, i + 1400);
    expect(seg).toContain('closeProfileLogger(profileId)');
  });

  it('shutdown закрывает все логгеры', () => {
    expect(browserSrc).toContain('closeAllProfileLoggers()');
  });
});

describe('GET /api/logs/tail: обработчик ошибки потока', () => {
  it('createReadStream имеет обработчик error (иначе — uncaught exception)', () => {
    const logsSrc = readFileSync(resolve(root, 'src/api/logs.js'), 'utf8');
    const i = logsSrc.indexOf('createReadStream');
    expect(i).toBeGreaterThan(-1);
    const seg = logsSrc.slice(i, i + 600);
    expect(seg).toContain("stream.on('error'");
  });
});
