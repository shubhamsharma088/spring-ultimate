import {
  ExceptionDetectiveProfile,
  matchCatalogForPackage,
  matchExceptionDetective,
} from '../index/javaLibCatalog';
import type { ExceptionHandlerDef } from '../index/webPipelineParser';
import { stripAnsi } from './logParser';

export type FrameRole = 'app' | 'proxy' | 'connector' | 'spring' | 'lib' | 'jdk';

export interface AnalyzedStackFrame {
  raw: string;
  className: string;
  simpleClass: string;
  methodName: string;
  fileName?: string;
  lineNumber?: number;
  moduleName?: string;
  role: FrameRole;
  isAppFrame: boolean;
  isProxy: boolean;
  isVirtualThread: boolean;
  layerLabel: string;
  emoji: string;
  color: string;
  catalogId?: string;
  note?: string;
}

export interface FrameCluster {
  kind: 'single' | 'folded';
  role: FrameRole;
  layerLabel: string;
  emoji: string;
  color: string;
  catalogId?: string;
  frames: AnalyzedStackFrame[];
}

export interface StackCauseBlock {
  index: number;
  relation: 'thrown' | 'causedBy' | 'suppressed';
  exceptionClass: string;
  simpleException: string;
  message: string;
  extraMessageLines: string[];
  frames: AnalyzedStackFrame[];
  clusters: FrameCluster[];
  omittedCount: number;
  isRootCause: boolean;
  detective?: ExceptionDetectiveProfile;
}

export interface StackLayerStat {
  label: string;
  emoji: string;
  color: string;
  count: number;
  pct: number;
  catalogId?: string;
}

export interface AnalyzedStackTrace {
  ok: boolean;
  raw: string;
  causes: StackCauseBlock[];
  rootCause?: {
    exceptionClass: string;
    simpleException: string;
    message: string;
  };
  blameFrame?: AnalyzedStackFrame;
  detective: {
    emoji: string;
    title: string;
    severity: 'critical' | 'high' | 'medium';
    plainEnglish: string;
    likelyCauses: string[];
    howToFix: string[];
    relatedLibIds: string[];
  };
  totalFrames: number;
  appFrameCount: number;
  proxyFrameCount: number;
  usesVirtualThread: boolean;
  layerBreakdown: StackLayerStat[];
  involvedLibs: Array<{
    id: string;
    name: string;
    emoji: string;
    nickname: string;
    color: string;
    protocol?: string;
    frameCount: number;
  }>;
  matchedErrorHandlers: Array<{
    adviceClass: string;
    methodName: string;
    matchedException: string;
    httpStatus?: string;
    returnsProblemDetail: boolean;
    uri: string;
    line: number;
  }>;
  aiSummary: string;
}

const EXCEPTION_HEADER_RE =
  /^(Caused by:\s+|Suppressed:\s+)?([a-zA-Z0-9_$.]+(?:Exception|Error|Throwable))(?::\s*(.*))?$/;

const FRAME_RE =
  /^\s*at\s+(?:([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?)\/)?([\w.$<>-]+)\.([\w$<>-]+)\(([^)]*)\)/;

const OMITTED_RE = /^\s*\.\.\.\s+(\d+)\s+(?:more|common frames omitted)/;

