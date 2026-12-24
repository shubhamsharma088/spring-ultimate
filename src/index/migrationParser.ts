import type * as vscode from 'vscode';
import * as path from 'path';

export interface MigrationDdlOp {
  op: string;
  target: string;
  line: number;
}

export interface SchemaMigrationDef {
  tool: 'flyway' | 'liquibase';
  id: string;
  version: string;
  description: string;
  repeatable?: boolean;
  author?: string;
  fileName: string;
  ddlOps: MigrationDdlOp[];
  uri: vscode.Uri;
  line: number;
}

function extractSqlDdlOps(content: string): MigrationDdlOp[] {
  const ops: MigrationDdlOp[] = [];
  const lines = content.split(/\r?\n/);
  const ddlRe =
    /\b(CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|SEQUENCE)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX|VIEW)|INSERT\s+INTO)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?([`"'\[\]\w.]+)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/--.*$/, '').trim();
    if (!line) continue;
    const m = line.match(ddlRe);
    if (m) {
      ops.push({
        op: m[1].replace(/\s+/g, ' ').toUpperCase(),
        target: m[2].replace(/[`"'\[\]]/g, ''),
        line: i,
      });
    }
  }
  return ops;
}

export function parseFlywayMigration(uri: vscode.Uri, content: string): SchemaMigrationDef | undefined {
  const fileName = path.basename(uri.fsPath);
  const versioned = fileName.match(/^V([0-9._]+)__(.+)\.sql$/i);
  const repeatable = fileName.match(/^R__(.+)\.sql$/i);
  const undo = fileName.match(/^U([0-9._]+)__(.+)\.sql$/i);
  if (!versioned && !repeatable && !undo) return undefined;

  const version = versioned ? `V${versioned[1]}` : undo ? `U${undo[1]}` : 'R';
  const rawDesc = (versioned?.[2] ?? undo?.[2] ?? repeatable?.[1] ?? fileName).replace(/_/g, ' ');
  return {
    tool: 'flyway',
    id: version,
    version,
    description: rawDesc,
    repeatable: Boolean(repeatable),
    fileName,
    ddlOps: extractSqlDdlOps(content),
    uri,
    line: 0,
  };
}

export function parseLiquibaseChangelog(uri: vscode.Uri, content: string): SchemaMigrationDef[] {
  const fileName = path.basename(uri.fsPath);
  const lower = fileName.toLowerCase();
  const lines = content.split(/\r?\n/);
  const out: SchemaMigrationDef[] = [];

  if (lower.endsWith('.xml')) {
    const csRe = /<changeSet\b([^>]*)>/gi;
    for (let i = 0; i < lines.length; i++) {
      let m: RegExpExecArray | null;
      csRe.lastIndex = 0;
      while ((m = csRe.exec(lines[i])) !== null) {
        const attrs = m[1];
        const id = attrs.match(/\bid\s*=\s*"([^"]+)"/)?.[1] ?? `cs-${i + 1}`;
        const author = attrs.match(/\bauthor\s*=\s*"([^"]+)"/)?.[1] ?? '';
        const block = lines.slice(i, Math.min(lines.length, i + 30)).join('\n');
        const ddlOps: MigrationDdlOp[] = [];
        const tagMatches = [
          ...block.matchAll(/<(createTable|addColumn|dropTable|createIndex|addForeignKeyConstraint)\b[^>]*tableName="([^"]+)"/gi),
        ];
        for (const tm of tagMatches) {
          ddlOps.push({ op: tm[1].toUpperCase(), target: tm[2], line: i });
        }
        out.push({
          tool: 'liquibase',
          id,
          version: id,
          description: `${fileName} (${author || 'changeset'})`,
          author,
          fileName,
          ddlOps,
          uri,
          line: i,
        });
      }
    }
  } else if (lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*-\s*changeSet\s*:/);
      if (!m) continue;
      const slice = lines.slice(i, Math.min(lines.length, i + 20)).join('\n');
      const id = slice.match(/\bid\s*:\s*["']?([^"'\n]+)["']?/)?.[1]?.trim() ?? `cs-${i + 1}`;
      const author = slice.match(/\bauthor\s*:\s*["']?([^"'\n]+)["']?/)?.[1]?.trim() ?? '';
      const ddlOps: MigrationDdlOp[] = [];
      const tbls = [...slice.matchAll(/\btableName\s*:\s*["']?([^"'\n]+)["']?/g)];
      for (const tm of tbls) {
        ddlOps.push({ op: 'CHANGE', target: tm[1].trim(), line: i });
      }
      out.push({
        tool: 'liquibase',
        id,
        version: id,
        description: `${fileName} (${author || 'yaml changeset'})`,
        author,
        fileName,
        ddlOps,
        uri,
        line: i,
      });
    }
  } else if (lower.endsWith('.sql')) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*--\s*changeset\s+([^:\s]+):([^\s]+)/i);
      if (!m) continue;
      const nextSlice = lines.slice(i + 1, Math.min(lines.length, i + 35)).join('\n');
      out.push({
        tool: 'liquibase',
        id: m[2],
        version: m[2],
        description: `${fileName} (${m[1]})`,
        author: m[1],
        fileName,
        ddlOps: extractSqlDdlOps(nextSlice).map((op) => ({ ...op, line: i + 1 + op.line })),
        uri,
        line: i,
      });
    }
  }

  return out;
}
