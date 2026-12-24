import type * as vscode from 'vscode';
import type { SpringPropertyDef } from './yamlParser';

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

export interface SpringAiConfiguredModel {
  provider: string;
  kind: 'chat' | 'embedding' | 'image' | 'audio';
  modelId: string;
  propertyKey?: string;
  deprecatedReason?: string;
  source: 'config' | 'code';
  uri: vscode.Uri;
  line: number;
}

export interface SpringAiModelSuggestion {
  id: string;
  provider: string;
  kind: 'chat' | 'embedding' | 'image' | 'audio';
  description: string;
  deprecatedReason?: string;
}

export interface FileSpringAiFacts {
  components: SpringAiComponentDef[];
  blockingWarnings: SpringAiBlockingWarning[];
  inlineModels: SpringAiConfiguredModel[];
}

export const SPRING_AI_MODEL_CATALOG: Record<string, SpringAiModelSuggestion[]> = {
  'openai:chat': [
    { id: 'gpt-4.1', provider: 'OpenAI', kind: 'chat', description: 'Flagship GPT-4.1 general & coding model' },
    { id: 'gpt-4.1-mini', provider: 'OpenAI', kind: 'chat', description: 'Fast, cost-efficient GPT-4.1 Mini' },
    { id: 'gpt-4.1-nano', provider: 'OpenAI', kind: 'chat', description: 'Ultra-low-latency GPT-4.1 Nano' },
    { id: 'gpt-4o', provider: 'OpenAI', kind: 'chat', description: 'Multimodal GPT-4o model' },
    { id: 'gpt-4o-mini', provider: 'OpenAI', kind: 'chat', description: 'Fast multimodal GPT-4o Mini' },
    { id: 'o3', provider: 'OpenAI', kind: 'chat', description: 'Reasoning model for complex tasks' },
    { id: 'o4-mini', provider: 'OpenAI', kind: 'chat', description: 'Fast reasoning model' },
  ],
  'openai:embedding': [
    { id: 'text-embedding-3-small', provider: 'OpenAI', kind: 'embedding', description: '1536-dim cost-effective embeddings' },
    { id: 'text-embedding-3-large', provider: 'OpenAI', kind: 'embedding', description: '3072-dim high-accuracy embeddings' },
  ],
  'anthropic:chat': [
    { id: 'claude-sonnet-4-20250514', provider: 'Anthropic', kind: 'chat', description: 'Claude Sonnet 4 balanced intelligence & speed' },
    { id: 'claude-opus-4-20250514', provider: 'Anthropic', kind: 'chat', description: 'Claude Opus 4 flagship reasoning model' },
    { id: 'claude-3-7-sonnet-latest', provider: 'Anthropic', kind: 'chat', description: 'Claude 3.7 Sonnet with extended thinking' },
    { id: 'claude-3-5-haiku-latest', provider: 'Anthropic', kind: 'chat', description: 'Claude 3.5 Haiku low-latency model' },
  ],
  'google:chat': [
    { id: 'gemini-2.5-pro', provider: 'Google Gemini', kind: 'chat', description: 'Gemini 2.5 Pro flagship reasoning & coding model' },
    { id: 'gemini-2.5-flash', provider: 'Google Gemini', kind: 'chat', description: 'Gemini 2.5 Flash fast & cost-efficient model' },
    { id: 'gemini-2.0-flash', provider: 'Google Gemini', kind: 'chat', description: 'Gemini 2.0 Flash multimodal workhorse' },
  ],
  'google:embedding': [
    { id: 'text-embedding-004', provider: 'Google Gemini', kind: 'embedding', description: 'Google Vertex/GenAI text embeddings' },
  ],
  'ollama:chat': [
    { id: 'llama3.3', provider: 'Ollama', kind: 'chat', description: 'Meta Llama 3.3 local chat model' },
    { id: 'qwen2.5-coder', provider: 'Ollama', kind: 'chat', description: 'Qwen 2.5 Coder local coding model' },
    { id: 'deepseek-r1', provider: 'Ollama', kind: 'chat', description: 'DeepSeek R1 local reasoning model' },
    { id: 'gemma3', provider: 'Ollama', kind: 'chat', description: 'Google Gemma 3 local multimodal model' },
    { id: 'mistral', provider: 'Ollama', kind: 'chat', description: 'Mistral 7B local model' },
  ],
  'ollama:embedding': [
    { id: 'nomic-embed-text', provider: 'Ollama', kind: 'embedding', description: 'Popular local text embedding model' },
    { id: 'mxbai-embed-large', provider: 'Ollama', kind: 'embedding', description: 'High-accuracy local embeddings' },
  ],
  'mistral:chat': [
    { id: 'mistral-large-latest', provider: 'Mistral AI', kind: 'chat', description: 'Mistral Large flagship model' },
    { id: 'mistral-small-latest', provider: 'Mistral AI', kind: 'chat', description: 'Fast Mistral Small model' },
    { id: 'codestral-latest', provider: 'Mistral AI', kind: 'chat', description: 'Code-specialized Mistral model' },
  ],
  'bedrock:chat': [
    { id: 'anthropic.claude-3-7-sonnet-20250219-v1:0', provider: 'AWS Bedrock', kind: 'chat', description: 'Claude 3.7 Sonnet on Bedrock Converse' },
    { id: 'amazon.nova-pro-v1:0', provider: 'AWS Bedrock', kind: 'chat', description: 'Amazon Nova Pro multimodal model' },
    { id: 'amazon.nova-lite-v1:0', provider: 'AWS Bedrock', kind: 'chat', description: 'Amazon Nova Lite fast model' },
  ],
};

