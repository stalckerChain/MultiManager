import { describe, it, expect, afterEach } from 'vitest';

const winWindow = require('../../src/core/win-window.js');
const windowArranger = require('../../src/api/window-arranger.js');

const isWin = process.platform === 'win32';
const describeWin = isWin ? describe : describe.skip;

// Фейковый koffi: user32-функции работают по таблице окон.
function makeFakeKoffi({ windows = [], workingArea = { x: 0, y: 0, width: 1920, height: 1040 }, moveResult = true } = {}) {
  const calls = { move: [], focus: [], registered: 0, unregistered: 0 };
  const byHandle = new Map(windows.map((w) => [w.hwnd, w]));
  const impls = {
    MoveWindow: (h, x, y, w, h2, r) => { calls.move.push([h, x, y, w, h2, r]); return moveResult; },
    SetForegroundWindow: (h) => { calls.focus.push(h); return true; },
    IsWindowVisible: (h) => byHandle.get(h)?.visible !== false,
    GetWindowTextLengthW: (h) => (byHandle.get(h)?.title || '').length,
    GetWindowTextW: (h, buf) => {
      const t = byHandle.get(h)?.title || '';
      Buffer.from(t, 'utf16le').copy(buf);
      return t.length;
    },
    GetWindowThreadProcessId: (h, buf) => { buf.writeUInt32LE(byHandle.get(h)?.pid || 0, 0); return 1; },
    GetWindowRect: (h, buf) => {
      const r = byHandle.get(h)?.rect;
      if (!r) return false;
      buf.writeInt32LE(r.left, 0); buf.writeInt32LE(r.top, 4);
      buf.writeInt32LE(r.right, 8); buf.writeInt32LE(r.bottom, 12);
      return true;
    },
    EnumWindows: (cb, lp) => {
      for (const w of windows) { if (cb(w.hwnd, lp) === false) break; }
      return true;
    },
    SystemParametersInfoW: (a, b, buf) => {
      buf.writeInt32LE(workingArea.x, 0); buf.writeInt32LE(workingArea.y, 4);
      buf.writeInt32LE(workingArea.x + workingArea.width, 8);
      buf.writeInt32LE(workingArea.y + workingArea.height, 12);
      return true;
    },
  };
  const user32 = { func: (name) => impls[name] || (() => { throw new Error(`unexpected ${name}`); }) };
  const koffi = {
    load: () => user32,
    proto: (name, ret, args) => ({ name, ret, args }),
    pointer: (t) => ({ pointer: t }),
    register: (fn) => { calls.registered++; return fn; },
    unregister: () => { calls.unregistered++; },
  };
  return { koffi, calls };
}

const rect = (x, y, w, h) => ({ left: x, top: y, right: x + w, bottom: y + h });

afterEach(() => {
  winWindow.setLoaderForTesting(null);
  windowArranger.setWinWindowForTesting(null);
});

