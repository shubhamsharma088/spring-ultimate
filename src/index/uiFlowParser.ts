import type * as vscode from 'vscode';
import * as path from 'path';

export interface UiApiCall {
  sourceFile: string;
  uri: vscode.Uri;
  line: number;
  uiLabel: string;
  httpMethod: string;
  rawPath: string;
  normalizedPath: string;
  kind: 'html-action' | 'fetch' | 'sse' | 'axios' | 'helper';
}

function normalizeClientPath(raw: string): string {
  const withoutQuery = raw.split('?')[0].split('#')[0].trim();
  const withWildcards = withoutQuery.replace(/\$\{[^}]+\}/g, '{*}');
  const cleaned = withWildcards.replace(/\/+$/, '');
  return cleaned.startsWith('/') ? cleaned : '/' + cleaned;
}

export function normalizeServerRoute(routePath: string): string {
  const cleaned = routePath.replace(/\{[^}]+\}/g, '{*}').replace(/\/+$/, '');
  return cleaned.startsWith('/') ? cleaned : '/' + cleaned;
}

function inferMethodFromHelper(line: string): string {
  if (/method\s*:\s*['"](POST|PUT|DELETE|PATCH|GET)['"]/i.test(line)) {
    return line.match(/method\s*:\s*['"](POST|PUT|DELETE|PATCH|GET)['"]/i)![1].toUpperCase();
  }
  if (/\b(postApi|singleCall|axios\.post|hx-post)\b/i.test(line)) return 'POST';
  if (/\b(putApi|axios\.put|hx-put)\b/i.test(line)) return 'PUT';
  if (/\b(deleteApi|axios\.delete|hx-delete)\b/i.test(line)) return 'DELETE';
  if (/\b(patchApi|axios\.patch|hx-patch)\b/i.test(line)) return 'PATCH';
  if (/\b(getCall|getApi|axios\.get|hx-get|EventSource)\b/i.test(line)) return 'GET';
  return 'ANY';
}

export function parseUiFlows(uri: vscode.Uri, content: string): UiApiCall[] {
  const calls: UiApiCall[] = [];
  const lines = content.split(/\r?\n/);
  const fileName = path.basename(uri.fsPath);
  const isHtml = /\.(html?|jsp|ftl|thymeleaf)$/i.test(fileName);
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('<!--')) continue;

    // Look for any `/api/...` or `/actuator/...` or `fetch('/...')` URL literal on this line
    const pathMatches = [
      ...line.matchAll(/['"`](\/(?:api|actuator|v\d+|auth|users|orders|items|labs)[A-Za-z0-9_.\-/${}?=&:%+]*)['"`]/g),
    ];

    if (pathMatches.length === 0) continue;

    // Look ahead 2 lines for fetch({ method: 'PUT' }) style options
    const contextWindow = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
    const method = inferMethodFromHelper(contextWindow);

    // Extract human-readable label (HTML button text, aria-label, or enclosing JS function name)
    let uiLabel = '';
    if (isHtml) {
      const btnText = line.match(/>([^<]{2,60})<\/(?:button|a)>/i);
      const aria = line.match(/aria-label=["']([^"']+)["']/i);
      uiLabel = (btnText?.[1] || aria?.[1] || '').replace(/\s+/g, ' ').trim();
    } else {
      // Check nearest function name above if within 12 lines
      for (let back = i; back >= Math.max(0, i - 12); back--) {
        const fn = lines[back].match(/(?:async\s+)?function\s+(\w+)|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(|(\w+)\s*:\s*(?:async\s*)?\(/);
        if (fn) {
          uiLabel = fn[1] || fn[2] || fn[3] || '';
          break;
        }
      }
    }

    let kind: UiApiCall['kind'] = 'helper';
    if (isHtml) kind = 'html-action';
    else if (/EventSource/.test(contextWindow)) kind = 'sse';
    else if (/\bfetch\s*\(/.test(contextWindow)) kind = 'fetch';
    else if (/\baxios\./.test(contextWindow)) kind = 'axios';

    for (const m of pathMatches) {
      const rawPath = m[1];
      const normalizedPath = normalizeClientPath(rawPath);
      const dedupKey = `${i}:${method}:${normalizedPath}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      calls.push({
        sourceFile: fileName,
        uri,
        line: i,
        uiLabel: uiLabel || normalizedPath,
        httpMethod: method,
        rawPath,
        normalizedPath,
        kind,
      });
    }
  }

  return calls;
}
