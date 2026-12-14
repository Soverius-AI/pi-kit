import type { BrowserWindow } from 'electron';
import type { BrowserViewport } from '@pi-kit/protocol';

/** Intersect in native coordinates; invalid/fully clipped requests never reach setBounds. */
export function visibleBounds(current: {
  window: BrowserWindow;
  bounds: BrowserViewport['bounds'];
}): Electron.Rectangle | undefined {
  if (!current.bounds || current.window.isDestroyed()) return;
  const scale = current.window.webContents.getZoomFactor();
  const [width, height] = current.window.getContentSize();
  const { x, y, width: requestedWidth, height: requestedHeight } = current.bounds;
  if (
    ![x, y, requestedWidth, requestedHeight, scale, width, height].every(Number.isFinite) ||
    requestedWidth <= 0 ||
    requestedHeight <= 0 ||
    scale <= 0
  )
    return;
  const left = Math.max(0, Math.round(x * scale));
  const top = Math.max(0, Math.round(y * scale));
  const right = Math.min(width, Math.round((x + requestedWidth) * scale));
  const bottom = Math.min(height, Math.round((y + requestedHeight) * scale));
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
