import type * as vscode from 'vscode';

export type GraphQlOpKind = 'Query' | 'Mutation' | 'Subscription' | 'SchemaMapping' | 'BatchMapping';

export interface GraphQlOperationDef {
  kind: GraphQlOpKind;
  operationName: string;
  parentType: string;
  enclosingClass: string;
  methodName: string;
  returnType?: string;
  hasNPlusOneRisk?: boolean;
  uri: vscode.Uri;
  line: number;
}

export interface GraphQlSchemaTypeDef {
  typeName: string;
  fields: Array<{ name: string; signature: string; line: number }>;
  uri: vscode.Uri;
  line: number;
}

export interface FileGraphQlFacts {
  operations: GraphQlOperationDef[];
}

function extractNamed(args: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const m = args.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`));
    if (m) return m[1];
  }
  const pos = args.trim().match(/^"([^"]*)"/);
  return pos ? pos[1] : undefined;
}

export function parseGraphQlCodeFacts(uri: vscode.Uri, content: string): FileGraphQlFacts {
  const operations: GraphQlOperationDef[] = [];
  if (!/@(?:QueryMapping|MutationMapping|SubscriptionMapping|SchemaMapping|BatchMapping)\b/.test(content)) {
    return { operations };
  }

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let classParentType = '';
  const hasDataLoaderInFile = /\b(?:DataLoader|BatchLoaderRegistry|@BatchMapping)\b/.test(content);

  let pendingOp: { kind: GraphQlOpKind; field?: string; parentType?: string; line: number } | undefined;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    if (!trimmed) continue;

    const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
      if (pendingOp && pendingOp.kind === 'SchemaMapping') {
        classParentType = pendingOp.parentType || pendingOp.field || '';
        pendingOp = undefined;
      }
      continue;
    }

    const annM = trimmed.match(
      /@(QueryMapping|MutationMapping|SubscriptionMapping|SchemaMapping|BatchMapping)(?:\s*\(([^)]*)\))?/
    );
    if (annM) {
      const ann = annM[1];
      const args = annM[2] ?? '';
      const kind: GraphQlOpKind =
        ann === 'QueryMapping'
          ? 'Query'
          : ann === 'MutationMapping'
            ? 'Mutation'
            : ann === 'SubscriptionMapping'
              ? 'Subscription'
              : ann === 'BatchMapping'
                ? 'BatchMapping'
                : 'SchemaMapping';
      const parentType = extractNamed(args, ['typeName']);
      const field = extractNamed(args, ['field', 'name', 'value']);
      pendingOp = { kind, field, parentType, line: i };
      continue;
    }

    if (pendingOp && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const ktM = trimmed.match(/\b(?:suspend\s+)?fun\s+(\w+)\s*\([^)]*\)(?:\s*:\s*([\w.<>?]+))?/);
      const javaM = trimmed.match(
        /^(?:public|protected|private)?\s*(?:static\s+|final\s+)*(?:<[^>]+>\s+)?([\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(/
      );
      const methodName = ktM ? ktM[1] : javaM?.[2];
      const returnType = ktM ? ktM[2] : javaM?.[1]?.trim();

      if (methodName && !['if', 'for', 'while', 'switch'].includes(methodName)) {
        const parentType =
          pendingOp.parentType ||
          (pendingOp.kind === 'SchemaMapping' || pendingOp.kind === 'BatchMapping'
            ? classParentType || 'Object'
            : pendingOp.kind);
        const opName = pendingOp.field || methodName;
        const returnsNestedOrList = Boolean(
          returnType &&
            !/^(?:String|Int|Integer|Long|Double|Float|Boolean|UUID|BigDecimal|LocalDate|Instant|void|Unit)\??$/.test(
              returnType.trim()
            )
        );
        const hasNPlusOneRisk =
          pendingOp.kind === 'SchemaMapping' &&
          parentType !== 'Query' &&
          parentType !== 'Mutation' &&
          parentType !== 'Subscription' &&
          returnsNestedOrList &&
          !hasDataLoaderInFile;

        operations.push({
          kind: pendingOp.kind,
          operationName: opName,
          parentType,
          enclosingClass: currentClass,
          methodName,
          returnType,
          hasNPlusOneRisk: hasNPlusOneRisk || undefined,
          uri,
          line: pendingOp.line,
        });
        pendingOp = undefined;
      }
    }
  }

  return { operations };
}

export function parseGraphQlSchemaFile(uri: vscode.Uri, content: string): GraphQlSchemaTypeDef[] {
  const types: GraphQlSchemaTypeDef[] = [];
  const lines = content.split(/\r?\n/);
  let current: GraphQlSchemaTypeDef | undefined;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/#.*$/, '').trim();
    if (!trimmed) continue;

    const typeM = trimmed.match(/^(?:extend\s+)?(?:type|input|interface)\s+(\w+)\s*(?:implements\s+[\w\s&]+)?\{/);
    if (typeM) {
      current = { typeName: typeM[1], fields: [], uri, line: i };
      types.push(current);
      continue;
    }

    if (current) {
      if (trimmed.startsWith('}')) {
        current = undefined;
        continue;
      }
      const fieldM = trimmed.match(/^(\w+)(\s*\([^)]*\))?\s*:\s*(.+)$/);
      if (fieldM) {
        current.fields.push({
          name: fieldM[1],
          signature: trimmed,
          line: i,
        });
      }
    }
  }

  return types;
}