export const SPRING_AI_DEPRECATED_MODELS: Record<string, string> = {
  'gpt-3.5-turbo': 'Legacy GPT-3.5 model — consider migrating to gpt-4.1-mini or gpt-4o-mini.',
  'text-davinci-003': 'Retired OpenAI completions model — migrate to gpt-4.1 or gpt-4o-mini.',
  'gpt-4-vision-preview': 'Deprecated preview model — migrate to gpt-4o or gpt-4.1.',
  'claude-2': 'Retired Claude 2 model — migrate to claude-sonnet-4-20250514.',
  'claude-2.1': 'Retired Claude 2.1 model — migrate to claude-sonnet-4-20250514.',
  'claude-3-sonnet-20240229': 'Deprecated Claude 3 Sonnet — migrate to claude-sonnet-4-20250514.',
  'gemini-pro': 'Retired Gemini 1.0 Pro — migrate to gemini-2.5-flash or gemini-2.5-pro.',
  'gemini-1.0-pro': 'Retired Gemini 1.0 Pro — migrate to gemini-2.5-flash or gemini-2.5-pro.',
  'text-embedding-ada-002': 'Legacy OpenAI embedding model — consider text-embedding-3-small.',
};

function classifySpringAiModelProperty(
  key: string
): { catalogKey: string; provider: string; kind: 'chat' | 'embedding' | 'image' | 'audio' } | undefined {
  const k = key.toLowerCase();
  if (!k.startsWith('spring.ai.')) return undefined;
  const isModelKey =
    k.endsWith('.options.model') ||
    k.endsWith('.chat.options.deployment-name') ||
    k.endsWith('.embedding.options.deployment-name') ||
    k.endsWith('.model');
  if (!isModelKey) return undefined;

  const kind: 'chat' | 'embedding' | 'image' | 'audio' = k.includes('embedding')
    ? 'embedding'
    : k.includes('image')
      ? 'image'
      : k.includes('audio') || k.includes('speech') || k.includes('transcription')
        ? 'audio'
        : 'chat';

  if (k.includes('.azure.openai.')) return { catalogKey: `openai:${kind}`, provider: 'Azure OpenAI', kind };
  if (k.includes('.openai.')) return { catalogKey: `openai:${kind}`, provider: 'OpenAI', kind };
  if (k.includes('.anthropic.')) return { catalogKey: `anthropic:${kind}`, provider: 'Anthropic', kind };
  if (k.includes('.vertex.ai.gemini.') || k.includes('.google.genai.')) {
    return { catalogKey: `google:${kind}`, provider: 'Google Gemini', kind };
  }
  if (k.includes('.ollama.')) return { catalogKey: `ollama:${kind}`, provider: 'Ollama', kind };
  if (k.includes('.mistralai.')) return { catalogKey: `mistral:${kind}`, provider: 'Mistral AI', kind };
  if (k.includes('.bedrock.')) return { catalogKey: `bedrock:${kind}`, provider: 'AWS Bedrock', kind };
  return { catalogKey: '', provider: 'Spring AI', kind };
}

