import type { EnvStore, RequestHeader, WorkbenchSection } from './workbenchTypes';

export const ALLOWED_WEBVIEW_MESSAGE_TYPES = new Set([
  'ready',
  'refresh',
  'sectionChanged',
  'popOut',
  'toggleMaximize',
  'jump',
  'openBeanClass',
  'jumpFrame',
  'jumpToFrame',
  'switchProfile',
  'selectJvmPid',
  'configureFeatures',
  'evictCache',
  'runTest',
  'openGraphQl',
  'runSpringApp',
  'copyAiContext',
  'copyMermaid',
  'copyText',
  'clearFocus',
  'openEndpointInDrawer',
  'refreshLive',
  'refreshMemory',
  'refreshJvm',
  'setLiveWatch',
  'runJvmCommand',
  'triggerJvmGc',
  'dismissTooltip',
  'manageTooltips',
  'captureHistogram',
  'refreshThreads',
  'diffThreadSnapshots',
  'refreshStartup',
  'exportOpenApi',
  'exportHttpCollection',
  'captureThreadDump',
  'openDumpFile',
  'captureJcmdVt',
  'captureJfrPinning',
  'saveEnvStore',
  'togglePinHistory',
  'deleteHistory',
  'clearHistory',
  'copyCurl',
  'exportHttp',
  'diffResponses',
  'runSingle',
  'stopSse',
  'startSse',
  'copyAiBurst',
  'runBurst',
  'logClear',
  'logStop',
  'attachRunningApp',
  'focusSpringTerminal',
  'startSpringAppLogs',
  'restartInAttachedTerminal',
  'enableLiveLogTap',
  'startLoki',
  'startActuatorLogfile',
  'openLogFile',
  'loadActiveEditorLogs',
  'startDockerService',
  'setLoggerLevel',
  'exportLogs',
  'analyzeStackTrace',
  'openDependencyCard',
  'toggleInterviewMastered',
  'resetInterviewProgress',
] as const);

export type WebviewMessageType =
  typeof ALLOWED_WEBVIEW_MESSAGE_TYPES extends Set<infer T> ? T : never;

export type WebviewToHostMessage =
  | { type: 'ready' | 'refresh' | 'popOut' | 'toggleMaximize' | 'switchProfile' | 'configureFeatures' | 'runSpringApp' | 'clearFocus' | 'refreshLive' | 'refreshMemory' | 'refreshJvm' | 'triggerJvmGc' | 'manageTooltips' | 'captureHistogram' | 'refreshThreads' | 'refreshStartup' | 'exportOpenApi' | 'exportHttpCollection' | 'captureThreadDump' | 'openDumpFile' | 'captureJcmdVt' | 'clearHistory' | 'stopSse' | 'logClear' | 'logStop' | 'attachRunningApp' | 'focusSpringTerminal' | 'startSpringAppLogs' | 'restartInAttachedTerminal' | 'enableLiveLogTap' | 'startActuatorLogfile' | 'openLogFile' | 'loadActiveEditorLogs' }
  | { type: 'diffThreadSnapshots'; delayMs?: number }
  | { type: 'setLiveWatch'; enabled?: boolean; intervalMs?: number }
  | { type: 'runJvmCommand'; commandId: string }
  | { type: 'selectJvmPid'; pid: string }
  | { type: 'dismissTooltip'; topicId: string }
  | { type: 'sectionChanged'; section: WorkbenchSection; sub?: string }
  | { type: 'jump'; uri: string; line?: number; col?: number }
  | { type: 'openBeanClass'; fqn: string; typeName?: string }
  | { type: 'jumpFrame'; frame: string }
  | { type: 'jumpToFrame'; fileName?: string; className?: string; line?: number }
  | { type: 'evictCache'; cacheName?: string }
  | { type: 'runTest'; className: string; methodName?: string; debug?: boolean }
  | { type: 'openGraphQl'; operationName: string; kind?: string }
  | { type: 'copyAiContext' | 'copyText' | 'copyAiBurst' | 'exportLogs'; text: string }
  | { type: 'copyMermaid'; mermaid: string }
  | { type: 'openEndpointInDrawer'; endpointId: string }
  | { type: 'captureJfrPinning'; durationSec?: number }
  | { type: 'saveEnvStore'; envStore: EnvStore }
  | { type: 'togglePinHistory' | 'deleteHistory'; id: string }
  | { type: 'copyCurl' | 'exportHttp'; method?: string; url?: string; headers?: RequestHeader[]; body?: string; label?: string }
  | { type: 'diffResponses'; baseline?: string; current?: string; label?: string }
  | { type: 'runSingle'; method?: string; url?: string; headers?: RequestHeader[]; body?: string; label?: string; target?: string }
  | { type: 'startSse'; url?: string; headers?: RequestHeader[] }
  | { type: 'runBurst'; method?: string; url?: string; headers?: RequestHeader[]; body?: string; totalRequests?: number; concurrency?: number; delayMs?: number; correlateActuator?: boolean; captureThreads?: boolean }
  | { type: 'startLoki'; lokiBase?: string; query?: string }
  | { type: 'startDockerService'; composeFile?: string; serviceName?: string }
  | { type: 'setLoggerLevel'; logger: string; level: string }
  | { type: 'analyzeStackTrace'; raw: string }
  | { type: 'openDependencyCard'; libId: string }
  | { type: 'toggleInterviewMastered'; questionId: string }
  | { type: 'resetInterviewProgress' };

