import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import {
  fetchActuatorSnapshot,
  fetchResilienceBrief,
  setLiveLogLevel,
} from '../actuator/actuatorClient';
import {
  captureJcmdVirtualThreadDump,
  captureJfrPinningTrace,
  fetchLiveThreadRadar,
  formatLiveThreadAiContext,
} from '../actuator/threadInspector';
import {
  captureClassHistogram,
  fetchLiveMemoryPulse,
  formatMemoryAiContext,
} from '../actuator/memoryInspector';
import { SpringLogStreamParser } from '../logs/logParser';
import { analyzeStackTrace } from '../logs/stackTraceAnalyzer';
import { normalizeServerRoute, parseUiFlows } from '../index/uiFlowParser';
import { parseGradleBuild, parseMavenPom } from '../index/dependencyParser';
import { matchCatalogForDependency } from '../index/javaLibCatalog';
import { parseGatewayRoutesFromProperties } from '../index/outboundClientParser';
import { parseFlywayMigration, parseLiquibaseChangelog } from '../index/migrationParser';
import { parseGraphQlSchemaFile } from '../index/graphqlParser';
import { parseProtoFile } from '../index/grpcParser';
import { computeTestContextAudit } from '../index/testParser';
import { inferAutoCreatedBeans } from '../index/autoBeansCatalog';
import { analyzeJavaLocks } from '../locks/javaLockAnalyzer';
import { buildSecurityAccessMatrix, parseSecurityMatcherRules } from '../navigation/securityMatrixHelper';
import { buildProfileConfigDiff } from '../navigation/profileDiffHelper';
import {
  getWorkspaceSessionPaths,
  verifyActuatorMatchesWorkspace,
  verifyLocalPortOwnership,
} from '../runtime/workspaceJvmMatcher';
import { resolvePathWithinWorkspace, validateHttpUrl } from '../utils/urlSecurity';
import { MCP_TOOLS as TOOLS } from './mcpToolDefinitions';
import {
  buildMcpWorkspaceIdentity as buildIdentityForRoot,
  fakeUri,
  findWorkspaceLogFile as findLogFileForRoot,
  percentile,
  scanWorkspace,
  walkFiles,
} from './mcpWorkspaceScanner';

export { TOOLS };

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function getWorkspaceArg(): string {
  const idx = process.argv.indexOf('--workspace');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  return process.env.SPRING_ULTIMATE_WORKSPACE
    ? path.resolve(process.env.SPRING_ULTIMATE_WORKSPACE)
    : process.cwd();
}

const DEFAULT_WORKSPACE = getWorkspaceArg();

