import type { Document, Element } from '@xmldom/xmldom';

export const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
export const children = (node: Element) => Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
export const attr = (node: Element | undefined, key: string) => node ? Array.from(node.attributes).find(a => a.localName === key)?.value ?? '' : '';
export const first = (node: Element, name: string) => node.getElementsByTagNameNS('*', name).item(0) ?? undefined;

export function clipped(value: string): string {
  return value.length > 2048 ? value.slice(0, 2048) + '…' : value;
}

// Shared strings, repeated cells and embedded pictures can expand many times beyond the archive size.
export class PreviewBudget {
  private remaining = 12 * 1024 * 1024;

  reserve(characters: number): void {
    this.remaining -= characters;
    if (this.remaining < 0) throw new Error('The expanded document exceeds the preview output limit.');
  }
}