const VALID_SECTIONS = new Set<WorkbenchSection>(['arch', 'java', 'magic', 'concurrency', 'interview', 'http', 'logs']);

/**
 * Validates incoming postMessage payloads from the webview before host dispatch.
 * Rejects non-objects, unknown message types, and missing required fields.
 */
export function parseWebviewMessage(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== 'string' || !ALLOWED_WEBVIEW_MESSAGE_TYPES.has(obj.type as WebviewMessageType)) {
    return undefined;
  }

  switch (obj.type) {
    case 'sectionChanged':
      if (typeof obj.section !== 'string' || !VALID_SECTIONS.has(obj.section as WorkbenchSection)) {
        return undefined;
      }
      break;
    case 'jump':
      if (typeof obj.uri !== 'string' || !obj.uri.trim()) return undefined;
      break;
    case 'openBeanClass':
      if (typeof obj.fqn !== 'string' || !obj.fqn.trim()) return undefined;
      break;
    case 'setLoggerLevel':
      if (typeof obj.logger !== 'string' || typeof obj.level !== 'string') return undefined;
      break;
    case 'analyzeStackTrace':
      if (typeof obj.raw !== 'string') return undefined;
      break;
    case 'openDependencyCard':
      if (typeof obj.libId !== 'string' || !obj.libId.trim()) return undefined;
      break;
    case 'runTest':
      if (typeof obj.className !== 'string' || !obj.className.trim()) return undefined;
      break;
    case 'runJvmCommand':
      if (typeof obj.commandId !== 'string' || !obj.commandId.trim()) return undefined;
      break;
    case 'selectJvmPid':
      if (typeof obj.pid !== 'string') return undefined;
      break;
    case 'setLiveWatch': {
      const hasEnabled = obj.enabled !== undefined;
      const hasInterval = obj.intervalMs !== undefined;
      if (!hasEnabled && !hasInterval) return undefined;
      if (hasEnabled && typeof obj.enabled !== 'boolean') return undefined;
      if (
        hasInterval &&
        (typeof obj.intervalMs !== 'number' ||
          !Number.isFinite(obj.intervalMs) ||
          obj.intervalMs < 1000 ||
          obj.intervalMs > 60000)
      ) {
        return undefined;
      }
      break;
    }
    case 'dismissTooltip':
      if (typeof obj.topicId !== 'string' || !obj.topicId.trim()) return undefined;
      break;
    case 'toggleInterviewMastered':
      if (typeof obj.questionId !== 'string' || !obj.questionId.trim()) return undefined;
      break;
    default:
      break;
  }

  return obj;
}