describeWin('win-window — koffi WinAPI (ТЗ-11 шаг 4)', () => {
  it('isAvailable true with a working loader; moveWindows batches calls', () => {
    const { koffi, calls } = makeFakeKoffi();
    winWindow.setLoaderForTesting(() => koffi);
    expect(winWindow.isAvailable()).toBe(true);
    const moved = winWindow.moveWindows([
      { handle: '100', x: 0, y: 0, width: 960, height: 520 },
      { handle: '200', x: 960, y: 0, width: 960, height: 520 },
      { handle: '0', x: 1, y: 1, width: 1, height: 1 }, // невалидный handle пропускается
    ]);
    expect(moved).toBe(2);
    expect(calls.move).toEqual([
      [100, 0, 0, 960, 520, true],
      [200, 960, 0, 960, 520, true],
    ]);
  });

  it('moveWindows counts only successful MoveWindow results', () => {
    const { koffi } = makeFakeKoffi({ moveResult: false });
    winWindow.setLoaderForTesting(() => koffi);
    expect(winWindow.moveWindows([{ handle: '1', x: 0, y: 0, width: 100, height: 100 }])).toBe(0);
  });

  it('focusWindow calls SetForegroundWindow with numeric handle', () => {
    const { koffi, calls } = makeFakeKoffi();
    winWindow.setLoaderForTesting(() => koffi);
    expect(winWindow.focusWindow('42')).toBe(true);
    expect(calls.focus).toEqual([42]);
    expect(winWindow.focusWindow('abc')).toBe(false);
  });

  it('getWorkingArea parses RECT buffer', () => {
    const { koffi } = makeFakeKoffi({ workingArea: { x: 0, y: 0, width: 1920, height: 1040 } });
    winWindow.setLoaderForTesting(() => koffi);
    expect(winWindow.getWorkingArea()).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  });

  it('enumWindowsByPids filters by PID and maps geometry', () => {
    const { koffi, calls } = makeFakeKoffi({
      windows: [
        { hwnd: 10, pid: 111, title: 'Profile 1 - CloakBrowser', rect: rect(0, 0, 960, 520) },
        { hwnd: 20, pid: 222, title: 'Profile 2 - CloakBrowser', rect: rect(960, 0, 960, 520) },
        { hwnd: 30, pid: 333, title: 'Other app', rect: rect(0, 520, 960, 520) },
      ],
    });
    winWindow.setLoaderForTesting(() => koffi);
    const res = winWindow.enumWindowsByPids([111, 222], { pidOnly: true });
    expect(res.map((w) => w.id)).toEqual(['10', '20']);
    expect(res[0]).toMatchObject({ pid: '111', windowTitle: 'Profile 1 - CloakBrowser', x: 0, y: 0, width: 960, height: 520 });
    expect(calls.registered).toBe(1);
    expect(calls.unregistered).toBe(1);
  });

  it('pidOnly without matching pids returns nothing; heuristic matches browser titles', () => {
    const { koffi } = makeFakeKoffi({
      windows: [
        { hwnd: 10, pid: 111, title: 'Profile 1 - CloakBrowser', rect: rect(0, 0, 960, 520) },
        { hwnd: 30, pid: 333, title: 'Other app', rect: rect(0, 520, 960, 520) },
      ],
    });
    winWindow.setLoaderForTesting(() => koffi);
    expect(winWindow.enumWindowsByPids([], { pidOnly: true })).toEqual([]);
    const heuristic = winWindow.enumWindowsByPids([], { pidOnly: false });
    expect(heuristic.map((w) => w.id)).toEqual(['10']);
  });

  it('skips invisible, crash dialogs, small windows and duplicates', () => {
    const { koffi } = makeFakeKoffi({
      windows: [
        { hwnd: 1, pid: 111, title: 'OK - Chromium', rect: rect(0, 0, 960, 520) },
        { hwnd: 2, pid: 111, title: 'Hidden - Chromium', rect: rect(0, 0, 960, 520), visible: false },
        { hwnd: 3, pid: 111, title: 'Восстановить страницы?', rect: rect(0, 0, 960, 520) },
        { hwnd: 4, pid: 111, title: 'Restore pages?', rect: rect(0, 0, 960, 520) },
        { hwnd: 5, pid: 111, title: 'Tiny - Chromium', rect: rect(0, 0, 200, 150) },
        { hwnd: 1, pid: 111, title: 'OK - Chromium', rect: rect(0, 0, 960, 520) }, // дубль
      ],
    });
    winWindow.setLoaderForTesting(() => koffi);
    const res = winWindow.enumWindowsByPids([111], { pidOnly: true });
    expect(res.map((w) => w.id)).toEqual(['1']);
  });

  it('loader failure → isAvailable false and calls throw', () => {
    winWindow.setLoaderForTesting(() => { throw new Error('koffi missing'); });
    expect(winWindow.isAvailable()).toBe(false);
    expect(() => winWindow.moveWindows([])).toThrow(/unavailable/);
    expect(() => winWindow.enumWindowsByPids([])).toThrow(/unavailable/);
  });
});

describeWin('window-arranger — koffi primary path (ТЗ-11 шаг 4)', () => {
  it('moveWindow uses winWindow.moveWindows when available', async () => {
    const calls = [];
    windowArranger.setWinWindowForTesting({
      isAvailable: () => true,
      moveWindows: (list) => { calls.push(...list); return list.length; },
      focusWindow: () => true,
    });
    await windowArranger.moveWindow('123', 10, 20, 800, 600);
    expect(calls).toEqual([{ handle: 123, x: 10, y: 20, width: 800, height: 600 }]);
  });

  it('focusWindow uses winWindow.focusWindow when available', async () => {
    const calls = [];
    windowArranger.setWinWindowForTesting({
      isAvailable: () => true,
      moveWindows: () => 0,
      focusWindow: (h) => { calls.push(h); return true; },
    });
    await windowArranger.focusWindow('456');
    expect(calls).toEqual([456]);
  });

  it('invalid handle returns early without touching koffi or PowerShell', async () => {
    const calls = [];
    windowArranger.setWinWindowForTesting({
      isAvailable: () => true,
      moveWindows: (list) => { calls.push(...list); return list.length; },
      focusWindow: () => true,
    });
    await expect(windowArranger.moveWindow('0', 0, 0, 100, 100)).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });
});