async function readActuatorLogLines(
  actuatorUrl: string,
  identity: ReturnType<typeof buildIdentityForRoot>
): Promise<{ ok: boolean; lines?: string[]; error?: string }> {
  const portCheck = await verifyLocalPortOwnership(actuatorUrl, identity);
  if (!portCheck.ownedByWorkspace) {
    return { ok: false, error: portCheck.reason };
  }
  try {
    const res = await fetch(`${actuatorUrl}/logfile`);
    if (!res.ok) return { ok: false, error: `Actuator /logfile returned HTTP ${res.status}` };
    return { ok: true, lines: (await res.text()).split(/\r?\n/) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function readLokiLogLines(
  properties: ReturnType<typeof scanWorkspace>['properties'],
  resolveProp: (key: string, profile?: string) => string | undefined,
  requestedSource: string
): Promise<{ ok: boolean; lines?: string[]; error?: string }> {
  const lokiProp = properties.find((p) => p.rawValue !== '' && /loki.*url/i.test(p.key));
  const appName = resolveProp('spring.application.name');
  if (!lokiProp && requestedSource === 'auto') {
    return { ok: false, error: 'Loki is not configured in this workspace' };
  }
  if (!appName) {
    return {
      ok: false,
      error: 'spring.application.name is not set (refusing wildcard Loki query across other apps)',
    };
  }
  const lokiPush =
    (lokiProp ? resolveProp(lokiProp.key) : undefined) || 'http://localhost:3100/loki/api/v1/push';
  const lokiBase = lokiPush.replace(/\/loki\/api\/v1\/push.*$/, '');
  const query = `{app="${appName}"}`;
  const endNs = Date.now() * 1_000_000;
  const startNs = (Date.now() - 30 * 60 * 1000) * 1_000_000;
  try {
    const res = await fetch(
      `${lokiBase}/loki/api/v1/query_range?query=${encodeURIComponent(query)}&start=${startNs}&end=${endNs}&limit=300&direction=forward`
    );
    if (!res.ok) return { ok: false, error: `Loki returned HTTP ${res.status}` };
    const json = (await res.json()) as {
      data?: { result?: Array<{ stream?: Record<string, string>; values?: Array<[string, string]> }> };
    };
    const out: string[] = [];
    for (const s of json.data?.result ?? []) {
      const lvl = (s.stream?.level || 'INFO').toUpperCase();
      for (const [tsStr, line] of s.values ?? []) {
        const t = new Date(Math.floor(Number(tsStr) / 1_000_000)).toLocaleTimeString('en-GB', {
          hour12: false,
        });
        out.push(
          line.trimStart().startsWith('{') || /^\d{2}:\d{2}:\d{2}/.test(line)
            ? line
            : `${t}.000 ${lvl} ${line}`
        );
      }
    }
    return { ok: true, lines: out };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runSingleBurstRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string
): Promise<{ durationMs: number; statusKey: string; ok: boolean }> {
  const t0 = performance.now();
  try {
    const init: RequestInit = { method, headers };
    if (body && !['GET', 'HEAD'].includes(method)) init.body = body;
    const res = await fetch(url, init);
    await res.text();
    return {
      durationMs: Math.round(performance.now() - t0),
      statusKey: String(res.status),
      ok: res.ok,
    };
  } catch {
    return {
      durationMs: Math.round(performance.now() - t0),
      statusKey: 'ERR',
      ok: false,
    };
  }
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
  workspaceOverride?: string
): Promise<unknown> {
  const WORKSPACE = workspaceOverride ? path.resolve(workspaceOverride) : DEFAULT_WORKSPACE;
  const buildMcpWorkspaceIdentity = (
    javaFiles: ReturnType<typeof scanWorkspace>['javaFiles'],
    resolveProp: (key: string, profile?: string) => string | undefined
  ) => buildIdentityForRoot(WORKSPACE, javaFiles, resolveProp);
  const findWorkspaceLogFile = (
    resolveProp: (key: string, profile?: string) => string | undefined
  ) => findLogFileForRoot(WORKSPACE, resolveProp);
  if (name === 'spring_list_endpoints') {
    const { javaFiles, baseUrl } = scanWorkspace(WORKSPACE);
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const endpoints = javaFiles
      .flatMap((f) => f.endpoints)
      .filter(
        (e) =>
          !filter ||
          e.path.toLowerCase().includes(filter) ||
          e.httpMethod.toLowerCase().includes(filter) ||
          e.controllerClass.toLowerCase().includes(filter)
      )
      .map((e) => ({
        method: e.httpMethod,
        path: e.path,
        fullUrl: `${baseUrl}${e.path}`,
        controller: `${e.controllerClass}.${e.methodName}()`,
        params: e.params,
        requestBodyType: e.requestBodyType,
        file: path.relative(WORKSPACE, e.uri.fsPath),
        line: e.line + 1,
      }));
    const asyncTriggers = javaFiles
      .flatMap((f) => f.asyncTriggers)
      .filter((t) => !filter || `${t.annotation} ${t.detail} ${t.enclosingClass}`.toLowerCase().includes(filter))
      .map((t) => ({
        kind: t.kind,
        annotation: t.annotation,
        detail: t.detail,
        handler: `${t.enclosingClass}.${t.methodName}()`,
        file: path.relative(WORKSPACE, t.uri.fsPath),
        line: t.line + 1,
      }));
    return { baseUrl, count: endpoints.length, endpoints, asyncTriggerCount: asyncTriggers.length, asyncTriggers };
  }

  if (name === 'spring_list_beans') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const origin = typeof args.origin === 'string' ? args.origin.toLowerCase() : 'all';
    const stereo = typeof args.stereotype === 'string' ? args.stereotype.toLowerCase() : '';
    const allUserBeans = javaFiles.flatMap((f) => f.beans);
    const userBeans =
      origin === 'auto'
        ? []
        : allUserBeans.filter((b) => !stereo || b.stereotype.toLowerCase() === stereo);
    const beanTypes = new Set(allUserBeans.map((b) => b.typeName));
    const edges =
      origin === 'auto'
        ? []
        : javaFiles
            .flatMap((f) => f.injections)
            .filter((inj) => beanTypes.has(inj.targetType))
            .map((inj) => ({ from: inj.enclosingClass, to: inj.targetType, field: inj.fieldOrParamName }));

    let autoBeans: Array<Record<string, unknown>> = [];
    if (origin !== 'user') {
      const buildPaths = walkFiles(WORKSPACE, (p) => /(?:^|[/\\])(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(p));
      const depCoords: Array<{ coord: string; uri?: string; line?: number }> = [];
      for (const bp of buildPaths) {
        try {
          const content = fs.readFileSync(bp, 'utf8');
          const parsed = bp.endsWith('pom.xml') ? parseMavenPom(fakeUri(bp), content) : parseGradleBuild(fakeUri(bp), content);
          for (const d of parsed.dependencies) {
            depCoords.push({ coord: `${d.groupId}:${d.artifactId}`, uri: bp, line: d.line });
          }
        } catch {
          // ignore
        }
      }
      autoBeans = inferAutoCreatedBeans(depCoords, beanTypes).map((ab) => ({
        beanName: ab.beanName,
        typeName: ab.typeName,
        origin: 'auto',
        autoConfigClass: ab.autoConfigClass,
        starterHint: ab.starterHint,
        category: ab.category,
        fqn: ab.fqn,
      }));
    }

    return {
      origin,
      userCount: userBeans.length,
      autoCount: autoBeans.length,
      beans: userBeans.map((b) => ({
        beanName: b.beanName,
        typeName: b.typeName,
        origin: 'user',
        stereotype: b.stereotype,
        fqn: b.fqn,
        file: path.relative(WORKSPACE, b.uri.fsPath),
        line: b.line + 1,
      })),
      autoCreatedBeans: autoBeans,
      injections: edges,
    };
  }

  if (name === 'spring_resolve_property') {
    const key = String(args.key ?? '').trim();
    const profile = typeof args.profile === 'string' && args.profile.trim() ? args.profile.trim() : 'default';
    const { javaFiles, properties, resolveProp } = scanWorkspace(WORKSPACE);
    const matched = properties.filter((p) => p.key === key || p.key.startsWith(`${key}.`));
    const usages = javaFiles
      .flatMap((f) => f.propertyUsages)
      .filter((u) => u.key === key || u.key.startsWith(`${key}.`) || key.startsWith(`${u.key}.`))
      .map((u) => ({
        kind: u.kind,
        key: u.key,
        enclosingClass: u.enclosingClass,
        file: path.relative(WORKSPACE, u.uri.fsPath),
        line: u.line + 1,
      }));
    return {
      key,
      profile,
      resolvedValue: resolveProp(key, profile) ?? null,
      definitions: matched
        .filter((m) => m.rawValue !== '')
        .map((m) => ({
          key: m.key,
          rawValue: m.rawValue,
          resolvedValue: resolveProp(m.key, profile),
          profile: m.profile,
          file: path.relative(WORKSPACE, m.uri.fsPath),
          line: m.line + 1,
        })),
      javaUsages: usages,
    };
  }

  if (name === 'spring_actuator_snapshot') {
    const { javaFiles, actuatorUrl, resolveProp } = scanWorkspace(WORKSPACE);
    const target = typeof args.actuatorBaseUrl === 'string' && args.actuatorBaseUrl.trim()
      ? args.actuatorBaseUrl.trim()
      : actuatorUrl;
    const identity = buildMcpWorkspaceIdentity(javaFiles, resolveProp);
    const portCheck = await verifyLocalPortOwnership(target, identity);
    if (!portCheck.ownedByWorkspace) {
      return { online: false, actuatorUrl: target, error: portCheck.reason };
    }
    const snap = await fetchActuatorSnapshot(target);
    if (snap.online) {
      const actCheck = verifyActuatorMatchesWorkspace(snap, identity);
      if (!actCheck.matches) {
        return { online: false, actuatorUrl: target, error: actCheck.reason };
      }
    }
    return {
      online: snap.online,
      actuatorUrl: snap.baseUrl,
      error: snap.error,
      health: snap.health,
      resilience4j: {
        circuitBreakers: snap.circuitBreakers,
        retries: snap.retries,
        rateLimiters: snap.rateLimiters,
        bulkheads: snap.bulkheads,
        timeLimiters: snap.timeLimiters,
      },
      activeProfiles: snap.env?.activeProfiles,
      metricCount: snap.metricNames?.length ?? 0,
      configuredLoggers: snap.loggers?.filter((l) => l.name === 'ROOT' || l.configuredLevel !== null),
    };
  }

  if (name === 'spring_set_log_level') {
    const { actuatorUrl } = scanWorkspace(WORKSPACE);
    const target = typeof args.actuatorBaseUrl === 'string' && args.actuatorBaseUrl.trim()
      ? args.actuatorBaseUrl.trim()
      : actuatorUrl;
    const logger = String(args.logger ?? 'ROOT');
    const rawLevel = String(args.level ?? 'INFO').toUpperCase();
    const level = rawLevel === 'RESET' || rawLevel === 'NULL' ? null : rawLevel;
    return await setLiveLogLevel(target, logger, level);
  }

  if (name === 'spring_run_burst_test') {
    const { javaFiles, baseUrl, actuatorUrl } = scanWorkspace(WORKSPACE);
    const method = String(args.method ?? 'GET').toUpperCase();
    const rawUrl = String(args.url ?? '/actuator/health');
    const url = /^https?:\/\//i.test(rawUrl)
      ? rawUrl
      : `${baseUrl}${rawUrl.startsWith('/') ? rawUrl : '/' + rawUrl}`;
    const urlCheck = validateHttpUrl(url);
    if (!urlCheck.valid) {
      return { ok: false, error: urlCheck.error };
    }
    if (!urlCheck.isLoopback && process.env.SPRING_ULTIMATE_ALLOW_REMOTE_HOSTS !== '1') {
      return {
        ok: false,
        error: `Refused burst test against non-loopback host "${urlCheck.host}". Set SPRING_ULTIMATE_ALLOW_REMOTE_HOSTS=1 to allow remote burst targets.`,
      };
    }
    const total = Math.max(1, Math.min(300, Math.floor(Number(args.totalRequests) || 20)));
    const concurrency = Math.max(1, Math.min(40, Math.floor(Number(args.concurrency) || 5)));
    const body = typeof args.body === 'string' ? args.body : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (args.headers && typeof args.headers === 'object') {
      for (const [k, v] of Object.entries(args.headers as Record<string, unknown>)) {
        headers[k] = String(v);
      }
    }
    if (body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const captureThreads = Boolean(args.captureThreads);
    const appPkgs = [
      ...new Set(javaFiles.map((f) => f.packageName.split('.').slice(0, 2).join('.')).filter(Boolean)),
    ];
    const [beforeResilience, beforeThreads] = await Promise.all([
      fetchResilienceBrief(actuatorUrl),
      captureThreads ? fetchLiveThreadRadar(actuatorUrl, undefined, appPkgs) : Promise.resolve(undefined),
    ]);
    const wallStart = performance.now();
    const durations: number[] = [];
    const statusCounts: Record<string, number> = {};
    let okCount = 0;

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= total) break;
        const result = await runSingleBurstRequest(url, method, headers, body);
        durations.push(result.durationMs);
        if (result.ok) okCount++;
        statusCounts[result.statusKey] = (statusCounts[result.statusKey] ?? 0) + 1;
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
    const wallMs = Math.max(1, Math.round(performance.now() - wallStart));
    const [afterResilience, afterThreads] = await Promise.all([
      fetchResilienceBrief(actuatorUrl),
      captureThreads ? fetchLiveThreadRadar(actuatorUrl, undefined, appPkgs) : Promise.resolve(undefined),
    ]);

    durations.sort((a, b) => a - b);
    const sum = durations.reduce((a, b) => a + b, 0);

    return {
      method,
      url,
      totalRequests: total,
      concurrency,
      okCount,
      failCount: total - okCount,
      wallMs,
      rps: Number(((total / wallMs) * 1000).toFixed(1)),
      latencyMs: {
        min: durations[0] ?? 0,
        avg: durations.length ? Math.round(sum / durations.length) : 0,
        p50: percentile(durations, 50),
        p95: percentile(durations, 95),
        p99: percentile(durations, 99),
        max: durations[durations.length - 1] ?? 0,
      },
      statusCounts,
      resilienceBefore: beforeResilience,
      resilienceAfter: afterResilience,
      ...(captureThreads
        ? {
            threadsBefore: beforeThreads?.online
              ? {
                  total: beforeThreads.totalThreads,
                  states: beforeThreads.stateTotals,
                  metrics: beforeThreads.metrics,
                  contention: beforeThreads.contention.slice(0, 5),
                }
              : undefined,
            threadsAfter: afterThreads?.online
              ? {
                  total: afterThreads.totalThreads,
                  states: afterThreads.stateTotals,
                  metrics: afterThreads.metrics,
                  contention: afterThreads.contention.slice(0, 5),
                }
              : undefined,
          }
        : {}),
    };
  }

  if (name === 'spring_query_logs') {
    const { javaFiles, actuatorUrl, properties, resolveProp } = scanWorkspace(WORKSPACE);
    const identity = buildMcpWorkspaceIdentity(javaFiles, resolveProp);
    const requestedSource = String(args.source ?? 'auto').toLowerCase();
    const levelFilter = typeof args.level === 'string' ? args.level.toUpperCase() : '';
    const searchFilter = typeof args.search === 'string' ? args.search.toLowerCase() : '';
    const limit = Math.max(1, Math.min(200, Math.floor(Number(args.limit) || 50)));

    let resolvedSource = requestedSource;
    let rawLines: string[];

    const readSessionLog = (): string[] | undefined => {
      const sess = getWorkspaceSessionPaths(WORKSPACE);
      if (!fs.existsSync(sess.logFile)) return undefined;
      try {
        const text = fs.readFileSync(sess.logFile, 'utf8');
        if (text.trim().length === 0) return undefined;
        return text.split(/\r?\n/);
      } catch {
        return undefined;
      }
    };

    const readActuatorLog = () => readActuatorLogLines(actuatorUrl, identity);
    const readLokiLog = () => readLokiLogLines(properties, resolveProp, requestedSource);

    if (requestedSource === 'file' && typeof args.filePath === 'string') {
      const checked = resolvePathWithinWorkspace(WORKSPACE, args.filePath);
      if (!checked.ok) {
        return { ok: false, error: checked.error };
      }
      if (!fs.existsSync(checked.resolvedPath)) {
        return { ok: false, error: `Log file not found: ${args.filePath}` };
      }
      rawLines = fs.readFileSync(checked.resolvedPath, 'utf8').split(/\r?\n/);
    } else if (requestedSource === 'session') {
      const sLines = readSessionLog();
      if (!sLines) return { ok: false, error: 'No captured logs in active workspace session yet.' };
      rawLines = sLines;
    } else if (requestedSource === 'actuator') {
      const aRes = await readActuatorLog();
      if (!aRes.ok || !aRes.lines) return { ok: false, error: aRes.error };
      rawLines = aRes.lines;
    } else if (requestedSource === 'loki') {
      const lRes = await readLokiLog();
      if (!lRes.ok || !lRes.lines) return { ok: false, error: lRes.error };
      rawLines = lRes.lines;
    } else {
      // Auto mode (Loki-free!): 1) Active workspace session -> 2) Actuator /logfile -> 3) Workspace log file -> 4) Optional Loki
      const sLines = readSessionLog();
      if (sLines && sLines.length > 0) {
        resolvedSource = 'session';
        rawLines = sLines;
      } else {
        const aRes = await readActuatorLog();
        if (aRes.ok && aRes.lines && aRes.lines.length > 0) {
          resolvedSource = 'actuator';
          rawLines = aRes.lines;
        } else {
          const diskFile = findWorkspaceLogFile(resolveProp);
          if (diskFile) {
            resolvedSource = `file:${path.basename(diskFile)}`;
            rawLines = fs.readFileSync(diskFile, 'utf8').split(/\r?\n/);
          } else {
            const lRes = await readLokiLog();
            if (lRes.ok && lRes.lines && lRes.lines.length > 0) {
              resolvedSource = 'loki';
              rawLines = lRes.lines;
            } else {
              return {
                ok: false,
                error: 'No workspace logs found yet (checked active VS Code session, Actuator /logfile, and workspace log files). Start or attach your Spring Boot app in this window first.',
              };
            }
          }
        }
      }
    }

    const parser = new SpringLogStreamParser();
    const { added } = parser.parseLines(rawLines);
    const filtered = added.filter((e) => {
      if (levelFilter && e.level !== levelFilter) return false;
      if (searchFilter && !`${e.logger} ${e.message} ${e.rootCause ?? ''}`.toLowerCase().includes(searchFilter)) return false;
      return true;
    });
    return {
      source: resolvedSource,
      totalParsed: added.length,
      matchedCount: filtered.length,
      entries: filtered.slice(-limit).map((e) => ({
        timestamp: e.timestamp,
        level: e.level,
        logger: e.loggerSimple || e.logger,
        mdc: e.mdc,
        message: e.message,
        rootCause: e.rootCause,
        stackLineCount: e.stackLines.length,
      })),
    };
  }

  if (name === 'spring_ui_flows') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const endpoints = javaFiles.flatMap((f) => f.endpoints);
    const uiPaths = walkFiles(WORKSPACE, (p) => /\.(html|js|jsx|ts|tsx|vue|svelte)$/i.test(p));

    const flows: string[] = [];
    for (const p of uiPaths) {
      let content: string;
      try {
        content = fs.readFileSync(p, 'utf8');
      } catch {
        continue;
      }
      const calls = parseUiFlows(fakeUri(p), content);
      for (const c of calls) {
        const ep =
          endpoints.find(
            (e) =>
              normalizeServerRoute(e.path) === c.normalizedPath &&
              (c.httpMethod === 'ANY' || e.httpMethod === c.httpMethod)
          ) ?? endpoints.find((e) => normalizeServerRoute(e.path) === c.normalizedPath);
        if (!ep) continue;
        const relUi = path.relative(WORKSPACE, p);
        const lbl = c.uiLabel && c.uiLabel !== c.rawPath ? ` ["${c.uiLabel}"]` : '';
        const line = `${relUi}:${c.line + 1}${lbl} -> ${ep.httpMethod} ${ep.path} -> ${ep.controllerClass}.${ep.methodName}()`;
        if (!filter || line.toLowerCase().includes(filter)) {
          flows.push(line);
        }
      }
    }
    return {
      flowCount: flows.length,
      estimatedTokens: Math.max(1, Math.round(flows.join('\n').length / 4)),
      flows,
    };
  }

  if (name === 'spring_concurrency_map') {
    const { javaFiles, resolveProp } = scanWorkspace(WORKSPACE);
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const vtEnabled = resolveProp('spring.threads.virtual.enabled') === 'true';

    const matchStr = (s: string) => !filter || s.toLowerCase().includes(filter);
    const executors = javaFiles
      .flatMap((f) => f.concurrency.executors)
      .filter((e) => matchStr(`${e.enclosingClass} ${e.name} ${e.detail}`))
      .map((e) => ({
        name: e.name,
        kind: e.kind,
        isVirtual: e.isVirtual,
        detail: e.detail,
        class: e.enclosingClass,
        file: path.relative(WORKSPACE, e.uri.fsPath),
        line: e.line + 1,
      }));
    const threadHops = javaFiles
      .flatMap((f) => f.concurrency.threadHops)
      .filter((h) => matchStr(`${h.enclosingClass} ${h.targetPool} ${h.label}`))
      .map((h) => ({
        kind: h.kind,
        targetPool: h.targetPool,
        usesCommonPool: h.usesCommonPool,
        label: h.label,
        class: h.enclosingClass,
        file: path.relative(WORKSPACE, h.uri.fsPath),
        line: h.line + 1,
      }));
    const locks = javaFiles
      .flatMap((f) => f.concurrency.locks)
      .filter((l) => matchStr(`${l.enclosingClass} ${l.target} ${l.kind}`))
      .map((l) => ({
        kind: l.kind,
        target: l.target,
        hasBlockingNearby: l.hasBlockingNearby,
        class: l.enclosingClass,
        file: path.relative(WORKSPACE, l.uri.fsPath),
        line: l.line + 1,
      }));
    const contextBoundaries = javaFiles
      .flatMap((f) => f.concurrency.contextBoundaries)
      .filter((b) => matchStr(`${b.enclosingClass} ${b.label} ${b.kind}`))
      .map((b) => ({
        kind: b.kind,
        label: b.label,
        detail: b.detail,
        class: b.enclosingClass,
        file: path.relative(WORKSPACE, b.uri.fsPath),
        line: b.line + 1,
      }));

    const configPools = {
      virtualThreadsEnabled: vtEnabled,
      tomcatMaxThreads: resolveProp('server.tomcat.threads.max') || '200',
      taskExecutionPool: {
        core: resolveProp('spring.task.execution.pool.core-size') || '8',
        max: resolveProp('spring.task.execution.pool.max-size') || '∞',
        queue: resolveProp('spring.task.execution.pool.queue-capacity') || '∞',
      },
      taskSchedulingPoolSize: resolveProp('spring.task.scheduling.pool.size') || '1',
      hikariMaxPoolSize: resolveProp('spring.datasource.hikari.maximum-pool-size') || null,
    };

    const blockingLocks = locks.filter((l) => l.hasBlockingNearby);
    const txHops = contextBoundaries.filter((b) => b.kind === 'transactionalThreadHop');
    const summaryLines = [
      `VirtualThreads=${vtEnabled} | TomcatMax=${configPools.tomcatMaxThreads} | SchedPool=${configPools.taskSchedulingPoolSize}`,
      executors.length ? `Executors: ${executors.map((e) => `${e.class}.${e.name}(${e.detail})`).join(' | ')}` : '',
      threadHops.length ? `ThreadHops: ${threadHops.map((h) => `${h.class}:L${h.line} ${h.label}`).join(' | ')}` : '',
      blockingLocks.length
        ? `BlockingLocks: ${blockingLocks.map((l) => `${l.class}:L${l.line} ${l.target}`).join(' | ')}`
        : `Locks: ${locks.length} total (0 blocking-nearby)`,
      txHops.length ? `TransactionalThreadHops: ${txHops.map((b) => `${b.class}:L${b.line} ${b.label}`).join(' | ')}` : '',
    ].filter(Boolean);

    return {
      aiSummary: summaryLines.join('\n'),
      configPools,
      executors,
      threadHops,
      locks,
      contextBoundaries,
    };
  }

  if (name === 'spring_thread_radar') {
    const { javaFiles, actuatorUrl, resolveProp } = scanWorkspace(WORKSPACE);
    const identity = buildMcpWorkspaceIdentity(javaFiles, resolveProp);
    const target =
      typeof args.actuatorBaseUrl === 'string' && args.actuatorBaseUrl.trim()
        ? args.actuatorBaseUrl.trim()
        : actuatorUrl;
    const appPackages = [
      ...new Set(javaFiles.map((f) => f.packageName.split('.').slice(0, 2).join('.')).filter(Boolean)),
    ];
    const appHints = [
      resolveProp('spring.application.name') || '',
      ...javaFiles.flatMap((f) => f.springBootApps.map((a) => a.className)),
    ].filter(Boolean);

    const portCheck = await verifyLocalPortOwnership(target, identity);
    const radar = portCheck.ownedByWorkspace
      ? await fetchLiveThreadRadar(target, undefined, appPackages)
      : {
          online: false,
          fetchedAt: new Date().toLocaleTimeString(),
          error: portCheck.reason,
          totalThreads: 0,
          stateTotals: {},
          pools: [],
          contention: [],
          deadlocks: [],
          metrics: {},
        };
    const jcmd = args.includeVirtualThreads
      ? await captureJcmdVirtualThreadDump(appHints, appPackages, undefined, identity)
      : undefined;
    const jfrSec = typeof args.captureJfrSeconds === 'number' && args.captureJfrSeconds > 0
      ? Math.max(2, Math.min(15, Math.round(args.captureJfrSeconds)))
      : 0;
    const jfr = jfrSec > 0 ? await captureJfrPinningTrace(appHints, jfrSec, appPackages, undefined, identity) : undefined;

    return {
      aiSummary: formatLiveThreadAiContext(radar, jcmd, jfr),
      radar,
      ...(jcmd ? { virtualThreadDump: jcmd } : {}),
      ...(jfr ? { jfrPinning: jfr } : {}),
    };
  }

  if (name === 'spring_magic_report') {
    const { javaFiles, resolveProp } = scanWorkspace(WORKSPACE);
    const profile = typeof args.profile === 'string' && args.profile.trim() ? args.profile.trim() : 'default';
    const conditions = javaFiles.flatMap((f) => f.magic.conditions).map((c) => {
      let status: 'ACTIVE' | 'SKIPPED' | 'RUNTIME' = 'RUNTIME';
      if (c.kind === 'Profile' && c.profiles?.length) {
        status = c.profiles.some((p) => (p.startsWith('!') ? p.slice(1) !== profile : p === profile))
          ? 'ACTIVE'
          : 'SKIPPED';
      } else if (c.kind === 'ConditionalOnProperty' && c.propertyName) {
        const val = resolveProp(c.propertyName, profile);
        status =
          val === undefined
            ? c.matchIfMissing
              ? 'ACTIVE'
              : 'SKIPPED'
            : c.havingValue
              ? val === c.havingValue
                ? 'ACTIVE'
                : 'SKIPPED'
              : val.toLowerCase() !== 'false'
                ? 'ACTIVE'
                : 'SKIPPED';
      }
      return {
        status,
        kind: c.kind,
        target: c.targetMember ? `${c.targetClass}.${c.targetMember}` : c.targetClass,
        expression: c.expression,
        file: path.relative(WORKSPACE, c.uri.fsPath),
        line: c.line + 1,
      };
    });
    const securityRules = javaFiles.flatMap((f) => f.magic.securityRules).map((r) => ({
      kind: r.kind,
      pattern: r.pattern,
      access: r.access,
      class: r.enclosingClass,
      file: path.relative(WORKSPACE, r.uri.fsPath),
      line: r.line + 1,
    }));
    const entities = javaFiles.flatMap((f) => f.magic.entities).map((e) => ({
      entityName: e.entityName,
      tableName: e.tableName,
      relations: e.relations,
      file: path.relative(WORKSPACE, e.uri.fsPath),
      line: e.line + 1,
    }));
    const jpaQueries = javaFiles.flatMap((f) => f.magic.jpaQueries).map((q) => ({
      kind: q.kind,
      detail: q.detail,
      class: q.enclosingClass,
      file: path.relative(WORKSPACE, q.uri.fsPath),
      line: q.line + 1,
    }));
    const summary = [
      `Spring Magic (profile=${profile}): conditions=${conditions.length}, securityRules=${securityRules.length}, entities=${entities.length}, jpaQueries=${jpaQueries.length}`,
      conditions.length ? `Conditions: ${conditions.map((c) => `[${c.status}] ${c.target} @${c.kind}(${c.expression})`).join(' | ')}` : '',
      securityRules.length ? `Security: ${securityRules.map((s) => `${s.pattern} => ${s.access}`).join(' | ')}` : '',
      entities.length ? `Entities: ${entities.map((e) => `${e.entityName}(${e.relations.map((r) => `${r.fieldName}:${r.fetchType}`).join(',')})`).join(' | ')}` : '',
    ].filter(Boolean);
    return { aiSummary: summary.join('\n'), profile, conditions, securityRules, entities, jpaQueries };
  }

  if (name === 'spring_memory_pulse') {
    const { javaFiles, actuatorUrl, resolveProp } = scanWorkspace(WORKSPACE);
    const identity = buildMcpWorkspaceIdentity(javaFiles, resolveProp);
    const target =
      typeof args.actuatorBaseUrl === 'string' && args.actuatorBaseUrl.trim()
        ? args.actuatorBaseUrl.trim()
        : actuatorUrl;
    const portCheck = await verifyLocalPortOwnership(target, identity);
    const pulse = portCheck.ownedByWorkspace
      ? await fetchLiveMemoryPulse(target)
      : {
          online: false,
          fetchedAt: new Date().toLocaleTimeString(),
          heapUsedMb: 0,
          heapMaxMb: 0,
          heapCommittedMb: 0,
          heapPct: 0,
          nonHeapUsedMb: 0,
          error: portCheck.reason,
        };
    const appHints = [
      resolveProp('spring.application.name') || '',
      ...javaFiles.flatMap((f) => f.springBootApps.map((a) => a.className)),
    ].filter(Boolean);
    const histogram = args.includeClassHistogram
      ? await captureClassHistogram(appHints, undefined, identity)
      : undefined;
    return {
      aiSummary: formatMemoryAiContext(pulse, histogram),
      pulse,
      ...(histogram ? { classHistogram: histogram } : {}),
    };
  }

  if (name === 'spring_dependencies_map') {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const buildPaths = walkFiles(WORKSPACE, (p) => /(?:^|[/\\])(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(p));
    const deps: Array<Record<string, unknown>> = [];
    for (const bp of buildPaths) {
      try {
        const content = fs.readFileSync(bp, 'utf8');
        const parsed = bp.endsWith('pom.xml') ? parseMavenPom(fakeUri(bp), content) : parseGradleBuild(fakeUri(bp), content);
        for (const d of parsed.dependencies) {
          const prof = matchCatalogForDependency(d.groupId, d.artifactId);
          const hay = `${d.groupId}:${d.artifactId} ${prof?.name ?? ''} ${prof?.category ?? ''}`.toLowerCase();
          if (filter && !hay.includes(filter)) continue;
          deps.push({
            coord: `${d.groupId}:${d.artifactId}${d.version ? ':' + d.version : ''}`,
            scope: d.scope,
            name: prof?.name ?? d.artifactId,
            category: prof?.categoryLabel ?? 'Other',
            protocol: prof?.protocol ?? '',
            gotchas: prof?.gotchas ?? [],
            file: path.relative(WORKSPACE, bp),
            line: d.line + 1,
          });
        }
      } catch {
        // ignore
      }
    }
    const aiSummary = [
      `Workspace Dependencies (${deps.length}):`,
      ...deps.slice(0, 40).map((d) => `- ${d.coord} [${d.name}${d.protocol ? ' | ' + d.protocol : ''}]`),
    ].join('\n');
    return { aiSummary, count: deps.length, dependencies: deps };
  }

  if (name === 'spring_analyze_stacktrace') {
    const raw = String(args.stackTrace ?? '');
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const appPkgs = [...new Set(javaFiles.map((f) => f.packageName.split('.').slice(0, 2).join('.')).filter(Boolean))];
    const handlers = javaFiles.flatMap((f) => f.webPipeline.exceptionHandlers);
    const analysis = analyzeStackTrace(raw, appPkgs, handlers);
    return {
      aiSummary: analysis.aiSummary,
      ok: analysis.ok,
      rootCause: analysis.rootCause,
      blameFrame: analysis.blameFrame,
      detective: analysis.detective,
      matchedErrorHandlers: analysis.matchedErrorHandlers,
      involvedLibs: analysis.involvedLibs,
    };
  }

  if (name === 'spring_outbound_and_messaging') {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const { javaFiles, properties } = scanWorkspace(WORKSPACE);
    const matchStr = (s: string) => !filter || s.toLowerCase().includes(filter);
    const clients = javaFiles
      .flatMap((f) => f.outbound.clients)
      .filter((c) => matchStr(`${c.kind} ${c.name} ${c.targetServiceOrUrl} ${c.enclosingClass}`))
      .map((c) => ({
        kind: c.kind,
        name: c.name,
        target: c.targetServiceOrUrl,
        enclosingClass: c.enclosingClass,
        methods: c.methods,
        file: path.relative(WORKSPACE, c.uri.fsPath),
        line: c.line + 1,
      }));
    const gatewayRoutes = [
      ...javaFiles.flatMap((f) => f.outbound.gatewayRoutes),
      ...parseGatewayRoutesFromProperties(properties),
    ].map((r) => ({
      id: r.id,
      predicates: r.predicates,
      filters: r.filters,
      targetUri: r.targetUri,
      source: r.source,
      file: path.relative(WORKSPACE, r.uri.fsPath),
      line: r.line + 1,
    }));
    const producers = javaFiles
      .flatMap((f) => f.messaging.producers)
      .filter((p) => matchStr(`${p.broker} ${p.channel} ${p.enclosingClass}`))
      .map((p) => ({
        broker: p.broker,
        channel: p.channel,
        api: p.api,
        class: p.enclosingClass,
        file: path.relative(WORKSPACE, p.uri.fsPath),
        line: p.line + 1,
      }));
    const consumers = javaFiles
      .flatMap((f) => f.messaging.consumers)
      .filter((c) => matchStr(`${c.broker} ${c.channel} ${c.enclosingClass}`))
      .map((c) => ({
        broker: c.broker,
        channel: c.channel,
        annotation: c.annotation,
        handler: `${c.enclosingClass}.${c.methodName}()`,
        txPhase: c.txPhase,
        file: path.relative(WORKSPACE, c.uri.fsPath),
        line: c.line + 1,
      }));
    const aiSummary = [
      `Outbound Clients=${clients.length} | GatewayRoutes=${gatewayRoutes.length} | Producers=${producers.length} | Consumers=${consumers.length}`,
      ...clients.slice(0, 15).map((c) => `- [${c.kind}] ${c.enclosingClass} -> ${c.target}`),
      ...producers.slice(0, 15).map((p) => `- PUB [${p.broker}:${p.channel}] ${p.class}`),
      ...consumers.slice(0, 15).map((c) => `- SUB [${c.broker}:${c.channel}] ${c.handler}`),
    ].join('\n');
    return { aiSummary, clients, gatewayRoutes, producers, consumers };
  }

  if (name === 'spring_data_caches_migrations') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const entities = javaFiles.flatMap((f) => f.magic.entities).map((e) => ({
      entityName: e.entityName,
      storeKind: e.storeKind,
      tableName: e.tableName,
      relations: e.relations,
      file: path.relative(WORKSPACE, e.uri.fsPath),
      line: e.line + 1,
    }));
    const derivedQueries = javaFiles.flatMap((f) => f.magic.derivedQueries).map((d) => ({
      repository: d.repositoryName,
      method: d.methodName,
      breakdown: d.breakdown,
      file: path.relative(WORKSPACE, d.uri.fsPath),
      line: d.line + 1,
    }));
    const cacheOps = javaFiles.flatMap((f) => f.magic.cacheOps).map((c) => ({
      kind: c.kind,
      cacheNames: c.cacheNames,
      spelKey: c.spelKey,
      target: `${c.enclosingClass}${c.memberName ? '.' + c.memberName + '()' : ''}`,
      file: path.relative(WORKSPACE, c.uri.fsPath),
      line: c.line + 1,
    }));
    const deepTxWarnings = javaFiles.flatMap((f) => f.magic.deepTxWarnings).map((w) => ({
      kind: w.kind,
      detail: w.detail,
      file: path.relative(WORKSPACE, w.uri.fsPath),
      line: w.line + 1,
    }));

    const migPaths = walkFiles(WORKSPACE, (p) => {
      const n = p.replace(/\\/g, '/').toLowerCase();
      return (n.includes('/db/migration/') && n.endsWith('.sql')) || (n.includes('/db/changelog/') && /\.(xml|ya?ml|sql)$/.test(n));
    });
    const migrations = migPaths.flatMap((mp) => {
      try {
        const txt = fs.readFileSync(mp, 'utf8');
        if (mp.replace(/\\/g, '/').toLowerCase().includes('/db/migration/')) {
          const fw = parseFlywayMigration(fakeUri(mp), txt);
          return fw ? [fw] : [];
        }
        return parseLiquibaseChangelog(fakeUri(mp), txt);
      } catch {
        return [];
      }
    }).map((m) => ({
      tool: m.tool,
      version: m.version,
      description: m.description,
      ddlOps: m.ddlOps,
      file: path.relative(WORKSPACE, m.uri.fsPath),
    }));

    const aiSummary = `Entities=${entities.length} | DerivedQueries=${derivedQueries.length} | CacheOps=${cacheOps.length} | DeepTxWarnings=${deepTxWarnings.length} | Migrations=${migrations.length}`;
    return { aiSummary, entities, derivedQueries, cacheOps, deepTxWarnings, migrations };
  }

  if (name === 'spring_web_pipeline') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const isWebFlux = javaFiles.some((f) => f.webPipeline.isReactiveFile || f.endpoints.some((e) => e.isReactive));
    const middlewares = javaFiles
      .flatMap((f) => f.webPipeline.middlewares)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((m) => ({
        kind: m.kind,
        className: m.className,
        order: m.orderExpr ?? m.order,
        urlPatterns: m.urlPatterns,
        file: path.relative(WORKSPACE, m.uri.fsPath),
        line: m.line + 1,
      }));
    const exceptionHandlers = javaFiles.flatMap((f) => f.webPipeline.exceptionHandlers).map((h) => ({
      adviceClass: h.adviceClass,
      methodName: h.methodName,
      handledExceptions: h.handledExceptions,
      httpStatus: h.httpStatus,
      returnsProblemDetail: h.returnsProblemDetail,
      file: path.relative(WORKSPACE, h.uri.fsPath),
      line: h.line + 1,
    }));
    const webSockets = javaFiles.flatMap((f) => f.webPipeline.webSockets).map((w) => ({
      kind: w.kind,
      destination: w.destination,
      sendTo: w.sendTo,
      handler: `${w.enclosingClass}.${w.methodName}()`,
      file: path.relative(WORKSPACE, w.uri.fsPath),
      line: w.line + 1,
    }));
    const reactiveBlockingCalls = javaFiles.flatMap((f) => f.webPipeline.reactiveBlockingCalls).map((r) => ({
      expression: r.expression,
      method: `${r.enclosingClass}.${r.enclosingMethod}()`,
      file: path.relative(WORKSPACE, r.uri.fsPath),
      line: r.line + 1,
    }));
    const graphqlOps = javaFiles.flatMap((f) => f.graphql.operations).map((o) => ({
      kind: o.kind,
      parentType: o.parentType,
      operationName: o.operationName,
      hasNPlusOneRisk: Boolean(o.hasNPlusOneRisk),
      file: path.relative(WORKSPACE, o.uri.fsPath),
      line: o.line + 1,
    }));
    const gqlSchemaPaths = walkFiles(WORKSPACE, (p) => p.endsWith('.graphqls'));
    const graphqlSchemas = gqlSchemaPaths.flatMap((gp) => {
      try {
        return parseGraphQlSchemaFile(fakeUri(gp), fs.readFileSync(gp, 'utf8')).map((t) => ({
          typeName: t.typeName,
          fieldCount: t.fields.length,
          file: path.relative(WORKSPACE, gp),
        }));
      } catch {
        return [];
      }
    });
    const grpcServices = javaFiles.flatMap((f) => f.grpc.services).map((s) => ({
      className: s.className,
      baseService: s.baseService,
      methods: s.methods,
      file: path.relative(WORKSPACE, s.uri.fsPath),
      line: s.line + 1,
    }));
    const protoPaths = walkFiles(WORKSPACE, (p) => p.endsWith('.proto'));
    const grpcRpcs = protoPaths.flatMap((pp) => {
      try {
        return parseProtoFile(fakeUri(pp), fs.readFileSync(pp, 'utf8')).map((r) => ({
          serviceName: r.serviceName,
          rpcName: r.rpcName,
          requestType: r.requestType,
          responseType: r.responseType,
          streaming: r.streaming,
          file: path.relative(WORKSPACE, pp),
          line: r.line + 1,
        }));
      } catch {
        return [];
      }
    });
    const aiSummary = `WebFlux=${isWebFlux} | Middlewares=${middlewares.length} | ExceptionHandlers=${exceptionHandlers.length} | WebSockets=${webSockets.length} | GraphQLOps=${graphqlOps.length} | gRPC=${grpcServices.length}svc/${grpcRpcs.length}rpc | ReactiveBlockingWarnings=${reactiveBlockingCalls.length}`;
    return {
      aiSummary,
      isWebFlux,
      middlewares,
      exceptionHandlers,
      webSockets,
      reactiveBlockingCalls,
      graphqlOps,
      graphqlSchemas,
      grpcServices,
      grpcRpcs,
    };
  }

  if (name === 'spring_test_context_audit') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const suites = javaFiles.map((f) => f.testSuite).filter((s): s is NonNullable<typeof s> => Boolean(s));
    const audit = computeTestContextAudit(suites);
    const aiSummary = [
      `TestSuites=${audit.suites.length} | EstimatedSpringContextBoots=${audit.estimatedContextBoots} | DirtiesContext=${audit.dirtiesContextCount} | Testcontainers=${audit.testcontainersCount}`,
      ...audit.recommendations.map((r) => `- WARN: ${r}`),
    ].join('\n');
    return {
      aiSummary,
      estimatedContextBoots: audit.estimatedContextBoots,
      dirtiesContextCount: audit.dirtiesContextCount,
      testcontainersCount: audit.testcontainersCount,
      recommendations: audit.recommendations,
      contextGroups: audit.contextGroups,
      suites: audit.suites.map((s) => ({
        className: s.className,
        sliceKind: s.sliceKind,
        profiles: s.profiles,
        mockBeans: s.mockBeans,
        hasDirtiesContext: s.hasDirtiesContext,
        containers: s.containers,
        hasServiceConnection: s.hasServiceConnection,
        testMethodCount: s.testMethods.length,
        file: path.relative(WORKSPACE, s.uri.fsPath),
        line: s.line + 1,
      })),
    };
  }

  if (name === 'spring_modulith_map') {
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const modFilter = typeof args.module === 'string' ? args.module.toLowerCase() : '';

    // Check if spring-modulith is present in build files
    const buildPaths = walkFiles(WORKSPACE, (p) => /(?:^|[/\\])(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(p));
    let hasModulithDependency = false;
    for (const bp of buildPaths) {
      try {
        const content = fs.readFileSync(bp, 'utf8');
        if (/spring-modulith/i.test(content)) {
          hasModulithDependency = true;
          break;
        }
      } catch {
        // ignore
      }
    }

    // 1. Explicit @ApplicationModule declarations
    interface ModulithMeta {
      moduleName: string;
      basePackage: string;
      allowedDependencies: string[];
      declarationKind: 'explicit' | 'implicit';
      file?: string;
      line?: number;
    }
    const moduleByPkg = new Map<string, ModulithMeta>();
    for (const jf of javaFiles) {
      for (const m of jf.magic.applicationModules) {
        if (!m.basePackage) continue;
        moduleByPkg.set(m.basePackage, {
          moduleName: m.moduleName,
          basePackage: m.basePackage,
          allowedDependencies: m.allowedDependencies,
          declarationKind: 'explicit',
          file: path.relative(WORKSPACE, m.uri.fsPath),
          line: m.line + 1,
        });
      }
    }

    // 2. Implicit Spring Modulith modules (direct sub-packages of @SpringBootApplication root) when Modulith is used
    const bootAppFile = javaFiles.find((f) => f.springBootApps.length > 0);
    const bootAppFqn = bootAppFile?.springBootApps[0]?.fqn ?? '';
    const rootPkg =
      bootAppFile?.packageName ||
      (bootAppFqn.includes('.') ? bootAppFqn.slice(0, bootAppFqn.lastIndexOf('.')) : '');
    if ((hasModulithDependency || moduleByPkg.size > 0) && rootPkg) {
      const rootPrefix = `${rootPkg}.`;
      for (const jf of javaFiles) {
        if (!jf.packageName.startsWith(rootPrefix)) continue;
        // Skip test files
        if (/[/\\]src[/\\]test[/\\]/i.test(jf.uri.fsPath)) continue;
        const remainder = jf.packageName.slice(rootPrefix.length);
        const topSegment = remainder.split('.')[0];
        if (!topSegment) continue;
        const modPkg = `${rootPkg}.${topSegment}`;
        if (!moduleByPkg.has(modPkg)) {
          moduleByPkg.set(modPkg, {
            moduleName: topSegment,
            basePackage: modPkg,
            allowedDependencies: [],
            declarationKind: 'implicit',
          });
        }
      }
    }

    const allModules = [...moduleByPkg.values()].sort((a, b) => a.moduleName.localeCompare(b.moduleName));
    const findOwningModule = (pkg: string): ModulithMeta | undefined => {
      let best: ModulithMeta | undefined;
      for (const mod of allModules) {
        if (pkg === mod.basePackage || pkg.startsWith(`${mod.basePackage}.`)) {
          if (!best || mod.basePackage.length > best.basePackage.length) {
            best = mod;
          }
        }
      }
      return best;
    };

    const violations: Array<{
      kind: 'internal_access' | 'disallowed_dependency';
      sourceModule: string;
      targetModule: string;
      importedType: string;
      file: string;
      detail: string;
    }> = [];

    const moduleDetails = allModules.map((mod) => {
      const exposedTypes: Array<{ name: string; fqn: string; file: string }> = [];
      const internalTypes: Array<{ name: string; fqn: string; file: string }> = [];
      const beans: Array<{ beanName: string; typeName: string; stereotype: string; file: string; line: number }> = [];
      const eventListeners: Array<{ handler: string; eventOrChannel: string; file: string; line: number }> = [];
      const outboundModules = new Set<string>();

      for (const jf of javaFiles) {
        if (/[/\\]src[/\\]test[/\\]/i.test(jf.uri.fsPath)) continue;
        const owner = findOwningModule(jf.packageName);
        if (owner?.basePackage !== mod.basePackage) continue;

        const relFile = path.relative(WORKSPACE, jf.uri.fsPath);
        const typeName = path.basename(jf.uri.fsPath).replace(/\.(java|kt)$/, '');
        const isInternal =
          jf.packageName === `${mod.basePackage}.internal` ||
          jf.packageName.startsWith(`${mod.basePackage}.internal.`);
        if (typeName !== 'package-info') {
          const entry = { name: typeName, fqn: `${jf.packageName}.${typeName}`, file: relFile };
          if (isInternal) internalTypes.push(entry);
          else exposedTypes.push(entry);
        }

        for (const b of jf.beans) {
          beans.push({
            beanName: b.beanName,
            typeName: b.typeName,
            stereotype: b.stereotype,
            file: relFile,
            line: b.line + 1,
          });
        }

        for (const c of jf.messaging.consumers) {
          if (c.broker === 'event' || /ApplicationModuleListener|EventListener/i.test(c.annotation)) {
            eventListeners.push({
              handler: `${c.enclosingClass}.${c.methodName}()`,
              eventOrChannel: c.channel,
              file: relFile,
              line: c.line + 1,
            });
          }
        }

        for (const imp of jf.imports) {
          const impPkg = imp.includes('.') ? imp.slice(0, imp.lastIndexOf('.')) : '';
          const targetMod = findOwningModule(impPkg);
          if (!targetMod || targetMod.basePackage === mod.basePackage) continue;
          outboundModules.add(targetMod.moduleName);

          if (
            imp.startsWith(`${targetMod.basePackage}.internal.`) ||
            impPkg === `${targetMod.basePackage}.internal`
          ) {
            violations.push({
              kind: 'internal_access',
              sourceModule: mod.moduleName,
              targetModule: targetMod.moduleName,
              importedType: imp,
              file: relFile,
              detail: `Module '${mod.moduleName}' imports internal type '${imp}' from module '${targetMod.moduleName}'.`,
            });
          } else if (
            mod.allowedDependencies.length > 0 &&
            !mod.allowedDependencies.some(
              (a) =>
                a === targetMod.moduleName ||
                a.startsWith(`${targetMod.moduleName} ::`) ||
                a === targetMod.basePackage
            )
          ) {
            violations.push({
              kind: 'disallowed_dependency',
              sourceModule: mod.moduleName,
              targetModule: targetMod.moduleName,
              importedType: imp,
              file: relFile,
              detail: `Module '${mod.moduleName}' imports '${imp}' from '${targetMod.moduleName}', which is not listed in allowedDependencies=[${mod.allowedDependencies.join(', ')}].`,
            });
          }
        }
      }

      return {
        moduleName: mod.moduleName,
        basePackage: mod.basePackage,
        declarationKind: mod.declarationKind,
        allowedDependencies: mod.allowedDependencies,
        outboundModuleDependencies: [...outboundModules].sort(),
        exposedTypeCount: exposedTypes.length,
        internalTypeCount: internalTypes.length,
        exposedTypes: exposedTypes.slice(0, 60),
        internalTypes: internalTypes.slice(0, 60),
        beans,
        eventListeners,
        file: mod.file,
        line: mod.line,
      };
    });

    const filteredModules = modFilter
      ? moduleDetails.filter(
          (m) =>
            m.moduleName.toLowerCase().includes(modFilter) ||
            m.basePackage.toLowerCase().includes(modFilter)
        )
      : moduleDetails;

    const aiSummary =
      allModules.length === 0
        ? `SpringModulithDetected=${hasModulithDependency} | Modules=0 (no @ApplicationModule annotations or spring-modulith dependency found)`
        : [
            `SpringModulithDetected=${hasModulithDependency || allModules.length > 0} | RootPackage=${rootPkg || '(unknown)'} | Modules=${allModules.length} | BoundaryViolations=${violations.length}`,
            ...filteredModules.map(
              (m) =>
                `- Module '${m.moduleName}' (${m.basePackage}, ${m.declarationKind}): ${m.exposedTypeCount} exposed, ${m.internalTypeCount} internal, deps=[${m.outboundModuleDependencies.join(', ')}]${m.allowedDependencies.length ? `, allowed=[${m.allowedDependencies.join(', ')}]` : ''}`
            ),
            ...violations.slice(0, 10).map((v) => `- VIOLATION [${v.kind}]: ${v.detail} (${v.file})`),
          ].join('\n');

    return {
      aiSummary,
      modulithDependencyDetected: hasModulithDependency,
      rootPackage: rootPkg || undefined,
      moduleCount: filteredModules.length,
      violationCount: violations.length,
      modules: filteredModules,
      violations,
    };
  }

  if (name === 'spring_analyze_locks') {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const javaPaths = walkFiles(WORKSPACE, (p) => p.endsWith('.java'));
    const sites: Array<{
      file: string;
      line: number;
      owner: string;
      kind: string;
      targetKind: string;
      targetExpression: string;
      warnings: Array<{ code: string; severity: string; message: string }>;
    }> = [];
    let warningCount = 0;

    for (const jp of javaPaths) {
      let src: string;
      try {
        src = fs.readFileSync(jp, 'utf8');
      } catch {
        continue;
      }
      if (!/\b(?:synchronized|ReentrantLock|ReadWriteLock|StampedLock|Semaphore)\b/.test(src)) continue;
      const rel = path.relative(WORKSPACE, jp);
      const analysis = analyzeJavaLocks(jp, src);
      for (const s of analysis.sites) {
        const hay = `${rel} ${s.enclosingType ?? ''} ${s.targetLabel ?? ''} ${s.scope}`.toLowerCase();
        if (filter && !hay.includes(filter)) continue;
        warningCount += s.warnings.length;
        sites.push({
          file: rel,
          line: s.range.start.line + 1,
          owner: s.enclosingMethod ? `${s.enclosingType}.${s.enclosingMethod}()` : s.enclosingType || rel,
          kind: s.kind,
          targetKind: s.scope,
          targetExpression: s.targetLabel,
          warnings: s.warnings.map((w) => ({ code: w.code, severity: w.severity, message: w.message })),
        });
      }
    }

    const aiSummary = [
      `JavaMonitorLocks=${sites.length} | Warnings=${warningCount}`,
      ...sites.slice(0, 25).map(
        (s) =>
          `- ${s.file}:${s.line} ${s.owner} [${s.kind}/${s.targetKind}] target=${s.targetExpression}${s.warnings.length ? ` ⚠ ${s.warnings.map((w) => w.code).join(',')}` : ''}`
      ),
    ].join('\n');
    return { aiSummary, count: sites.length, warningCount, sites };
  }

  if (name === 'spring_security_access_matrix') {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const { javaFiles } = scanWorkspace(WORKSPACE);
    const rules = [];
    for (const jf of javaFiles) {
      if (jf.magic.securityRules.length === 0) continue;
      try {
        const src = fs.readFileSync(jf.uri.fsPath, 'utf8');
        const cls = path.basename(jf.uri.fsPath).replace(/\.(java|kt)$/, '');
        rules.push(...parseSecurityMatcherRules(src, cls, path.relative(WORKSPACE, jf.uri.fsPath)));
      } catch {
        // ignore unreadable file
      }
    }
    const endpoints = javaFiles.flatMap((f) =>
      f.endpoints.map((ep) => ({
        httpMethod: ep.httpMethod,
        path: ep.path,
        controllerClass: ep.controllerClass,
        methodName: ep.methodName,
        uri: path.relative(WORKSPACE, ep.uri.fsPath),
        line: ep.line,
      }))
    );
    const matrix = buildSecurityAccessMatrix(rules, endpoints);
    const filteredRows = filter
      ? matrix.endpoints.filter((r) =>
          `${r.httpMethod} ${r.path} ${r.controllerClass} ${r.access} ${r.accessDetail}`.toLowerCase().includes(filter)
        )
      : matrix.endpoints;

    const aiSummary = [
      `SecurityRules=${matrix.rules.length} | Endpoints=${filteredRows.length} | UnreachableRules=${matrix.unreachableRules.length} | PublicMutatingWarnings=${matrix.publicMutatingCount}`,
      ...matrix.unreachableRules.map(
        (u) => `- UNREACHABLE RULE: ${u.rule.sourceClass}:L${u.rule.line + 1} (${u.rule.patterns.join(', ')}) shadowed by anyRequest() at L${u.shadowedBy.line + 1}`
      ),
      ...filteredRows.slice(0, 30).map(
        (r) =>
          `- [${r.access}] ${r.httpMethod} ${r.path} (${r.accessDetail})${r.riskWarning ? ` ⚠ ${r.riskWarning}` : ''}`
      ),
    ].join('\n');

    return {
      aiSummary,
      ruleCount: matrix.rules.length,
      endpointCount: filteredRows.length,
      publicMutatingCount: matrix.publicMutatingCount,
      unreachableRules: matrix.unreachableRules,
      endpoints: filteredRows,
    };
  }

  if (name === 'spring_profile_diff') {
    const filter = typeof args.filter === 'string' ? args.filter.toLowerCase() : '';
    const onlyIssues = Boolean(args.onlyIssues);
    const { properties } = scanWorkspace(WORKSPACE);
    const diff = buildProfileConfigDiff(
      properties.map((p) => ({
        key: p.key,
        rawValue: p.rawValue,
        profile: p.profile,
        fileName: p.fileName,
        uri: path.relative(WORKSPACE, p.uri.fsPath),
        line: p.line,
      }))
    );
    const rows = diff.rows.filter((r) => {
      if (filter && !r.key.toLowerCase().includes(filter)) return false;
      if (onlyIssues && r.status === 'same' && r.hardcodedSecretProfiles.length === 0) return false;
      return true;
    });
    const aiSummary = [
      `Profiles=[${diff.profiles.join(', ')}] | Keys=${rows.length} | MissingInProfile=${diff.missingCount} | Differs=${diff.differsCount} | HardcodedSecrets=${diff.hardcodedSecretCount}`,
      ...rows
        .filter((r) => r.hardcodedSecretProfiles.length > 0 || r.status !== 'same')
        .slice(0, 30)
        .map(
          (r) =>
            `- ${r.key} [${r.status}${r.hardcodedSecretProfiles.length ? ', SECRET!' : ''}]${r.missingProfiles.length ? ` missing=[${r.missingProfiles.join(',')}]` : ''}`
        ),
    ].join('\n');

    return {
      aiSummary,
      profiles: diff.profiles,
      missingCount: diff.missingCount,
      differsCount: diff.differsCount,
      hardcodedSecretCount: diff.hardcodedSecretCount,
      rows: rows.slice(0, 150),
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendResponse(id: string | number | null | undefined, result: unknown): void {
  if (id === undefined) return;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function sendError(id: string | number | null | undefined, code: number, message: string): void {
  if (id === undefined) return;
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

export function startStdioMcpServer(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      return;
    }

    try {
      if (req.method === 'initialize') {
        sendResponse(req.id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'spring-ultimate-mcp', version: '1.0.0' },
        });
      } else if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
        // No response required for notifications
      } else if (req.method === 'ping') {
        sendResponse(req.id, {});
      } else if (req.method === 'tools/list') {
        sendResponse(req.id, { tools: TOOLS });
      } else if (req.method === 'tools/call') {
        const toolName = String(req.params?.name ?? '');
        const toolArgs = (req.params?.arguments as Record<string, unknown> | undefined) ?? {};
        const output = await handleToolCall(toolName, toolArgs);
        sendResponse(req.id, {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        });
      } else {
        sendError(req.id, -32601, `Method not found: ${req.method}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendError(req.id, -32603, message);
    }
  });
}

if (!process.env.VITEST && require.main === module) {
  startStdioMcpServer();
}
