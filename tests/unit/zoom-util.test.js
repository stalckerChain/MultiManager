import { describe, it, expect } from 'vitest';
import {
  ZOOM_MIN, ZOOM_MAX, ZOOM_STEP,
  clampZoom, stepZoom, zoomToPercent, percentToZoom,
} from '../../gui/src/renderer/utils/zoom.js';

describe('zoom util (ТЗ-12 шаг 1)', () => {
  it('clamp держит диапазон 0.5..2.0', () => {
    expect(clampZoom(0.1)).toBe(ZOOM_MIN);
    expect(clampZoom(5)).toBe(ZOOM_MAX);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(1.25)).toBe(1.25);
  });

  it('clamp округляет до сотых и чинит невалидное', () => {
    expect(clampZoom(1.23456)).toBe(1.23);
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom(undefined)).toBe(1);
    expect(clampZoom('abc')).toBe(1);
    expect(clampZoom('1.5')).toBe(1.5);
  });

  it('stepZoom шагает на 10% и не выходит за границы', () => {
    expect(stepZoom(1, 1)).toBeCloseTo(1.1, 5);
    expect(stepZoom(1, -1)).toBeCloseTo(0.9, 5);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
    expect(ZOOM_STEP).toBe(0.1);
  });

  it('percent-конверсия туда-обратно', () => {
    expect(zoomToPercent(1)).toBe(100);
    expect(zoomToPercent(0.5)).toBe(50);
    expect(zoomToPercent(2)).toBe(200);
    expect(percentToZoom(100)).toBe(1);
    expect(percentToZoom(50)).toBe(0.5);
    expect(percentToZoom(200)).toBe(2);
    expect(percentToZoom(999)).toBe(2);
    expect(percentToZoom(-5)).toBe(0.5);
  });

  it('серия шагов не накапливает плавающую ошибку', () => {
    let z = 1;
    for (let i = 0; i < 10; i++) z = stepZoom(z, 1);
    expect(z).toBe(2);
    for (let i = 0; i < 20; i++) z = stepZoom(z, -1);
    expect(z).toBe(0.5);
  });
});
