import type * as vscode from 'vscode';

export interface SpringAiComponentDef {
  kind: 'ChatClient' | 'Tool' | 'FunctionCallback' | 'VectorStore' | 'EmbeddingModel' | 'Advisor';
  name: string;
  detail: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface SpringAiBlockingWarning {
  context: 'transactional' | 'reactive';
  expression: string;
  enclosingClass: string;
  methodName: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileSpringAiFacts {
  components: SpringAiComponentDef[];
  blockingWarnings: SpringAiBlockingWarning[];
}

export function parseSpringAiFacts(uri: vscode.Uri, content: string): FileSpringAiFacts {
  const components: SpringAiComponentDef[] = [];
  const blockingWarnings: SpringAiBlockingWarning[] = [];

  if (
    !/\b(?:ChatClient|VectorStore|EmbeddingModel|QuestionAnswerAdvisor|MessageChatMemoryAdvisor|PromptChatMemoryAdvisor|SimpleLoggerAdvisor|FunctionCallback|@Tool\b|org\.springframework\.ai)\b/.test(
      content
    )
  ) {
    return { components, blockingWarnings };
  }

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let pendingToolDesc: { desc: string; line: number } | undefined;
  let inTxMethod = false;
  let inReactiveMethod = false;
  let currentMethod = '';
  let methodBraceDepth = -1;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    if (!trimmed) continue;

    const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
    }

    if (/@Transactional\b/.test(trimmed)) {
      inTxMethod = true;
    }

    const toolAnnM = trimmed.match(/@Tool(?:\s*\(([^)]*)\))?/);
    if (toolAnnM) {
      const desc = toolAnnM[1]?.match(/description\s*=\s*"([^"]*)"/)?.[1] || toolAnnM[1]?.match(/"([^"]*)"/)?.[1] || '';
      pendingToolDesc = { desc, line: i };
    }

    if (braceDepth === 1 && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const mM = trimmed.match(/\b(?:fun\s+|[\w.<>,\[\]?]+\s+)(\w+)\s*\(/);
      if (mM && mM[1] !== currentClass && !['if', 'for', 'while', 'switch'].includes(mM[1])) {
        currentMethod = mM[1];
        methodBraceDepth = braceDepth;
        inReactiveMethod = /\b(?:Mono|Flux|Flow)\s*</.test(trimmed) || /\bsuspend\s+fun\b/.test(trimmed);

        if (pendingToolDesc) {
          components.push({
            kind: 'Tool',
            name: currentMethod,
            detail: pendingToolDesc.desc || `@Tool on ${currentClass}.${currentMethod}()`,
            enclosingClass: currentClass,
            uri,
            line: pendingToolDesc.line,
          });
          pendingToolDesc = undefined;
        }
      }
    }

    if (/\bChatClient(?:\.Builder)?\b/.test(trimmed) && !trimmed.startsWith('import ')) {
      if (/\bChatClient\s*\.\s*builder\b|\bchatClientBuilder\b|\bChatClient\s+\w+\s*\(/.test(trimmed)) {
        components.push({
          kind: 'ChatClient',
          name: `${currentClass} ChatClient`,
          detail: trimmed.slice(0, 80),
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    }

    const advisorM = trimmed.match(/\b(QuestionAnswerAdvisor|MessageChatMemoryAdvisor|PromptChatMemoryAdvisor|SimpleLoggerAdvisor|SafeGuardAdvisor|VectorStoreChatMemoryAdvisor)\b/);
    if (advisorM && !trimmed.startsWith('import ')) {
      components.push({
        kind: 'Advisor',
        name: advisorM[1],
        detail: `Advisor in ${currentClass}`,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    if (/\bVectorStore\b/.test(trimmed) && !trimmed.startsWith('import ') && /\b(?:final|private|val|var|@Bean)\b/.test(trimmed)) {
      components.push({
        kind: 'VectorStore',
        name: 'VectorStore',
        detail: `RAG vector store in ${currentClass}`,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    if (/\bEmbeddingModel\b/.test(trimmed) && !trimmed.startsWith('import ') && /\b(?:final|private|val|var|@Bean)\b/.test(trimmed)) {
      components.push({
        kind: 'EmbeddingModel',
        name: 'EmbeddingModel',
        detail: `Embedding model in ${currentClass}`,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    if (/\bFunctionCallback\b/.test(trimmed) && !trimmed.startsWith('import ')) {
      components.push({
        kind: 'FunctionCallback',
        name: 'FunctionCallback',
        detail: trimmed.slice(0, 72),
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // Warn when ChatClient.call() runs inside @Transactional or a reactive Netty event-loop method
    if (/\bchatClient\w*[^;]*\.call\s*\(/i.test(trimmed) || /\.call\s*\(\s*\)\s*\.(?:content|entity|chatResponse)\s*\(/.test(trimmed)) {
      if (inTxMethod) {
        blockingWarnings.push({
          context: 'transactional',
          expression: 'chatClient...call()',
          enclosingClass: currentClass,
          methodName: currentMethod || 'method',
          uri,
          line: i,
        });
      } else if (inReactiveMethod) {
        blockingWarnings.push({
          context: 'reactive',
          expression: 'chatClient...call()',
          enclosingClass: currentClass,
          methodName: currentMethod || 'method',
          uri,
          line: i,
        });
      }
    }

    for (const ch of trimmed) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (braceDepth <= methodBraceDepth) {
          inTxMethod = false;
          inReactiveMethod = false;
          currentMethod = '';
          methodBraceDepth = -1;
        }
      }
    }
  }

  return { components, blockingWarnings };
}
