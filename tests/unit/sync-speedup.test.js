import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

const mc = require('../../src/api/multi-control.js');
const wa = require('../../src/api/window-arranger.js');

describe('orderFocusPids (ТЗ-11 шаг 5)', () => {
  it('slave pids in add order, master last', () => {
    const pidMap = new Map([['s1', 11], ['s2', 22], ['m', 99]]);
    const { slavePids, masterPid, orderedPids } = mc.orderFocusPids(['s1', 's2'], 'm', pidMap);
    expect(slavePids).toEqual([11, 22]);
    expect(masterPid).toBe(99);
    expect(orderedPids).toEqual([11, 22, 99]);
  });

  it('missing pids are filtered out', () => {
    const pidMap = new Map([['s1', 11], ['m', 99]]);
    const { orderedPids } = mc.orderFocusPids(['s1', 's2'], 'm', pidMap);
    expect(orderedPids).toEqual([11, 99]);
  });

  it('no master → slaves only', () => {
    const pidMap = new Map([['s1', 11]]);
    const { slavePids, masterPid, orderedPids } = mc.orderFocusPids(['s1'], null, pidMap);
    expect(slavePids).toEqual([11]);
    expect(masterPid).toBeNull();
    expect(orderedPids).toEqual([11]);
  });

  it('empty slaves with master → master only', () => {
    const pidMap = new Map([['m', 99]]);
    const { orderedPids } = mc.orderFocusPids([], 'm', pidMap);
    expect(orderedPids).toEqual([99]);
  });
});

describe('window profileId lookup (ТЗ-11 шаг 5)', () => {
  const running = [
    { id: 'uuid-1', name: 'auto_001', pid: 111 },
    { id: 'uuid-2', name: '', pid: 222 },
    { id: 'uuid-3', name: 'no pid', pid: null },
  ];

  it('buildProfileIdByPid maps only profiles with pid', () => {
    const lookup = wa.buildProfileIdByPid(running);
    expect(lookup.get('111')).toBe('uuid-1');
    expect(lookup.get('222')).toBe('uuid-2');
    expect(lookup.size).toBe(2);
  });

  it('parseWindowLine adds profileId when matched', () => {
    const names = wa.buildProfileNameByPid(running);
    const ids = wa.buildProfileIdByPid(running);
    const win = wa.parseWindowLine(['1', '111', 'auto_001 - Chromium', '0', '0', '800', '600'], names, ids);
    expect(win.profileId).toBe('uuid-1');
    expect(win.name).toBe('auto_001');
  });

  it('parseWindowLine profileId null when unmatched or legacy 2-arg call', () => {
    const names = wa.buildProfileNameByPid(running);
    const ids = wa.buildProfileIdByPid(running);
    const unmatched = wa.parseWindowLine(['2', '999', 'Other - Chromium', '0', '0', '800', '600'], names, ids);
    expect(unmatched.profileId).toBeNull();
    const legacy = wa.parseWindowLine(['1', '111', 'auto_001 - Chromium', '0', '0', '800', '600'], names);
    expect(legacy.profileId).toBeNull();
  });
});

describe('sync speedup — source-level invariants (ТЗ-11 шаг 5)', () => {
  const syncStore = readFileSync(new URL('../../gui/src/renderer/stores/sync.js', import.meta.url), 'utf-8');
  const mcSource = readFileSync(new URL('../../src/api/multi-control.js', import.meta.url), 'utf-8');
  const arrangerSource = readFileSync(new URL('../../src/api/window-arranger.js', import.meta.url), 'utf-8');
  const viewSource = readFileSync(new URL('../../gui/src/renderer/views/WindowArranger.vue', import.meta.url), 'utf-8');

  it('sync store adds slaves in parallel via Promise.all', () => {
    expect(syncStore).toContain('Promise.all(slaveIds.map');
    expect(syncStore).not.toMatch(/for \(const id of slaveIds\)/);
  });

  it('focus-windows uses win-window primary and a single batch PowerShell fallback', () => {
    expect(mcSource).toContain("require('../core/win-window')");
    expect(mcSource).toContain('focusWindowsByPidBatch(orderedPids)');
    // батч-скрипт: один массив pids и один вызов runPowerShellScript внутри функции
    const fnStart = mcSource.indexOf('async function focusWindowsByPidBatch');
    const fnEnd = mcSource.indexOf('router.post', fnStart);
    const fnBody = mcSource.slice(fnStart, fnEnd);
    expect(fnBody).toContain('$pids = @(');
    expect(fnBody.match(/runPowerShellScript/g)).toHaveLength(1);
  });

  it('window-arranger /windows includes profileId in both koffi and PowerShell paths', () => {
    expect(arrangerSource).toContain('buildProfileIdByPid');
    expect(arrangerSource).toContain('profileId: profileIdByPid.get(w.pid) || null');
    expect(arrangerSource).toContain('parseWindowLine(parts, profileNameByPid, profileIdByPid)');
  });

  it('Sync button: hover dropdown + click starts with top-left window', () => {
    expect(viewSource).toContain(":trigger=\"['hover']\"");
    expect(viewSource).toContain('@click="startSyncDefault"');
    expect(viewSource).toContain('(a.y - b.y) || (a.x - b.x)');
  });
});