function classifyFrame(
  raw: string,
  className: string,
  methodName: string,
  fileName: string | undefined,
  lineNumber: number | undefined,
  moduleName: string | undefined,
  appPrefixes: string[]
): AnalyzedStackFrame {
  const simpleClass = className.split('.').pop() || className;
  const isProxy =
    /\$\$SpringCGLIB\$\$|\$\$EnhancerBySpringCGLIB\$\$|\$\$FastClassBySpringCGLIB\$\$|\$Proxy\d+|CglibAopProxy|JdkDynamicAopProxy/.test(
      className
    );
  const isVirtualThread = className === 'java.lang.VirtualThread' || className.startsWith('jdk.internal.vm.');
  const isAppByPrefix = appPrefixes.some((p) => p && className.startsWith(p));

  if (isProxy) {
    return {
      raw,
      className,
      simpleClass,
      methodName,
      fileName,
      lineNumber,
      moduleName,
      role: 'proxy',
      isAppFrame: false,
      isProxy: true,
      isVirtualThread: false,
      layerLabel: 'Spring AOP / Proxy',
      emoji: '🪄',
      color: '#6c96bd',
      catalogId: 'spring-boot-starter-aop',
      note: isAppByPrefix
        ? 'Spring CGLIB proxy subclass intercepting @Transactional, @Retry, @CircuitBreaker, or @Async on your bean'
        : 'Spring AOP proxy interceptor chain',
    };
  }

  if (isAppByPrefix) {
    return {
      raw,
      className,
      simpleClass,
      methodName,
      fileName,
      lineNumber,
      moduleName,
      role: 'app',
      isAppFrame: true,
      isProxy: false,
      isVirtualThread: false,
      layerLabel: 'Your Code',
      emoji: '🟢',
      color: '#6ea178',
      note: 'Click to jump directly to this line in VS Code',
    };
  }

  const matchedLib = matchCatalogForPackage(className);
  if (matchedLib) {
    const isConnector =
      matchedLib.category === 'data-connector' ||
      matchedLib.category === 'messaging' ||
      matchedLib.category === 'cloud-connector';
    const isSpring = matchedLib.category === 'spring-web' || matchedLib.category === 'spring-core';

    let note: string | undefined;
    if (className.endsWith('DispatcherServlet') && methodName === 'doDispatch') {
      note = 'Spring MVC front controller routing HTTP request to your @RestController';
    } else if (className.includes('CircuitBreakerAspect') || className.includes('RetryAspect')) {
      note = 'Resilience4j AOP aspect enforcing fault-tolerance policy';
    } else if (className.includes('TransactionInterceptor') || className.includes('TransactionAspectSupport')) {
      note = 'Spring @Transactional boundary opening/committing/rolling back JDBC transaction';
    } else if (className.includes('HikariPool') && methodName.includes('getConnection')) {
      note = 'Borrowing a live DB connection from HikariCP pool';
    }

    return {
      raw,
      className,
      simpleClass,
      methodName,
      fileName,
      lineNumber,
      moduleName,
      role: isConnector ? 'connector' : isSpring ? 'spring' : 'lib',
      isAppFrame: false,
      isProxy: false,
      isVirtualThread: false,
      layerLabel: matchedLib.name,
      emoji: matchedLib.emoji,
      color: matchedLib.color,
      catalogId: matchedLib.id,
      note,
    };
  }

  if (className.startsWith('org.springframework.')) {
    return {
      raw,
      className,
      simpleClass,
      methodName,
      fileName,
      lineNumber,
      moduleName,
      role: 'spring',
      isAppFrame: false,
      isProxy: false,
      isVirtualThread: false,
      layerLabel: 'Spring Framework',
      emoji: '🌱',
      color: '#6ea178',
      catalogId: 'spring-boot-starter-web',
    };
  }

  if (/^(?:java\.|javax\.|jakarta\.|jdk\.|sun\.)/.test(className)) {
    return {
      raw,
      className,
      simpleClass,
      methodName,
      fileName,
      lineNumber,
      moduleName,
      role: 'jdk',
      isAppFrame: false,
      isProxy: false,
      isVirtualThread,
      layerLabel: isVirtualThread ? 'JDK Virtual Thread' : 'JDK / Reflection',
      emoji: isVirtualThread ? '⚡' : '☕',
      color: isVirtualThread ? '#baa464' : '#8093a3',
      note: isVirtualThread ? 'Executed on a Java Virtual Thread (Project Loom)' : undefined,
    };
  }

  // Unknown third-party or app class when workspace prefixes didn't match (e.g. pasted external trace)
  const isLikelyExternalApp =
    appPrefixes.length === 0 &&
    !className.startsWith('org.apache.') &&
    !className.startsWith('io.netty.') &&
    !className.startsWith('ch.qos.') &&
    Boolean(lineNumber);

  return {
    raw,
    className,
    simpleClass,
    methodName,
    fileName,
    lineNumber,
    moduleName,
    role: isLikelyExternalApp ? 'app' : 'lib',
    isAppFrame: isLikelyExternalApp,
    isProxy: false,
    isVirtualThread: false,
    layerLabel: isLikelyExternalApp ? 'App Code' : className.split('.').slice(0, 2).join('.'),
    emoji: isLikelyExternalApp ? '🟢' : '📦',
    color: isLikelyExternalApp ? '#6ea178' : '#8093a3',
  };
}

