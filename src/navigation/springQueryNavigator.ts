import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';

export interface QueryBlockInfo {
  startLine: number;
  endLine: number;
  queryLines: Array<{ line: number; text: string; startCol: number; endCol: number }>;
  fullQuery: string;
  methodStartLine: number;
  methodEndLine: number;
}

export interface EntityFieldLoc {
  entityName: string;
  fieldName: string;
  fieldType?: string;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
}

const JPQL_KEYWORDS = new Set([
  'select',
  'distinct',
  'from',
  'where',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'cross',
  'fetch',
  'on',
  'as',
  'and',
  'or',
  'not',
  'in',
  'is',
  'null',
  'like',
  'ilike',
  'between',
  'order',
  'by',
  'group',
  'having',
  'asc',
  'desc',
  'update',
  'set',
  'delete',
  'case',
  'when',
  'then',
  'else',
  'end',
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'lower',
  'upper',
  'trim',
  'true',
  'false',
  'new',
  'exists',
  'empty',
  'member',
  'of',
]);

/**
 * Locates a `@Query(...)` annotation block containing `cursorLine` (or immediately above a repository method at `cursorLine`).
 */
export function extractQueryBlockAroundLine(lines: string[], cursorLine: number): QueryBlockInfo | undefined {
  const searchStart = Math.max(0, cursorLine - 12);
  let queryAnnLine = -1;
  for (let l = cursorLine; l >= searchStart; l--) {
    if (/@Query\s*\(/.test(lines[l])) {
      queryAnnLine = l;
      break;
    }
    // Don't cross over a previous method terminator
    if (l < cursorLine && /[;}]\s*$/.test(lines[l].trim()) && !lines[l].includes('@Query')) {
      break;
    }
  }
  if (queryAnnLine < 0) return undefined;

  // Walk parentheses to find the end of @Query(...)
  let parenDepth = 0;
  let started = false;
  let endLine = queryAnnLine;
  const maxEnd = Math.min(lines.length - 1, queryAnnLine + 25);

  for (let l = queryAnnLine; l <= maxEnd; l++) {
    const lineStr = lines[l];
    const startIdx = l === queryAnnLine ? lineStr.indexOf('@Query') : 0;
    let inStr = false;
    for (let c = startIdx; c < lineStr.length; c++) {
      const ch = lineStr[c];
      if (ch === '"' && lineStr[c - 1] !== '\\') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === '(') {
        parenDepth++;
        started = true;
      } else if (ch === ')') {
        parenDepth--;
        if (started && parenDepth === 0) {
          endLine = l;
          l = maxEnd + 1;
          break;
        }
      }
    }
  }

  // Extract string segments inside @Query(...)
  const queryLines: Array<{ line: number; text: string; startCol: number; endCol: number }> = [];
  let inTextBlock = false;

  for (let l = queryAnnLine; l <= endLine; l++) {
    const lineStr = lines[l];
    if (inTextBlock) {
      const closeIdx = lineStr.indexOf('"""');
      if (closeIdx >= 0) {
        const seg = lineStr.slice(0, closeIdx);
        queryLines.push({ line: l, text: seg, startCol: 0, endCol: closeIdx });
        inTextBlock = false;
      } else {
        queryLines.push({ line: l, text: lineStr, startCol: 0, endCol: lineStr.length });
      }
      continue;
    }

    const tbIdx = lineStr.indexOf('"""');
    if (tbIdx >= 0) {
      const rest = lineStr.slice(tbIdx + 3);
      const closeSame = rest.indexOf('"""');
      if (closeSame >= 0) {
        queryLines.push({
          line: l,
          text: rest.slice(0, closeSame),
          startCol: tbIdx + 3,
          endCol: tbIdx + 3 + closeSame,
        });
      } else {
        queryLines.push({ line: l, text: rest, startCol: tbIdx + 3, endCol: lineStr.length });
        inTextBlock = true;
      }
      continue;
    }

    // Normal double-quoted string literal(s) (skip countQuery/nativeQuery/etc. only when value is explicitly present, or include query strings)
    const strRe = /"([^"\\]*(?:\\.[^"\\]*)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = strRe.exec(lineStr)) !== null) {
      queryLines.push({
        line: l,
        text: m[1],
        startCol: m.index + 1,
        endCol: m.index + 1 + m[1].length,
      });
    }
  }

  if (queryLines.length === 0) return undefined;

  // Locate method signature below @Query(...)
  let methodStartLine = endLine + 1;
  while (methodStartLine < lines.length && (!lines[methodStartLine].trim() || lines[methodStartLine].trim().startsWith('@'))) {
    methodStartLine++;
  }
  let methodEndLine = methodStartLine;
  while (methodEndLine < Math.min(lines.length - 1, methodStartLine + 6) && !lines[methodEndLine].includes(')')) {
    methodEndLine++;
  }

  if (cursorLine < queryAnnLine || cursorLine > methodEndLine) {
    return undefined;
  }

  return {
    startLine: queryAnnLine,
    endLine,
    queryLines,
    fullQuery: queryLines.map((q) => q.text).join(' '),
    methodStartLine,
    methodEndLine,
  };
}

