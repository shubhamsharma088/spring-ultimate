/**
 * Lightweight, VS Code theme-aware 16x16 SVG icon primitives shared between
 * `workbenchHtml.ts` (static SSR shell) and `workbenchClient.ts` (safe DOM creation).
 * All icons use `currentColor` stroke so they adapt automatically to Dark, Light, and High-Contrast themes.
 */

export type WebviewIconName =
  | 'graph'
  | 'cpu'
  | 'sparkles'
  | 'activity'
  | 'send'
  | 'terminal'
  | 'copy'
  | 'maximize'
  | 'more'
  | 'layers'
  | 'shield'
  | 'diff'
  | 'flame'
  | 'download'
  | 'refresh'
  | 'play'
  | 'package'
  | 'zap'
  | 'book'
  | 'sliders'
  | 'external';

/**
 * Compact SVG path definitions on a `0 0 16 16` viewBox.
 * Kept as pure path `d` strings so both HTML SSR and CSP-safe `createElementNS` can render them with zero innerHTML.
 */
export const WEBVIEW_ICON_PATHS: Record<WebviewIconName, string[]> = {
  graph: ['M3 4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M13 4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M8 14a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'M4.3 3.5 7.2 11.2', 'M11.7 3.5 8.8 11.2', 'M4.5 2.5h7'],
  cpu: ['M4.5 4.5h7v7h-7z', 'M6 1.5v3M10 1.5v3M6 11.5v3M10 11.5v3M1.5 6h3M1.5 10h3M11.5 6h3M11.5 10h3'],
  sparkles: ['M8 1.5 9.4 5.6 13.5 7 9.4 8.4 8 12.5 6.6 8.4 2.5 7 6.6 5.6Z', 'M12.5 11.5v3M11 13h3'],
  activity: ['M1.5 8h2.8l1.7-4.5 2.6 9 1.9-4.5h4'],
  send: ['M14 2 7 9', 'M14 2 9.5 14 7 9 2 6.5Z'],
  terminal: ['M2 3h12v10H2z', 'M4.5 6.5 7 8.5l-2.5 2', 'M8.5 10.5h3'],
  copy: ['M5.5 5.5h8v8h-8z', 'M3.5 10.5h-1v-8h8v1'],
  maximize: ['M2.5 6V2.5H6', 'M13.5 10v3.5H10', 'M13.5 2.5 9.5 6.5', 'M2.5 13.5l4-4'],
  more: ['M3.5 8a1 1 0 1 0 0-.01Z', 'M8 8a1 1 0 1 0 0-.01Z', 'M12.5 8a1 1 0 1 0 0-.01Z'],
  layers: ['M8 2 14 5.5 8 9 2 5.5Z', 'M2 8.5 8 12l6-3.5', 'M2 11.5 8 15l6-3.5'],
  shield: ['M8 1.5 13 3.5v4c0 3.3-2.1 5.8-5 7-2.9-1.2-5-3.7-5-7v-4Z'],
  diff: ['M3 5h5M5.5 2.5v5', 'M3 11.5h5', 'M10.5 3.5h2.5v9h-2.5'],
  flame: ['M8.4 1.8c.2 2.2-1.8 3.2-1.8 5.2 0 1 .7 1.7 1.5 1.7.9 0 1.4-.6 1.6-1.5 1.5 1.1 2.3 2.6 2.3 4.1A4 4 0 0 1 4 11.3c0-2.6 1.8-4.2 3-5.8.6-.9 1.1-2.1 1.4-3.7Z'],
  download: ['M8 2v8', 'M5 7.5 8 10.5l3-3', 'M2.5 12.5h11'],
  refresh: ['M13.2 8a5.2 5.2 0 1 1-1.4-3.5', 'M13.5 2.5v3h-3'],
  play: ['M4.5 2.8 12.8 8 4.5 13.2Z'],
  package: ['M8 1.8 13.5 4.8v6.4L8 14.2 2.5 11.2V4.8Z', 'M2.5 4.8 8 7.8l5.5-3', 'M8 7.8v6.4'],
  zap: ['M8.8 1.5 3.5 8.8h4.2L7 14.5l5.5-7.3H8.3Z'],
  book: ['M2.5 3h4.2c1 0 1.3.5 1.3 1.3v9.2c0-.6-.5-1-1.3-1H2.5Z', 'M13.5 3H9.3C8.3 3 8 3.5 8 4.3v9.2c0-.6.5-1 1.3-1h4.2Z'],
  sliders: ['M2 4.5h12M2 8h12M2 11.5h12', 'M5.5 3v3M10.5 6.5v3M6.5 10v3'],
  external: ['M9.5 2.5h4v4', 'M13.5 2.5 7.5 8.5', 'M12 9v4.5H2.5V4H7'],
};

/**
 * Renders an inline theme-aware SVG icon markup string for static HTML templates.
 */
export function renderWebviewIconSvg(name: WebviewIconName, extraClass = ''): string {
  const paths = WEBVIEW_ICON_PATHS[name];
  if (!paths) return '';
  const cls = extraClass ? `wb-ico ${extraClass}` : 'wb-ico';
  const body = paths.map((d) => `<path d="${d}"/>`).join('');
  return `<svg class="${cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
