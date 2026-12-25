import type * as vscode from 'vscode';
import * as path from 'path';

export interface SpringPropertyDef {
  key: string;
  rawValue: string;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
  profile: string;
  fileName: string;
}

export interface PropertyPlaceholderRef {
  key: string;
  defaultValue?: string;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
}

export interface ParsedConfigFile {
  properties: SpringPropertyDef[];
  placeholders: PropertyPlaceholderRef[];
}

/**
 * Normalizes a Spring property key according to Spring Boot's relaxed binding rules:
 * `my.custom-prop`, `my.customProp`, `my.custom_prop`, and `MY_CUSTOM_PROP` all normalize
 * cleanly so camelCase/kebab-case/snake_case lookups match without false unresolved warnings.
 */
export function toCanonicalSpringPropertyKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  // If key has no dots and looks like ENV_STYLE (UPPER_SNAKE_CASE), convert underscores to dots first
  const dotted =
    !trimmed.includes('.') && /^[A-Z0-9_]+$/.test(trimmed)
      ? trimmed.toLowerCase().replace(/_/g, '.')
      : trimmed;
  return dotted
    .split('.')
    .map((seg) => seg.replace(/[-_]/g, '').toLowerCase())
    .join('.');
}

const PLACEHOLDER_REGEX = /\$\{([A-Za-z0-9_.\-\[\]]+)(?::([^}]*))?\}/g;

function detectFileProfile(filePath: string): string {
  const base = path.basename(filePath);
  const match = base.match(/^(?:application|bootstrap)-([^.]+)\.(?:ya?ml|properties)$/i);
  return match ? match[1] : 'default';
}

function stripInlineComment(value: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && value[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

function unquote(str: string): string {
  const trimmed = str.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractPlaceholders(
  text: string,
  uri: vscode.Uri,
  lineIndex: number,
  colOffset: number,
  out: PropertyPlaceholderRef[]
): void {
  PLACEHOLDER_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_REGEX.exec(text)) !== null) {
    const key = match[1];
    const defaultValue = match[2];
    const keyOffset = match.index + 2; // after "${"
    out.push({
      key,
      defaultValue,
      uri,
      line: lineIndex,
      startCol: colOffset + keyOffset,
      endCol: colOffset + keyOffset + key.length,
    });
  }
}

export function parseYamlConfig(uri: vscode.Uri, content: string): ParsedConfigFile {
  const lines = content.split(/\r?\n/);
  const properties: SpringPropertyDef[] = [];
  const placeholders: PropertyPlaceholderRef[] = [];
  const baseProfile = detectFileProfile(uri.fsPath);
  const fileName = path.basename(uri.fsPath);

  let currentDocProfile = baseProfile;
  const stack: Array<{ indent: number; segment: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (trimmed === '---') {
      stack.length = 0;
      currentDocProfile = baseProfile;
      continue;
    }

    const indent = rawLine.search(/\S/);
    if (trimmed.startsWith('- ')) {
      // YAML list item; extract any placeholders inside list entries
      const itemVal = stripInlineComment(trimmed.slice(2));
      const valStart = rawLine.indexOf(itemVal);
      extractPlaceholders(itemVal, uri, i, valStart >= 0 ? valStart : indent + 2, placeholders);
      continue;
    }

    // Match YAML key: value (supports quoted keys like "[com.example.service]": INFO)
    const keyMatch = rawLine.match(/^(\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^:#\s][^:#]*?)\s*:(?:\s+(.*))?$/);
    if (!keyMatch) {
      continue;
    }

    const rawKeyToken = keyMatch[2];
    const keySegment = unquote(rawKeyToken).replace(/^\[|\]$/g, '');
    const keyStartCol = keyMatch[1].length;
    const keyEndCol = keyStartCol + rawKeyToken.length;
    const rawRest = keyMatch[3] ?? '';
    const cleanedValue = stripInlineComment(rawRest);

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    const fullKey = [...stack.map((s) => s.segment), keySegment].join('.');

    if (!cleanedValue || cleanedValue === '|' || cleanedValue === '>' || cleanedValue === '|-' || cleanedValue === '>-') {
      // Parent section node (still record it so @ConfigurationProperties(prefix=...) can jump directly here!)
      stack.push({ indent, segment: keySegment });
      properties.push({
        key: fullKey,
        rawValue: '',
        uri,
        line: i,
        startCol: keyStartCol,
        endCol: keyEndCol,
        profile: currentDocProfile,
        fileName,
      });
    } else {
      const val = unquote(cleanedValue);
      if (fullKey === 'spring.config.activate.on-profile' || fullKey === 'spring.profiles') {
        currentDocProfile = val;
      }
      properties.push({
        key: fullKey,
        rawValue: val,
        uri,
        line: i,
        startCol: keyStartCol,
        endCol: keyEndCol,
        profile: currentDocProfile,
        fileName,
      });

      const valOffset = rawLine.indexOf(rawRest, keyEndCol);
      extractPlaceholders(rawRest, uri, i, valOffset >= 0 ? valOffset : keyEndCol + 1, placeholders);
    }
  }

  return { properties, placeholders };
}

export function parsePropertiesConfig(uri: vscode.Uri, content: string): ParsedConfigFile {
  const lines = content.split(/\r?\n/);
  const properties: SpringPropertyDef[] = [];
  const placeholders: PropertyPlaceholderRef[] = [];
  const baseProfile = detectFileProfile(uri.fsPath);
  let currentDocProfile = baseProfile;
  const fileName = path.basename(uri.fsPath);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Support Spring Boot 2.4+ multi-document .properties files (`#---` or `!---`)
    if (trimmed === '#---' || trimmed === '!---') {
      currentDocProfile = baseProfile;
      continue;
    }
    if (trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }

    const sepIdx = rawLine.search(/[=:]/);
    if (sepIdx <= 0) {
      continue;
    }

    const keyPart = rawLine.slice(0, sepIdx);
    const key = keyPart.trim();
    if (!key) {
      continue;
    }

    const startCol = rawLine.indexOf(key);
    const endCol = startCol + key.length;
    const rawValue = rawLine.slice(sepIdx + 1).trim();

    if (key === 'spring.config.activate.on-profile' || key === 'spring.profiles') {
      currentDocProfile = rawValue || baseProfile;
    }

    properties.push({
      key,
      rawValue,
      uri,
      line: i,
      startCol,
      endCol,
      profile: currentDocProfile,
      fileName,
    });

    const valStart = rawLine.indexOf(rawValue, sepIdx + 1);
    extractPlaceholders(rawValue, uri, i, valStart >= 0 ? valStart : sepIdx + 1, placeholders);
  }

  return { properties, placeholders };
}

export function resolvePlaceholders(
  rawValue: string,
  lookup: (key: string) => string | undefined,
  visited = new Set<string>()
): string {
  return rawValue.replace(PLACEHOLDER_REGEX, (_full, key: string, defaultVal?: string) => {
    if (visited.has(key)) {
      return defaultVal ?? `\${${key}}`;
    }
    const nextVisited = new Set(visited);
    nextVisited.add(key);

    const resolved = lookup(key) ?? process.env[key];
    if (resolved !== undefined && resolved !== '') {
      return resolvePlaceholders(resolved, lookup, nextVisited);
    }
    if (defaultVal !== undefined) {
      return resolvePlaceholders(defaultVal, lookup, nextVisited);
    }
    return `\${${key}}`;
  });
}