/**
 * Parses JPQL/HQL aliases from `FROM Entity alias`, `UPDATE Entity alias`, and `JOIN alias.assoc assocAlias`.
 */
export function parseJpqlAliases(queryText: string): {
  aliasToEntity: Map<string, string>;
  joinAliases: Array<{ alias: string; parentAlias: string; field: string }>;
} {
  const aliasToEntity = new Map<string, string>();
  const joinAliases: Array<{ alias: string; parentAlias: string; field: string }> = [];

  const fromRe = /\b(?:FROM|UPDATE)\s+([A-Z][A-Za-z0-9_]*)(?:\s+(?:AS\s+)?([a-zA-Z_][A-Za-z0-9_]*))?/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fromRe.exec(queryText)) !== null) {
    const entity = fm[1];
    const alias = fm[2];
    if (alias && !JPQL_KEYWORDS.has(alias.toLowerCase())) {
      aliasToEntity.set(alias, entity);
    }
  }

  const joinRe = /\bJOIN(?:\s+FETCH)?\s+([a-zA-Z_]\w*)\.([a-zA-Z_]\w*)(?:\s+(?:AS\s+)?([a-zA-Z_]\w*))?/gi;
  let jm: RegExpExecArray | null;
  while ((jm = joinRe.exec(queryText)) !== null) {
    const parentAlias = jm[1];
    const field = jm[2];
    const assocAlias = jm[3];
    if (assocAlias && !JPQL_KEYWORDS.has(assocAlias.toLowerCase())) {
      joinAliases.push({ alias: assocAlias, parentAlias, field });
    }
  }

  return { aliasToEntity, joinAliases };
}

/**
 * Finds a field (or getter) declaration inside `entityName` or its superclass across workspace Java/Kotlin files.
 */