export function getSpringAiModelSuggestionsForProperty(key: string): SpringAiModelSuggestion[] {
  const cls = classifySpringAiModelProperty(key);
  if (!cls || !cls.catalogKey) return [];
  return SPRING_AI_MODEL_CATALOG[cls.catalogKey] ?? [];
}

export function detectSpringAiModelFromProperty(
  prop: SpringPropertyDef,
  resolvedValue?: string
): SpringAiConfiguredModel | undefined {
  const cls = classifySpringAiModelProperty(prop.key);
  if (!cls) return undefined;
  const modelId = (resolvedValue ?? prop.rawValue).trim();
  if (!modelId || modelId.startsWith('${')) return undefined;
  return {
    provider: cls.provider,
    kind: cls.kind,
    modelId,
    propertyKey: prop.key,
    deprecatedReason: SPRING_AI_DEPRECATED_MODELS[modelId.toLowerCase()],
    source: 'config',
    uri: prop.uri,
    line: prop.line,
  };
}

export function parseSpringAiFacts(uri: vscode.Uri, content: string): FileSpringAiFacts {
  const components: SpringAiComponentDef[] = [];
  const blockingWarnings: SpringAiBlockingWarning[] = [];
  const inlineModels: SpringAiConfiguredModel[] = [];

  if (
    !/\b(?:ChatClient|ChatOptions|OpenAiChatOptions|AnthropicChatOptions|VertexAiGeminiChatOptions|OllamaOptions|VectorStore|EmbeddingModel|QuestionAnswerAdvisor|MessageChatMemoryAdvisor|PromptChatMemoryAdvisor|SimpleLoggerAdvisor|FunctionCallback|@Tool\b|org\.springframework\.ai)\b/.test(
      content
    )
  ) {
    return { components, blockingWarnings, inlineModels };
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

    // Detect programmatic model configuration (.model("gpt-4o") / withModel("claude-..."))
    const modelCallM = trimmed.match(/\.(?:with)?[Mm]odel\s*\(\s*"([A-Za-z0-9_.:/-]+)"\s*\)/);
    if (modelCallM && !trimmed.startsWith('import ')) {
      const modelId = modelCallM[1];
      const provider = /claude/i.test(modelId)
        ? 'Anthropic'
        : /gemini/i.test(modelId)
          ? 'Google Gemini'
          : /^(?:gpt-|o[134]|text-embedding)/i.test(modelId)
            ? 'OpenAI'
            : /mistral|codestral/i.test(modelId)
              ? 'Mistral AI'
              : /llama|qwen|deepseek|gemma|nomic/i.test(modelId)
                ? 'Ollama'
                : 'Spring AI';
      const kind: SpringAiConfiguredModel['kind'] = /embed/i.test(modelId) ? 'embedding' : 'chat';
      inlineModels.push({
        provider,
        kind,
        modelId,
        deprecatedReason: SPRING_AI_DEPRECATED_MODELS[modelId.toLowerCase()],
        source: 'code',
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

  return { components, blockingWarnings, inlineModels };
}