function buildClusters(frames: AnalyzedStackFrame[]): FrameCluster[] {
  const clusters: FrameCluster[] = [];
  for (const frame of frames) {
    // Always keep App frames and named Spring CGLIB bean proxies expanded as spotlight rows
    if (frame.isAppFrame || (frame.isProxy && frame.className.includes('$$SpringCGLIB$$')) || frame.isVirtualThread) {
      clusters.push({
        kind: 'single',
        role: frame.role,
        layerLabel: frame.layerLabel,
        emoji: frame.emoji,
        color: frame.color,
        catalogId: frame.catalogId,
        frames: [frame],
      });
      continue;
    }

    const prev = clusters[clusters.length - 1];
    if (prev && prev.kind === 'folded' && prev.layerLabel === frame.layerLabel) {
      prev.frames.push(frame);
    } else {
      clusters.push({
        kind: 'folded',
        role: frame.role,
        layerLabel: frame.layerLabel,
        emoji: frame.emoji,
        color: frame.color,
        catalogId: frame.catalogId,
        frames: [frame],
      });
    }
  }
  return clusters;
}

export function analyzeStackTrace(
  rawInput: string,
  appPrefixes: string[] = [],
  errorHandlers: ExceptionHandlerDef[] = []
): AnalyzedStackTrace {
  const lines = rawInput
    .split(/\r?\n/)
    .map((l) => stripAnsi(l).replace(/\r$/, ''))
    .filter((l) => l.trim().length > 0);

  const causes: StackCauseBlock[] = [];
  let current: StackCauseBlock | undefined;

  for (const line of lines) {
    const trimmed = line.trim();

    const frameMatch = line.match(FRAME_RE);
    if (frameMatch) {
      if (!current) {
        current = {
          index: 0,
          relation: 'thrown',
          exceptionClass: 'Exception',
          simpleException: 'Exception',
          message: '(Stack trace frames without exception header)',
          extraMessageLines: [],
          frames: [],
          clusters: [],
          omittedCount: 0,
          isRootCause: false,
        };
        causes.push(current);
      }

      const moduleName = frameMatch[1];
      const className = frameMatch[2];
      const methodName = frameMatch[3];
      const locRaw = frameMatch[4];
      const locMatch = locRaw.match(/^([^:]+):(\d+)$/);
      const fileName = locMatch ? locMatch[1] : locRaw && locRaw !== 'Native Method' && locRaw !== 'Unknown Source' ? locRaw : undefined;
      const lineNumber = locMatch ? Number(locMatch[2]) : undefined;

      current.frames.push(
        classifyFrame(line, className, methodName, fileName, lineNumber, moduleName, appPrefixes)
      );
      continue;
    }

    const omitMatch = line.match(OMITTED_RE);
    if (omitMatch && current) {
      current.omittedCount += Number(omitMatch[1]);
      continue;
    }

    const headerMatch = trimmed.match(EXCEPTION_HEADER_RE);
    if (headerMatch) {
      const relPrefix = headerMatch[1]?.trim() ?? '';
      const relation: StackCauseBlock['relation'] = relPrefix.startsWith('Caused by')
        ? 'causedBy'
        : relPrefix.startsWith('Suppressed')
          ? 'suppressed'
          : causes.length === 0
            ? 'thrown'
            : 'causedBy';
      const exceptionClass = headerMatch[2];
      const simpleException = exceptionClass.split('.').pop() || exceptionClass;
      const message = (headerMatch[3] ?? '').trim();
      current = {
        index: causes.length,
        relation,
        exceptionClass,
        simpleException,
        message,
        extraMessageLines: [],
        frames: [],
        clusters: [],
        omittedCount: 0,
        isRootCause: false,
        detective: matchExceptionDetective(exceptionClass),
      };
      causes.push(current);
      continue;
    }

    // Continuation of multi-line exception message (e.g. Jackson reference chain)
    if (current && current.frames.length === 0) {
      current.extraMessageLines.push(trimmed);
    }
  }

  if (causes.length === 0) {
    return {
      ok: false,
      raw: rawInput,
      causes: [],
      detective: {
        emoji: '🔎',
        title: 'Paste or Pick a Java / Spring Stack Trace',
        severity: 'medium',
        plainEnglish: 'No Java exception or stack frames found yet. Paste any stack trace or pick a live exception from your running Spring app.',
        likelyCauses: [],
        howToFix: [],
        relatedLibIds: [],
      },
      totalFrames: 0,
      appFrameCount: 0,
      proxyFrameCount: 0,
      usesVirtualThread: false,
      layerBreakdown: [],
      involvedLibs: [],
      matchedErrorHandlers: [],
      aiSummary: '',
    };
  }

  // Deepest non-suppressed cause is the Root Cause
  let rootCauseBlock = causes[causes.length - 1];
  for (let i = causes.length - 1; i >= 0; i--) {
    if (causes[i].relation !== 'suppressed') {
      rootCauseBlock = causes[i];
      break;
    }
  }
  rootCauseBlock.isRootCause = true;

  // Build clusters & gather stats
  let totalFrames = 0;
  let appFrameCount = 0;
  let proxyFrameCount = 0;
  let usesVirtualThread = false;
  let blameFrame: AnalyzedStackFrame | undefined;

  const layerMap = new Map<string, { label: string; emoji: string; color: string; count: number; catalogId?: string }>();
  const libMap = new Map<string, { id: string; name: string; emoji: string; nickname: string; color: string; protocol?: string; frameCount: number }>();

  for (const c of causes) {
    c.clusters = buildClusters(c.frames);
    for (const f of c.frames) {
      totalFrames++;
      if (f.isAppFrame) {
        appFrameCount++;
        if (!blameFrame) blameFrame = f;
      }
      if (f.isProxy) proxyFrameCount++;
      if (f.isVirtualThread) usesVirtualThread = true;

      const curLayer = layerMap.get(f.layerLabel) ?? {
        label: f.layerLabel,
        emoji: f.emoji,
        color: f.color,
        count: 0,
        catalogId: f.catalogId,
      };
      curLayer.count++;
      layerMap.set(f.layerLabel, curLayer);

      if (f.catalogId) {
        const lib = matchCatalogForPackage(f.className);
        if (lib) {
          const existing = libMap.get(lib.id) ?? {
            id: lib.id,
            name: lib.name,
            emoji: lib.emoji,
            nickname: lib.nickname,
            color: lib.color,
            protocol: lib.protocol,
            frameCount: 0,
          };
          existing.frameCount++;
          libMap.set(lib.id, existing);
        }
      }
    }
  }

  // Also check blameFrame in root cause first if outer had none
  if (!blameFrame) {
    for (let i = causes.length - 1; i >= 0; i--) {
      const f = causes[i].frames.find((x) => x.isAppFrame);
      if (f) {
        blameFrame = f;
        break;
      }
    }
  }

  // Pick best detective profile (prefer deepest root cause match, fallback to outer wrapper match)
  let matchedDetective: ExceptionDetectiveProfile | undefined = rootCauseBlock.detective;
  if (!matchedDetective) {
    for (let i = causes.length - 1; i >= 0; i--) {
      if (causes[i].detective) {
        matchedDetective = causes[i].detective;
        break;
      }
    }
  }

  const involvedLibs = [...libMap.values()].sort((a, b) => b.frameCount - a.frameCount);
  const layerBreakdown: StackLayerStat[] = [...layerMap.values()]
    .sort((a, b) => b.count - a.count)
    .map((l) => ({
      ...l,
      pct: totalFrames > 0 ? Math.max(2, Math.round((l.count / totalFrames) * 100)) : 0,
    }));

  const detective = matchedDetective
    ? {
        emoji: matchedDetective.emoji,
        title: matchedDetective.title,
        severity: matchedDetective.severity,
        plainEnglish: matchedDetective.plainEnglish,
        likelyCauses: matchedDetective.likelyCauses,
        howToFix: matchedDetective.howToFix,
        relatedLibIds: matchedDetective.relatedLibIds,
      }
    : {
        emoji: '🕵️',
        title: `${rootCauseBlock.simpleException} Uncovered`,
        severity: (rootCauseBlock.exceptionClass.endsWith('Error') ? 'critical' : 'high') as 'critical' | 'high' | 'medium',
        plainEnglish:
          rootCauseBlock.message ||
          `${rootCauseBlock.exceptionClass} terminated the call chain${blameFrame ? ` starting near ${blameFrame.simpleClass}.${blameFrame.methodName}()` : ''}.`,
        likelyCauses: [
          blameFrame
            ? `Execution entered your code at ${blameFrame.simpleClass}.${blameFrame.methodName}(${blameFrame.fileName ?? ''}:${blameFrame.lineNumber ?? '?'})`
            : 'Exception originated inside a framework or connector boundary before reaching your controller.',
          ...(proxyFrameCount > 0 ? ['Call crossed Spring AOP / CGLIB proxy interceptors.'] : []),
        ],
        howToFix: [
          blameFrame ? `Inspect ${blameFrame.simpleClass}:${blameFrame.lineNumber ?? 1} and check inputs/state right before the throw.` : 'Inspect the deepest Caused by block and involved connector configuration.',
          'Check related library cards in Deps & Connectors Explorer for known gotchas.',
        ],
        relatedLibIds: involvedLibs.slice(0, 3).map((l) => l.id),
      };

  // Match workspace @ExceptionHandler / @RestControllerAdvice definitions
  const causeSimpleNames = new Set(causes.map((c) => c.simpleException));
  const matchedErrorHandlers: AnalyzedStackTrace['matchedErrorHandlers'] = [];
  const seenHandlerKey = new Set<string>();
  for (const h of errorHandlers) {
    let matchedEx: string | undefined;
    for (const ex of h.handledExceptions) {
      if (causeSimpleNames.has(ex)) {
        matchedEx = ex;
        break;
      }
    }
    if (!matchedEx) {
      for (const ex of h.handledExceptions) {
        if (ex === 'Exception' || ex === 'RuntimeException' || ex === 'Throwable') {
          matchedEx = ex;
          break;
        }
      }
    }
    if (matchedEx) {
      const key = `${h.adviceClass}.${h.methodName}:${h.line}`;
      if (seenHandlerKey.has(key)) continue;
      seenHandlerKey.add(key);
      matchedErrorHandlers.push({
        adviceClass: h.adviceClass,
        methodName: h.methodName,
        matchedException: matchedEx,
        httpStatus: h.httpStatus,
        returnsProblemDetail: h.returnsProblemDetail,
        uri: h.uri.toString(),
        line: h.line,
      });
    }
  }
  // Prefer specific exception matches before generic Exception/RuntimeException fallbacks
  matchedErrorHandlers.sort((a, b) => {
    const aGen = a.matchedException === 'Exception' || a.matchedException === 'RuntimeException' || a.matchedException === 'Throwable' ? 1 : 0;
    const bGen = b.matchedException === 'Exception' || b.matchedException === 'RuntimeException' || b.matchedException === 'Throwable' ? 1 : 0;
    return aGen - bGen;
  });

  // Compact AI Root-Cause Brief
  const aiLines = [
    `# Stack Trace Detective Brief`,
    `Diagnosis: ${detective.title}`,
    `Root Cause: ${rootCauseBlock.exceptionClass}: ${rootCauseBlock.message || '(no message)'}`,
  ];
  if (causes.length > 1) {
    aiLines.push(`Cause Chain: ${causes.map((c) => c.simpleException).join(' -> ')}`);
  }
  if (blameFrame) {
    aiLines.push(
      `First App Frame: ${blameFrame.className}.${blameFrame.methodName}(${blameFrame.fileName ?? '?'}:${blameFrame.lineNumber ?? '?'})`
    );
  }
  if (matchedErrorHandlers.length > 0) {
    const mh = matchedErrorHandlers[0];
    aiLines.push(
      `Global @ExceptionHandler: ${mh.adviceClass}.${mh.methodName}() (matches ${mh.matchedException}${mh.httpStatus ? ` -> HTTP ${mh.httpStatus}` : ''})`
    );
  }
  if (involvedLibs.length > 0) {
    aiLines.push(`Involved Libs/Connectors: ${involvedLibs.map((l) => `${l.name} (${l.frameCount}f)`).join(', ')}`);
  }
  if (usesVirtualThread) aiLines.push('Execution Thread: Java Virtual Thread');
  if (proxyFrameCount > 0) aiLines.push(`Spring AOP Proxies: ${proxyFrameCount} proxy frame(s) in stack`);

  return {
    ok: true,
    raw: rawInput,
    causes,
    rootCause: {
      exceptionClass: rootCauseBlock.exceptionClass,
      simpleException: rootCauseBlock.simpleException,
      message: rootCauseBlock.message,
    },
    blameFrame,
    detective,
    totalFrames,
    appFrameCount,
    proxyFrameCount,
    usesVirtualThread,
    layerBreakdown,
    involvedLibs,
    matchedErrorHandlers,
    aiSummary: aiLines.join('\n'),
  };
}
