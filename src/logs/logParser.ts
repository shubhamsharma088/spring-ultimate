export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | 'TRACE' | 'OTHER';

export interface ParsedStackFrame {
  raw: string;
  className?: string;
  methodName?: string;
  fileName?: string;
  lineNumber?: number;
  isAppFrame: boolean;
}

export interface ParsedLogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  logger: string;
  loggerSimple: string;
  thread?: string;
  mdc: Record<string, string>;
  message: string;
  raw: string;
  stackLines: string[];
  stackFrames: ParsedStackFrame[];
  rootCause?: string;
  isAppLogger: boolean;
}

const OSC_REGEX = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;
const ANSI_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-9;?]*[ -/]*[@-~])/g;
const CTRL_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export interface SpringRuntimeSignal {
  isSpringSignature?: boolean;
  appClass?: string;
  javaVersion?: string;
  pid?: number;
  classPathDir?: string;
  workingDir?: string;
  activeProfiles?: string[];
  port?: number;
  scheme?: 'http' | 'https';
  contextPath?: string;
  actuatorBasePath?: string;
  startedInSec?: number;
  failedToStart?: boolean;
  shuttingDown?: boolean;
}

const FRAMEWORK_PREFIXES = [
  'java.',
  'javax.',
  'jakarta.',
  'jdk.',
  'sun.',
  'org.springframework.',
  'org.apache.catalina.',
  'org.apache.coyote.',
  'org.apache.tomcat.',
  'org.hibernate.',
  'io.netty.',
  'reactor.',
  'com.fasterxml.',
];

export function stripAnsi(line: string): string {
  return line
    .replace(OSC_REGEX, '')
    .replace(ANSI_REGEX, '')
    .replace(CTRL_REGEX, '');
}

/**
 * Inspects a single cleaned log line for Spring Boot lifecycle & runtime signals
 * (PID, active profiles, bound server port/context-path, startup completion, shutdown).
 */
