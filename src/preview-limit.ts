import { freemem } from 'node:os';

const MB = 1_000_000;

// The provider buffer, worker copy and decoder can all be live at the same time.
export function previewLimit(available = Math.min(freemem(), process.availableMemory?.() ?? Infinity)): number {
  if (!Number.isFinite(available) || available < 0) return 200 * MB;
  return Math.max(1, Math.min(200, Math.floor(available / (8 * MB)))) * MB;
}