export function findEntityFieldInSources(
  entityName: string,
  fieldName: string,
  sources: Array<{ uri: vscode.Uri; content?: string }>,
  visited = new Set<string>()
): EntityFieldLoc | undefined {
  const cleanEntity = entityName.replace(/<.*$/, '').trim();
  if (!cleanEntity || visited.has(cleanEntity)) return undefined;
  visited.add(cleanEntity);

  const clsRe = new RegExp(`\\b(?:class|record|interface)\\s+${cleanEntity}\\b`);
  const superTypes: string[] = [];

  for (const src of sources) {
    let content = src.content;
    if (content === undefined) {
      try {
        content = fs.readFileSync(src.uri.fsPath, 'utf8');
      } catch {
        continue;
      }
    }
    if (!content.includes(cleanEntity)) continue;

    const lines = content.split(/\r?\n/);
    let inEntity = false;
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const code = raw.replace(/\/\/.*$/, '');
      const trimmed = code.trim();

      if (!inEntity) {
        if (clsRe.test(trimmed) && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
          inEntity = true;
          const header = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
          const extM = header.match(/\bextends\s+([A-Za-z_]\w*)/);
          if (extM) superTypes.push(extM[1]);
          const ktExt = header.match(/:\s*([A-Za-z_]\w*)\s*(?:\(|,|\{)/);
          if (ktExt) superTypes.push(ktExt[1]);

          // Check Java record / Kotlin primary constructor properties on header lines
          const recFieldRe = new RegExp(`\\b(?:(?:val|var)\\s+)?(${fieldName})\\s*:\\s*([A-Za-z_][\\w.<>?]*)`);
          const ktPropM = header.match(recFieldRe);
          if (ktPropM) {
            const col = Math.max(0, raw.indexOf(fieldName));
            return {
              entityName: cleanEntity,
              fieldName,
              fieldType: ktPropM[2],
              uri: src.uri,
              line: i,
              startCol: col,
              endCol: col + fieldName.length,
            };
          }

          for (const ch of code) {
            if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
          }
          continue;
        }
        continue;
      }

      if (braceDepth === 1 && trimmed && !trimmed.startsWith('@')) {
        // Kotlin property: `var lastName: String`
        const ktFieldM = trimmed.match(
          new RegExp(`\\b(?:val|var)\\s+(${fieldName})\\s*:\\s*([A-Za-z_][\\w.<>?]*)`)
        );
        if (ktFieldM) {
          const col = Math.max(0, raw.indexOf(fieldName));
          return {
            entityName: cleanEntity,
            fieldName,
            fieldType: ktFieldM[2],
            uri: src.uri,
            line: i,
            startCol: col,
            endCol: col + fieldName.length,
          };
        }

        // Java field: `private Set<Pet> pets = ...;` or `private String lastName;`
        const javaFieldM = trimmed.match(
          new RegExp(
            `^(?:(?:private|protected|public|final|static|transient|volatile)\\s+)*([A-Za-z_][\\w.<>,?\\s\\[\\]]*?)\\s+(${fieldName})\\s*(?:=|;)`
          )
        );
        if (javaFieldM) {
          const col = Math.max(0, raw.indexOf(fieldName));
          return {
            entityName: cleanEntity,
            fieldName,
            fieldType: javaFieldM[1].trim(),
            uri: src.uri,
            line: i,
            startCol: col,
            endCol: col + fieldName.length,
          };
        }
      }

      for (const ch of code) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          if (braceDepth <= 0) {
            inEntity = false;
            braceDepth = 0;
            break;
          }
        }
      }
    }
  }

  for (const sup of superTypes) {
    const inherited = findEntityFieldInSources(sup, fieldName, sources, visited);
    if (inherited) return inherited;
  }
  return undefined;
}

function unwrapCollectionType(rawType?: string): string | undefined {
  if (!rawType) return undefined;
  const genM = rawType.match(/<\s*(?:[A-Za-z_]\w*\s*,\s*)?([A-Za-z_]\w*)\s*>/);
  if (genM) return genM[1];
  const simple = rawType.replace(/\[\]$/, '').trim();
  return /^[A-Za-z_]\w*$/.test(simple) ? simple : undefined;
}

/**
 * Resolves Go-to-Definition inside a Spring Data `@Query` string (`owner.pets`, `:lastName`, or `FROM Owner`).
 */