export function detectSpringRuntimeSignal(rawLine: string): SpringRuntimeSignal | undefined {
  const line = stripAnsi(rawLine).trim();
  if (!line) return undefined;

  const signal: SpringRuntimeSignal = {};
  let matched = false;

  // :: Spring Boot :: (v3.x.x)
  if (/::\s*Spring Boot\s*::/i.test(line)) {
    signal.isSpringSignature = true;
    matched = true;
  }

  // Starting ResilienceLabApplication using Java 21.0.4 with PID 12345 (/path/to/classes started by user in /path/to/dir)
  const startingMatch = line.match(
    /\bStarting\s+([A-Za-z0-9_$.]+)\s+(?:v[\w.-]+\s+)?using\s+Java\s+([\w.+_-]+)\s+with\s+PID\s+(\d+)(?:\s+\(([^)]+)\))?/
  );
  if (startingMatch) {
    signal.isSpringSignature = true;
    signal.appClass = startingMatch[1];
    signal.javaVersion = startingMatch[2];
    signal.pid = Number(startingMatch[3]);
    if (startingMatch[4]) {
      const paren = startingMatch[4].trim();
      const startedByMatch = paren.match(/^(.+?)\s+started\s+by\s+.+?\s+in\s+(.+)$/);
      if (startedByMatch) {
        signal.classPathDir = startedByMatch[1].trim();
        signal.workingDir = startedByMatch[2].trim();
      } else {
        signal.classPathDir = paren;
      }
    }
    matched = true;
  }

  // Active profiles
  const activeProfMatch = line.match(/\bThe following \d+ profiles? (?:is|are) active:\s*(.+)$/);
  if (activeProfMatch) {
    signal.isSpringSignature = true;
    const profiles = [...activeProfMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean);
    if (profiles.length > 0) {
      signal.activeProfiles = profiles;
    } else {
      const fallback = activeProfMatch[1]
        .split(/[,\s]+/)
        .map((s) => s.replace(/^["']|["']$/g, '').trim())
        .filter(Boolean);
      if (fallback.length > 0) signal.activeProfiles = fallback;
    }
    matched = true;
  } else if (/\bNo active profile set, falling back to \d+ default profile/i.test(line)) {
    signal.isSpringSignature = true;
    signal.activeProfiles = ['default'];
    matched = true;
  }

  // Tomcat / Netty / Jetty / Undertow started on port(s): 8080 (http) with context path '/api'
  const serverStartedMatch = line.match(
    /\b(?:Tomcat|Netty|Jetty|Undertow)\s+started\s+on\s+port(?:\(s\):)?\s+(\d+)(?:\s+\((https?)\))?(?:.*?with\s+context\s+path\s+'([^']*)')?/i
  );
  if (serverStartedMatch) {
    signal.isSpringSignature = true;
    signal.port = Number(serverStartedMatch[1]);
    signal.scheme = serverStartedMatch[2]?.toLowerCase() === 'https' ? 'https' : 'http';
    if (serverStartedMatch[3] !== undefined) {
      signal.contextPath = serverStartedMatch[3];
    }
    matched = true;
  }

  // Tomcat initialized with port 8080 (http)
  if (!signal.port) {
    const initPortMatch = line.match(/\b(?:Tomcat|Jetty|Undertow)\s+initialized\s+with\s+port(?:\(s\):)?\s+(\d+)/i);
    if (initPortMatch) {
      signal.isSpringSignature = true;
      matched = true;
    }
  }

  // Exposing 9 endpoints beneath base path '/actuator'
  const actuatorPathMatch = line.match(/\bExposing\s+\d+\s+endpoints?\s+beneath\s+base\s+path\s+'([^']+)'/i);
  if (actuatorPathMatch) {
    signal.isSpringSignature = true;
    signal.actuatorBasePath = actuatorPathMatch[1];
    matched = true;
  }

  // Started ResilienceLabApplication in 2.345 seconds (process running for 2.8)
  const startedMatch = line.match(/\bStarted\s+([A-Za-z0-9_$.]+)\s+in\s+(\d+(?:\.\d+)?)\s+seconds\b/);
  if (startedMatch) {
    signal.isSpringSignature = true;
    signal.appClass = startedMatch[1];
    signal.startedInSec = Number(startedMatch[2]);
    matched = true;
  }

  // Startup failure
  if (/\bAPPLICATION FAILED TO START\b/.test(line) || /\bWeb server failed to start\b/i.test(line)) {
    signal.isSpringSignature = true;
    signal.failedToStart = true;
    matched = true;
  }

  // Shutdown
  if (
    /\bCommencing graceful shutdown\b/i.test(line) ||
    /\bGraceful shutdown complete\b/i.test(line) ||
    /\bStopping service \[Tomcat\]/i.test(line)
  ) {
    signal.shuttingDown = true;
    matched = true;
  }

  // Generic Spring Boot standard log line format for sniffing
  if (
    !matched &&
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s+(?:ERROR|WARN|INFO|DEBUG|TRACE)\s+\d+\s+---\s+\[/.test(
      line
    )
  ) {
    signal.isSpringSignature = true;
    matched = true;
  }

  return matched ? signal : undefined;
}

function normalizeLevel(raw: string | undefined): LogLevel {
  const u = (raw ?? '').trim().toUpperCase();
  if (u === 'ERROR' || u === 'FATAL' || u === 'SEVERE') return 'ERROR';
  if (u === 'WARN' || u === 'WARNING') return 'WARN';
  if (u === 'INFO') return 'INFO';
  if (u === 'DEBUG' || u === 'FINE') return 'DEBUG';
  if (u === 'TRACE' || u === 'FINER' || u === 'FINEST') return 'TRACE';
  return 'OTHER';
}

function simpleLoggerName(logger: string): string {
  const cleaned = logger.trim();
  const idx = cleaned.lastIndexOf('.');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function isAppClassOrLogger(name: string, appPrefixes: string[]): boolean {
  if (!name) return false;
  if (appPrefixes.some((p) => name.startsWith(p))) return true;
  if (FRAMEWORK_PREFIXES.some((p) => name.startsWith(p))) return false;
  // Unqualified short class names (like DependencyIsolationService from %logger{0}) are usually app classes
  if (!name.includes('.') && /^[A-Z][A-Za-z0-9_]+$/.test(name)) return true;
  return false;
}

function parseStackFrame(line: string, appPrefixes: string[]): ParsedStackFrame {
  const m = line.match(/^\s*at\s+([\w.$]+)\.([\w$<>]+)\(([^:)]+):(\d+)\)/);
  if (!m) {
    return { raw: line, isAppFrame: false };
  }
  const className = m[1];
  const methodName = m[2];
  const fileName = m[3];
  const lineNumber = Number(m[4]);
  return {
    raw: line,
    className,
    methodName,
    fileName,
    lineNumber,
    isAppFrame: isAppClassOrLogger(className, appPrefixes),
  };
}

function isStackContinuation(line: string): boolean {
  return (
    /^\s+at\s+[\w.$<>]+\(/.test(line) ||
    /^\s*Caused by:\s+/.test(line) ||
    /^\s*Suppressed:\s+/.test(line) ||
    /^\s*\.\.\.\s+\d+\s+(?:more|common frames omitted)/.test(line) ||
    /^[a-zA-Z0-9_.$]+(?:Exception|Error|Throwable)(?::|$)/.test(line.trim())
  );
}

function extractRootCause(stackLines: string[]): string | undefined {
  let root: string | undefined;
  for (const line of stackLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('Caused by:')) {
      root = trimmed.replace(/^Caused by:\s*/, '');
    } else if (!root && /^[a-zA-Z0-9_.$]+(?:Exception|Error|Throwable)(?::|$)/.test(trimmed)) {
      root = trimmed;
    }
  }
  return root;
}

export class SpringLogStreamParser {
  private nextId = 1;
  private lastEntry: ParsedLogEntry | undefined;

  constructor(private readonly appPrefixes: string[] = []) {}

  public reset(): void {
    this.nextId = 1;
    this.lastEntry = undefined;
  }

  public parseLines(rawLines: string[]): { added: ParsedLogEntry[]; updatedLast: ParsedLogEntry | undefined } {
    const added: ParsedLogEntry[] = [];
    let updatedLast: ParsedLogEntry | undefined;

    for (const rawLine of rawLines) {
      const line = stripAnsi(rawLine).replace(/\r$/, '');
      if (!line.trim()) continue;

      // 1. Try Structured JSON log (Spring Boot 3.4+ / Logstash / ECS)
      if (line.trimStart().startsWith('{') && line.trimEnd().endsWith('}')) {
        const jsonEntry = this.tryParseJson(line);
        if (jsonEntry) {
          this.lastEntry = jsonEntry;
          added.push(jsonEntry);
          continue;
        }
      }

      // 2. Stack trace continuation attached to previous entry
      if (this.lastEntry && isStackContinuation(line)) {
        this.attachStackLine(this.lastEntry, line);
        updatedLast = this.lastEntry;
        continue;
      }

      // 3. Parse structured text Spring Boot log formats
      const entry = this.parseTextLine(line);
      this.lastEntry = entry;
      added.push(entry);
    }

    return { added, updatedLast };
  }

  private attachStackLine(entry: ParsedLogEntry, line: string): void {
    entry.stackLines.push(line);
    if (/^\s+at\s+/.test(line)) {
      entry.stackFrames.push(parseStackFrame(line, this.appPrefixes));
    }
    entry.rootCause = extractRootCause(entry.stackLines) ?? entry.rootCause;
  }

  private tryParseJson(line: string): ParsedLogEntry | undefined {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj !== 'object' || obj === null) return undefined;
      if (!('message' in obj) && !('msg' in obj) && !('level' in obj)) return undefined;

      const timestamp = String(obj['@timestamp'] ?? obj.timestamp ?? obj.time ?? '');
      const level = normalizeLevel(String(obj.level ?? obj.severity ?? 'INFO'));
      const logger = String(obj.logger_name ?? obj.logger ?? obj['log.logger'] ?? '');
      const thread = obj.thread_name ?? obj.thread ?? obj['process.thread.name'];
      const message = String(obj.message ?? obj.msg ?? '');

      const knownKeys = new Set([
        '@timestamp',
        'timestamp',
        'time',
        '@version',
        'level',
        'severity',
        'level_value',
        'logger_name',
        'logger',
        'log.logger',
        'thread_name',
        'thread',
        'process.thread.name',
        'message',
        'msg',
        'stack_trace',
        'stackTrace',
        'exception',
        'error.stack_trace',
      ]);
      const mdc: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (!knownKeys.has(k) && v !== null && v !== undefined && typeof v !== 'object') {
          mdc[k] = String(v);
        }
      }

      const stackRaw = String(obj.stack_trace ?? obj.stackTrace ?? obj.exception ?? obj['error.stack_trace'] ?? '');
      const stackLines = stackRaw ? stackRaw.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
      const stackFrames = stackLines
        .filter((l) => /^\s*at\s+/.test(l))
        .map((l) => parseStackFrame(l, this.appPrefixes));

      const entry: ParsedLogEntry = {
        id: this.nextId++,
        timestamp: timestamp.includes('T') ? timestamp.split('T')[1].replace(/Z$/, '').slice(0, 12) : timestamp,
        level,
        logger,
        loggerSimple: simpleLoggerName(logger),
        thread: thread ? String(thread) : undefined,
        mdc,
        message,
        raw: line,
        stackLines,
        stackFrames,
        rootCause: extractRootCause(stackLines),
        isAppLogger: isAppClassOrLogger(logger, this.appPrefixes),
      };
      return entry;
    } catch {
      return undefined;
    }
  }

  private parseTextLine(line: string): ParsedLogEntry {
    // Format A: Standard Spring Boot console (PID optional so live Logback/Log4j2 tap lines also parse cleanly)
    // 2026-12-22T16:45:12.340Z  INFO 12345 --- [app] [nio-8080-exec-1] c.l.r.RetryLabService : message
    const springStd = line.match(
      /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(ERROR|WARN|INFO|DEBUG|TRACE|FATAL)\s+(?:\d+\s+)?---\s+(?:\[([^\]]*)\]\s+)?\[([^\]]*)\]\s+([^\s:]+)\s*:\s*(.*)$/
    );
    if (springStd) {
      const ts = springStd[1];
      const level = normalizeLevel(springStd[2]);
      const appOrMdc = springStd[3]?.trim();
      const thread = springStd[4]?.trim();
      const logger = springStd[5]?.trim();
      const message = springStd[6] ?? '';
      const mdc: Record<string, string> = {};
      if (appOrMdc) mdc.app = appOrMdc;
      return {
        id: this.nextId++,
        timestamp: ts.includes('T') ? ts.split('T')[1].slice(0, 12) : ts.slice(11, 23),
        level,
        logger,
        loggerSimple: simpleLoggerName(logger),
        thread,
        mdc,
        message,
        raw: line,
        stackLines: [],
        stackFrames: [],
        isAppLogger: isAppClassOrLogger(logger, this.appPrefixes),
      };
    }

    // Format B: Compact MDC Spring format (e.g. 16:45:12.340  WARN [isolation   ] DependencyIsolationService : msg)
    const compact = line.match(
      /^(\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)\s+(ERROR|WARN|INFO|DEBUG|TRACE|FATAL)\s+\[([^\]]+)\]\s+([^\s:]+)\s*:\s*(.*)$/
    );
    if (compact) {
      const mdcTag = compact[3].trim();
      const logger = compact[4].trim();
      return {
        id: this.nextId++,
        timestamp: compact[1],
        level: normalizeLevel(compact[2]),
        logger,
        loggerSimple: simpleLoggerName(logger),
        mdc: mdcTag ? { tag: mdcTag } : {},
        message: compact[5] ?? '',
        raw: line,
        stackLines: [],
        stackFrames: [],
        isAppLogger: isAppClassOrLogger(logger, this.appPrefixes),
      };
    }

    // Format C: Loki/prefix style `[isolation] DependencyIsolationService : msg`
    const bracketed = line.match(/^\[([^\]]+)\]\s+([^\s:]+)\s*:\s*(.*)$/);
    if (bracketed) {
      const tag = bracketed[1].trim();
      const logger = bracketed[2].trim();
      const msg = bracketed[3] ?? '';
      const inferredLevel: LogLevel =
        /\b(ERROR|Exception|FAILED)\b/.test(msg)
          ? 'ERROR'
          : /\b(WARN|OPEN|BLOCKED|TIMEOUT|RETRY)\b/.test(msg)
          ? 'WARN'
          : 'INFO';
      return {
        id: this.nextId++,
        timestamp: new Date().toLocaleTimeString(),
        level: inferredLevel,
        logger,
        loggerSimple: simpleLoggerName(logger),
        mdc: tag ? { tag } : {},
        message: msg,
        raw: line,
        stackLines: [],
        stackFrames: [],
        isAppLogger: isAppClassOrLogger(logger, this.appPrefixes),
      };
    }

    // Fallback: detect any level token anywhere in line
    const lvlMatch = line.match(/\b(ERROR|WARN|INFO|DEBUG|TRACE)\b/);
    return {
      id: this.nextId++,
      timestamp: '',
      level: lvlMatch ? normalizeLevel(lvlMatch[1]) : 'OTHER',
      logger: '',
      loggerSimple: '',
      mdc: {},
      message: line,
      raw: line,
      stackLines: [],
      stackFrames: [],
      isAppLogger: false,
    };
  }
}
