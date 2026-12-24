import { SpringIndex } from '../index/springIndex';
import { SpringBeanDef } from '../index/javaParser';

const STEREO_ACCENT: Record<string, string> = {
  RestController: '#6c96bd',
  Controller: '#6c96bd',
  Service: '#6ea178',
  Repository: '#9986b5',
  Component: '#9986b5',
  Configuration: '#c79a5e',
  Bean: '#c79a5e',
};

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function trunc(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/**
 * Generates an ultra-lightweight (<0.2ms, pure string) 1-hop SVG mini-graph
 * showing Consumers -> [Bean] -> Dependencies as a base64 data URI for VS Code
 * MarkdownString hover popups.
 */
export function buildMiniBeanGraphDataUri(index: SpringIndex, bean: SpringBeanDef): string {
  const MAX_SIDE = 5;

  const rawConsumers = index.getInjectionsOfBean(bean);
  const consumerNames: string[] = [];
  const seenC = new Set<string>();
  for (const c of rawConsumers) {
    if (!seenC.has(c.enclosingClass)) {
      seenC.add(c.enclosingClass);
      consumerNames.push(c.enclosingClass);
    }
  }

  const rawDeps = index.getDependenciesOfBean(bean);
  const depNodes: Array<{ name: string; stereo: string }> = [];
  const seenD = new Set<string>();
  for (const d of rawDeps) {
    for (const t of d.targets) {
      if (!seenD.has(t.typeName)) {
        seenD.add(t.typeName);
        depNodes.push({ name: t.typeName, stereo: t.stereotype });
      }
    }
  }

  const shownConsumers = consumerNames.slice(0, MAX_SIDE);
  const extraConsumers = consumerNames.length - shownConsumers.length;
  const shownDeps = depNodes.slice(0, MAX_SIDE);
  const extraDeps = depNodes.length - shownDeps.length;

  const hasLeft = shownConsumers.length > 0;
  const hasRight = shownDeps.length > 0;

  const nodeW = 134;
  const centerW = 152;
  const sideH = 24;
  const centerH = 42;
  const rowGap = 7;
  const colGap = 34;
  const padX = 12;
  const padY = 12;

  const leftRows = shownConsumers.length + (extraConsumers > 0 ? 1 : 0);
  const rightRows = shownDeps.length + (extraDeps > 0 ? 1 : 0);
  const maxSideRows = Math.max(leftRows, rightRows, 1);

  const sideBlockH = maxSideRows * sideH + (maxSideRows - 1) * rowGap;
  const contentH = Math.max(centerH, sideBlockH);
  const svgH = contentH + padY * 2 + 16;

  let curX = padX;
  const leftX = curX;
  if (hasLeft) curX += nodeW + colGap;
  const centerX = curX;
  curX += centerW;
  const rightX = curX + colGap;
  if (hasRight) curX = rightX + nodeW;
  const svgW = Math.max(240, curX + padX);

  const centerY = padY + 14 + (contentH - centerH) / 2;
  const centerMidY = centerY + centerH / 2;
  const centerAccent = STEREO_ACCENT[bean.stereotype] || '#6ea178';

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">`
  );
  parts.push(
    `<defs>` +
      `<marker id="arr-in" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#6c96bd"/></marker>` +
      `<marker id="arr-out" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#6ea178"/></marker>` +
      `</defs>`
  );

  // Calm slate card container
  parts.push(
    `<rect x="0.5" y="0.5" width="${svgW - 1}" height="${svgH - 1}" rx="8" fill="#1d2229" stroke="#36404e" stroke-width="1"/>`
  );

  // Column micro-headers
  const hdrStyle = `font-family="system-ui,-apple-system,sans-serif" font-size="9" fill="#8b98a9" font-weight="600"`;
  if (hasLeft) {
    parts.push(`<text x="${leftX}" y="14" ${hdrStyle}>INJECTED INTO (${consumerNames.length})</text>`);
  }
  parts.push(
    `<text x="${centerX}" y="14" ${hdrStyle}>${hasLeft || hasRight ? 'FOCUS BEAN' : 'STANDALONE BEAN'}</text>`
  );
  if (hasRight) {
    parts.push(`<text x="${rightX}" y="14" ${hdrStyle}>DEPENDS ON (${depNodes.length})</text>`);
  }

  // Left: Consumers -> Center
  if (hasLeft) {
    const blockH = leftRows * sideH + (leftRows - 1) * rowGap;
    const startY = padY + 14 + (contentH - blockH) / 2;
    shownConsumers.forEach((name, idx) => {
      const y = startY + idx * (sideH + rowGap);
      const midY = y + sideH / 2;
      const x1 = leftX + nodeW;
      const x2 = centerX - 2;
      const cx = (x1 + x2) / 2;
      parts.push(
        `<path d="M ${x1} ${midY} C ${cx} ${midY}, ${cx} ${centerMidY}, ${x2} ${centerMidY}" fill="none" stroke="#6c96bd" stroke-opacity="0.72" stroke-width="1.3" marker-end="url(#arr-in)"/>`
      );
      parts.push(
        `<rect x="${leftX}" y="${y}" width="${nodeW}" height="${sideH}" rx="5" fill="#252c36" stroke="#3b4758" stroke-width="1"/>` +
          `<rect x="${leftX}" y="${y}" width="3" height="${sideH}" rx="1.5" fill="#6c96bd"/>` +
          `<text x="${leftX + 9}" y="${y + 15.5}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" fill="#dbe4ee">${escXml(trunc(name, 19))}</text>`
      );
    });
    if (extraConsumers > 0) {
      const y = startY + shownConsumers.length * (sideH + rowGap);
      parts.push(
        `<text x="${leftX + 6}" y="${y + 15}" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" fill="#8b98a9">+${extraConsumers} more consumer${extraConsumers === 1 ? '' : 's'}</text>`
      );
    }
  }

  // Right: Center -> Dependencies
  if (hasRight) {
    const blockH = rightRows * sideH + (rightRows - 1) * rowGap;
    const startY = padY + 14 + (contentH - blockH) / 2;
    shownDeps.forEach((dep, idx) => {
      const y = startY + idx * (sideH + rowGap);
      const midY = y + sideH / 2;
      const x1 = centerX + centerW;
      const x2 = rightX - 2;
      const cx = (x1 + x2) / 2;
      const depColor = STEREO_ACCENT[dep.stereo] || '#9986b5';
      parts.push(
        `<path d="M ${x1} ${centerMidY} C ${cx} ${centerMidY}, ${cx} ${midY}, ${x2} ${midY}" fill="none" stroke="#6ea178" stroke-opacity="0.75" stroke-width="1.3" marker-end="url(#arr-out)"/>`
      );
      parts.push(
        `<rect x="${rightX}" y="${y}" width="${nodeW}" height="${sideH}" rx="5" fill="#252c36" stroke="#3b4758" stroke-width="1"/>` +
          `<rect x="${rightX}" y="${y}" width="3" height="${sideH}" rx="1.5" fill="${depColor}"/>` +
          `<text x="${rightX + 9}" y="${y + 15.5}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" fill="#dbe4ee">${escXml(trunc(dep.name, 19))}</text>`
      );
    });
    if (extraDeps > 0) {
      const y = startY + shownDeps.length * (sideH + rowGap);
      parts.push(
        `<text x="${rightX + 6}" y="${y + 15}" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" fill="#8b98a9">+${extraDeps} more dependenc${extraDeps === 1 ? 'y' : 'ies'}</text>`
      );
    }
  }

  // Center: Focus Bean node
  parts.push(
    `<rect x="${centerX}" y="${centerY}" width="${centerW}" height="${centerH}" rx="7" fill="#232c28" stroke="${centerAccent}" stroke-width="1.6"/>` +
      `<text x="${centerX + 10}" y="${centerY + 17}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="700" fill="#eef4fa">${escXml(trunc(bean.typeName, 20))}</text>` +
      `<text x="${centerX + 10}" y="${centerY + 32}" font-family="system-ui,-apple-system,sans-serif" font-size="9.5" fill="#9fb0c2">@${escXml(bean.stereotype)} • in:${consumerNames.length} out:${depNodes.length}</text>`
  );

  parts.push(`</svg>`);
  const b64 = Buffer.from(parts.join(''), 'utf8').toString('base64');
  return `data:image/svg+xml;base64,${b64}`;
}
