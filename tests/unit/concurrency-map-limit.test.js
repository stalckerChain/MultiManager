import { describe, it, expect } from 'vitest';
import { mapLimitSettled } from '../../gui/src/renderer/utils/concurrency.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('mapLimitSettled (ТЗ-11 шаг 3)', () => {
  it('keeps result order aligned with items', async () => {
    const items = [30, 10, 20];
    const res = await mapLimitSettled(items, 3, async (ms) => {
      await sleep(ms);
      return ms * 2;
    });
    expect(res.map((r) => r.value)).toEqual([60, 20, 40]);
    expect(res.every((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('never exceeds the concurrency limit', async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);
    await mapLimitSettled(items, 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await sleep(5);
      active--;
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it('limit 1 runs sequentially', async () => {
    const order = [];
    await mapLimitSettled([1, 2, 3], 1, async (i) => {
      order.push(`start${i}`);
      await sleep(2);
      order.push(`end${i}`);
    });
    expect(order).toEqual(['start1', 'end1', 'start2', 'end2', 'start3', 'end3']);
  });

  it('one rejection does not stop the others', async () => {
    const res = await mapLimitSettled([1, 2, 3, 4], 2, async (i) => {
      if (i === 2) throw new Error('boom');
      await sleep(2);
      return i;
    });
    expect(res[0]).toEqual({ status: 'fulfilled', value: 1 });
    expect(res[1].status).toBe('rejected');
    expect(res[1].reason.message).toBe('boom');
    expect(res[2]).toEqual({ status: 'fulfilled', value: 3 });
    expect(res[3]).toEqual({ status: 'fulfilled', value: 4 });
  });

  it('empty items returns empty array', async () => {
    expect(await mapLimitSettled([], 3, async () => 1)).toEqual([]);
  });

  it('limit larger than items count is safe', async () => {
    const res = await mapLimitSettled([1, 2], 10, async (i) => i);
    expect(res.map((r) => r.value)).toEqual([1, 2]);
  });
});