export function resolveQueryDefinitionTarget(
  lines: string[],
  positionLine: number,
  positionCol: number,
  docUri: vscode.Uri,
  sources: Array<{ uri: vscode.Uri; content?: string }>
): { originLine: number; originStart: number; originEnd: number; targetUri: vscode.Uri; targetLine: number; targetStart: number; targetEnd: number } | undefined {
  const block = extractQueryBlockAroundLine(lines, positionLine);
  if (!block) return undefined;
  const qLine = block.queryLines.find(
    (q) => q.line === positionLine && positionCol >= q.startCol && positionCol <= q.endCol
  );
  if (!qLine) return undefined;

  const relCol = positionCol - qLine.startCol;
  const text = qLine.text;

  // 1. Named query parameter `:paramName` -> jump to Java/Kotlin method param
  const paramRe = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let pm: RegExpExecArray | null;
  while ((pm = paramRe.exec(text)) !== null) {
    const start = pm.index;
    const end = start + pm[0].length;
    if (relCol >= start && relCol <= end) {
      const paramName = pm[1];
      for (let ml = block.methodStartLine; ml <= Math.min(lines.length - 1, block.methodEndLine); ml++) {
        const mText = lines[ml];
        // Match `@Param("paramName")` or parameter identifier
        const atParamM = mText.match(new RegExp(`@Param\\s*\\(\\s*"(${paramName})"\\s*\\)`));
        if (atParamM) {
          const idx = mText.indexOf(`"${paramName}"`) + 1;
          return {
            originLine: positionLine,
            originStart: qLine.startCol + start,
            originEnd: qLine.startCol + end,
            targetUri: docUri,
            targetLine: ml,
            targetStart: idx,
            targetEnd: idx + paramName.length,
          };
        }
        const identRe = new RegExp(`\\b(${paramName})\\b(?=\\s*(?:,|\\)|:))`);
        const im = identRe.exec(mText);
        if (im) {
          return {
            originLine: positionLine,
            originStart: qLine.startCol + start,
            originEnd: qLine.startCol + end,
            targetUri: docUri,
            targetLine: ml,
            targetStart: im.index,
            targetEnd: im.index + paramName.length,
          };
        }
      }
      return undefined;
    }
  }

  // 2. Dotted path `alias.field` -> resolve entity class and jump to field definition
  const { aliasToEntity, joinAliases } = parseJpqlAliases(block.fullQuery);
  // Resolve join alias types (e.g. `JOIN owner.pets p` -> `p` maps to `Pet`)
  for (const ja of joinAliases) {
    const parentEntity = aliasToEntity.get(ja.parentAlias);
    if (!parentEntity) continue;
    const assocField = findEntityFieldInSources(parentEntity, ja.field, sources);
    const assocType = unwrapCollectionType(assocField?.fieldType);
    if (assocType) {
      aliasToEntity.set(ja.alias, assocType);
    }
  }

  const pathRe = /\b([A-Za-z_]\w*)\.([A-Za-z_]\w*)\b/g;
  let dm: RegExpExecArray | null;
  while ((dm = pathRe.exec(text)) !== null) {
    const fieldStart = dm.index + dm[1].length + 1;
    const fieldEnd = fieldStart + dm[2].length;
    if (relCol >= fieldStart && relCol <= fieldEnd) {
      const entityName = aliasToEntity.get(dm[1]);
      if (!entityName) continue;
      const loc = findEntityFieldInSources(entityName, dm[2], sources);
      if (loc) {
        return {
          originLine: positionLine,
          originStart: qLine.startCol + fieldStart,
          originEnd: qLine.startCol + fieldEnd,
          targetUri: loc.uri,
          targetLine: loc.line,
          targetStart: loc.startCol,
          targetEnd: loc.endCol,
        };
      }
    }
  }

  // 3. Entity name in `FROM EntityName` / `UPDATE EntityName` -> jump to entity class
  const entityRe = /\b(?:FROM|UPDATE)\s+([A-Z][A-Za-z0-9_]*)\b/gi;
  let em: RegExpExecArray | null;
  while ((em = entityRe.exec(text)) !== null) {
    const entStart = em.index + em[0].lastIndexOf(em[1]);
    const entEnd = entStart + em[1].length;
    if (relCol >= entStart && relCol <= entEnd) {
      const clsRe = new RegExp(`\\b(?:class|record)\\s+${em[1]}\\b`);
      for (const src of sources) {
        let content = src.content;
        if (content === undefined) {
          try {
            content = fs.readFileSync(src.uri.fsPath, 'utf8');
          } catch {
            continue;
          }
        }
        if (!content.includes(em[1])) continue;
        const sLines = content.split(/\r?\n/);
        for (let i = 0; i < sLines.length; i++) {
          if (clsRe.test(sLines[i])) {
            const col = Math.max(0, sLines[i].indexOf(em[1]));
            return {
              originLine: positionLine,
              originStart: qLine.startCol + entStart,
              originEnd: qLine.startCol + entEnd,
              targetUri: src.uri,
              targetLine: i,
              targetStart: col,
              targetEnd: col + em[1].length,
            };
          }
        }
      }
    }
  }

  return undefined;
}

export interface QueryHighlightSpan {
  line: number;
  startCol: number;
  endCol: number;
  kind: 'read' | 'write';
}

/**
 * Computes document highlights for identifiers/aliases and `:param` bindings inside `@Query(...)`
 * and their matching repository method parameters (#1377).
 */
