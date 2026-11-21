/**
 * Масштаб GUI (ТЗ-12 шаг 1): общий диапазон 50–200%, шаг 10%.
 * Зум применяется ко всему renderer через webContents.setZoomFactor
 * и не влияет на браузерные профили.
 */
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2.0;
export const ZOOM_STEP = 0.1;

export function clampZoom(factor) {
  const n = Number(factor);
  if (!Number.isFinite(n)) return 1;
  const rounded = Math.round(n * 100) / 100;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, rounded));
}

export function stepZoom(current, direction) {
  return clampZoom(clampZoom(current) + (direction > 0 ? ZOOM_STEP : -ZOOM_STEP));
}

export function zoomToPercent(factor) {
  return Math.round(clampZoom(factor) * 100);
}

export function percentToZoom(percent) {
  return clampZoom(Number(percent) / 100);
}
