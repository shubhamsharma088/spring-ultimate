/**
 * Optional Java LSP enrichment (e.g. redhat.java / JDT LS) via standard VS Code commands.
 * Reuses the same `executeDefinitionProvider` / `executeHoverProvider` pattern as
 * `src/navigation/openClassNavigator.ts` with zero invented extension APIs.
 */

import * as vscode from 'vscode';
import { LockRange, StaticLockSite } from './types';
import { logger } from '../utils/logger';

function extractLocation(loc: vscode.Location | vscode.LocationLink): { uri: vscode.Uri; range: vscode.Range } {
  if ('targetUri' in loc) {
    return { uri: loc.targetUri, range: loc.targetSelectionRange ?? loc.targetRange };
  }
  return { uri: loc.uri, range: loc.range };
}

function toLockRange(range: vscode.Range): LockRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

function hoverText(hovers: vscode.Hover[] | undefined): string {
  if (!hovers || hovers.length === 0) return '';
  const parts: string[] = [];
  for (const h of hovers) {
    for (const c of h.contents) {
      if (typeof c === 'string') parts.push(c);
      else parts.push(c.value);
    }
  }
  return parts.join('\n');
}

function extractJavaDeclFromHover(text: string): { isFinal?: boolean; isStatic?: boolean; typeName?: string } {
  if (!text) return {};
  // Strip markdown code fences without relying on regex for Java syntax analysis
  const lines = text.split('\n');
  let declLine = '';
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('*') || trimmed.startsWith('-')) continue;
    declLine = trimmed;
    break;
  }
  if (!declLine) return {};

  const words = declLine
    .replaceAll('(', ' ')
    .replaceAll(')', ' ')
    .replaceAll(';', ' ')
    .replaceAll('=', ' ')
    .split(/\s+/)
    .filter(Boolean);

  const isFinal = words.includes('final');
  const isStatic = words.includes('static');
  const modifiers = new Set([
    'public',
    'protected',
    'private',
    'static',
    'final',
    'volatile',
    'transient',
    'abstract',
    'synchronized',
    'default',
  ]);
  const nonMod = words.filter((w) => !modifiers.has(w));
  const typeName = nonMod.length >= 2 ? nonMod[0] : undefined;
  return { isFinal: isFinal ? true : undefined, isStatic, typeName };
}

/**
 * Finds the position inside `synchronized (expr)` where the target expression starts.
 */
function findExprPosition(document: vscode.TextDocument, site: StaticLockSite): vscode.Position | undefined {
  if (site.kind !== 'block') return undefined;
  const lineIdx = site.range.start.line;
  if (lineIdx >= document.lineCount) return undefined;
  const text = document.lineAt(lineIdx).text;
  const openIdx = text.indexOf('(', site.range.start.character);
  if (openIdx < 0) return undefined;
  // Walk to the last identifier token before '.' or ')' for dotted expressions (e.g. `obj.LOCK`)
  const closeIdx = text.indexOf(')', openIdx);
  const sliceEnd = closeIdx > openIdx ? closeIdx : text.length;
  const exprSlice = text.slice(openIdx + 1, sliceEnd);
  const trimmedEnd = exprSlice.trimEnd();
  if (!trimmedEnd) return undefined;
  const lastDot = trimmedEnd.lastIndexOf('.');
  const identStartInSlice = lastDot >= 0 ? lastDot + 1 : exprSlice.length - exprSlice.trimStart().length;
  return new vscode.Position(lineIdx, openIdx + 1 + identStartInSlice);
}

/**
 * Attempts to enrich unresolved or cross-file static lock sites using an active Java LSP
 * (such as `redhat.java` / JDT LS). Always fails gracefully if no LSP is available.
 */
export async function enrichSitesWithLsp(
  document: vscode.TextDocument,
  sites: StaticLockSite[],
  token?: vscode.CancellationToken
): Promise<StaticLockSite[]> {
  if (document.languageId !== 'java' || sites.length === 0) return sites;

  const candidates = sites.filter(
    (s) => s.kind === 'block' && (!s.declarationUri || s.scope === 'unknown')
  );
  if (candidates.length === 0) return sites;

  // Limit LSP probes per file to keep editor rendering snappy
  const toProbe = candidates.slice(0, 16);
  await Promise.all(
    toProbe.map(async (site) => {
      if (token?.isCancellationRequested) return;
      const pos = findExprPosition(document, site);
      if (!pos) return;

      try {
        const defs = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
          'vscode.executeDefinitionProvider',
          document.uri,
          pos
        );
        if (defs && defs.length > 0 && !token?.isCancellationRequested) {
          const target = extractLocation(defs[0]);
          site.declarationUri = target.uri.toString();
          site.declarationRange = toLockRange(target.range);
          site.resolvedBy = 'lsp';
          const fileName = target.uri.path.split('/').pop() ?? target.uri.toString();
          const baseName = fileName.endsWith('.java') ? fileName.slice(0, -5) : fileName;
          if (!site.symbolId || site.symbolId.includes('#expr:')) {
            site.symbolId = `${baseName}#${site.targetLabel}`;
          }
        }
      } catch (err) {
        logger.debug('locks', 'LSP definition lookup skipped', err);
      }

      if (token?.isCancellationRequested) return;

      try {
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
          'vscode.executeHoverProvider',
          document.uri,
          pos
        );
        const info = extractJavaDeclFromHover(hoverText(hovers));
        if (info.typeName && !site.targetType) {
          site.targetType = info.typeName;
          site.resolvedBy = 'lsp';
        }
        if (info.isFinal === true && site.isFinalTarget === undefined) {
          site.isFinalTarget = true;
          site.resolvedBy = 'lsp';
        }
        if (info.isStatic === true && site.scope === 'unknown') {
          site.scope = 'class';
          site.resolvedBy = 'lsp';
        } else if (info.isStatic === false && site.scope === 'unknown') {
          site.scope = 'instance';
          site.resolvedBy = 'lsp';
        }
      } catch (err) {
        logger.debug('locks', 'LSP hover lookup skipped', err);
      }
    })
  );

  return sites;
}