export function computeQueryHighlights(
  lines: string[],
  cursorLine: number,
  cursorCol: number
): QueryHighlightSpan[] {
  const block = extractQueryBlockAroundLine(lines, cursorLine);
  if (!block) return [];

  const qLine = block.queryLines.find(
    (q) => q.line === cursorLine && cursorCol >= q.startCol && cursorCol <= q.endCol
  );

  // Case A: Cursor is inside @Query string
  if (qLine) {
    const relCol = cursorCol - qLine.startCol;
    const text = qLine.text;

    // Check `:paramName`
    const paramRe = /:([A-Za-z_][A-Za-z0-9_]*)/g;
    let pm: RegExpExecArray | null;
    while ((pm = paramRe.exec(text)) !== null) {
      if (relCol >= pm.index && relCol <= pm.index + pm[0].length) {
        return highlightQueryParameter(block, lines, pm[1]);
      }
    }

    // Check identifier / alias (e.g. `owner`)
    const wordRe = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(text)) !== null) {
      if (relCol >= wm.index && relCol <= wm.index + wm[1].length) {
        const token = wm[1];
        if (JPQL_KEYWORDS.has(token.toLowerCase())) return [];
        const spans: QueryHighlightSpan[] = [];
        const matchRe = new RegExp(`(?<!:)\\b${token}\\b`, 'g');
        for (const ql of block.queryLines) {
          let mm: RegExpExecArray | null;
          while ((mm = matchRe.exec(ql.text)) !== null) {
            spans.push({
              line: ql.line,
              startCol: ql.startCol + mm.index,
              endCol: ql.startCol + mm.index + token.length,
              kind: 'read',
            });
          }
        }
        return spans.length > 1 ? spans : [];
      }
    }
    return [];
  }

  // Case B: Cursor is on a repository method parameter below `@Query(...)`
  if (cursorLine >= block.methodStartLine && cursorLine <= block.methodEndLine) {
    const lineStr = lines[cursorLine];
    const wordRe = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(lineStr)) !== null) {
      if (cursorCol >= wm.index && cursorCol <= wm.index + wm[1].length) {
        const paramName = wm[1];
        if (new RegExp(`:${paramName}\\b`).test(block.fullQuery)) {
          return highlightQueryParameter(block, lines, paramName);
        }
      }
    }
  }

  return [];
}

function highlightQueryParameter(
  block: QueryBlockInfo,
  lines: string[],
  paramName: string
): QueryHighlightSpan[] {
  const spans: QueryHighlightSpan[] = [];
  const qParamRe = new RegExp(`:${paramName}\\b`, 'g');
  for (const ql of block.queryLines) {
    let m: RegExpExecArray | null;
    while ((m = qParamRe.exec(ql.text)) !== null) {
      spans.push({
        line: ql.line,
        startCol: ql.startCol + m.index,
        endCol: ql.startCol + m.index + paramName.length + 1,
        kind: 'read',
      });
    }
  }
  if (spans.length === 0) return [];

  for (let ml = block.methodStartLine; ml <= Math.min(lines.length - 1, block.methodEndLine); ml++) {
    const mLine = lines[ml];
    const atParamM = mLine.match(new RegExp(`@Param\\s*\\(\\s*"(${paramName})"\\s*\\)`));
    if (atParamM) {
      const idx = mLine.indexOf(`"${paramName}"`) + 1;
      spans.push({ line: ml, startCol: idx, endCol: idx + paramName.length, kind: 'write' });
    }
    const identRe = new RegExp(`\\b(${paramName})\\b(?=\\s*(?:,|\\)|:))`, 'g');
    let im: RegExpExecArray | null;
    while ((im = identRe.exec(mLine)) !== null) {
      spans.push({ line: ml, startCol: im.index, endCol: im.index + paramName.length, kind: 'write' });
    }
  }
  return spans;
}

export class SpringQueryDocumentHighlightProvider implements vscode.DocumentHighlightProvider {
  public provideDocumentHighlights(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.DocumentHighlight[] | undefined {
    const text = document.getText();
    if (!text.includes('@Query')) return undefined;
    const lines = text.split(/\r?\n/);
    const spans = computeQueryHighlights(lines, position.line, position.character);
    if (spans.length === 0) return undefined;
    return spans.map(
      (s) =>
        new vscode.DocumentHighlight(
          new vscode.Range(s.line, s.startCol, s.line, s.endCol),
          s.kind === 'write' ? vscode.DocumentHighlightKind.Write : vscode.DocumentHighlightKind.Read
        )
    );
  }
}
