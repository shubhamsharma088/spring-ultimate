export interface LoggerEntry {
  name: string;
  configuredLevel: string | null;
  effectiveLevel: string;
}

export interface ActuatorConditionEntry {
  name: string;
  matched: boolean;
  conditions: Array<{ condition: string; message: string }>;
}

export interface ActuatorScheduledTask {
  kind: 'cron' | 'fixedDelay' | 'fixedRate' | 'custom';
  target: string;
  expression?: string;
  intervalMs?: number;
  nextExecution?: string;
}

export interface ActuatorCacheEntry {
  cacheManager: string;
  name: string;
  target: string;
}

export interface ActuatorMigrationEntry {
  tool: 'flyway' | 'liquibase';
  id: string;
  description: string;
  state: string;
  installedOn?: string;
  executionTimeMs?: number;
}

export interface ActuatorHttpExchangeEntry {
  timestamp: string;
  method: string;
  uri: string;
  status: number;
  timeTakenMs?: number;
}

export interface ActuatorSnapshot {
  online: boolean;
  baseUrl: string;
  fetchedAt: string;
  error?: string;
  availableEndpoints: string[];
  health?: Record<string, unknown>;
  info?: Record<string, unknown>;
  circuitBreakers?: Record<string, Record<string, unknown>>;
  retries?: Record<string, Record<string, unknown>>;
  rateLimiters?: Record<string, Record<string, unknown>>;
  bulkheads?: Record<string, Record<string, unknown>>;
  timeLimiters?: Record<string, Record<string, unknown>>;
  metricNames?: string[];
  beans?: Array<{ name: string; type: string; scope?: string; context: string }>;
  env?: { activeProfiles?: string[]; propertySources?: Array<{ name: string; properties?: Record<string, unknown> }> };
  mappings?: Record<string, unknown>;
  loggers?: LoggerEntry[];
  conditions?: ActuatorConditionEntry[];
  scheduledTasks?: ActuatorScheduledTask[];
  caches?: ActuatorCacheEntry[];
  migrations?: ActuatorMigrationEntry[];
  httpExchanges?: ActuatorHttpExchangeEntry[];
  hasThreadDump?: boolean;
}

interface FetchResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

async function fetchJson(url: string, timeoutMs = 2500, authHeader?: string): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.spring-boot.actuator.v3+json, application/json',
    };
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, data };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Normalizes Resilience4j Actuator payloads across both object-map responses
 * (e.g. `{ circuitBreakers: { backendA: { state: 'CLOSED' } } }`) and
 * name-array responses (e.g. `{ retries: ['backendA'] }` returned by Resilience4j
 * `/retries`, `/ratelimiters`, `/bulkheads`, `/timelimiters`).
 * Returns `undefined` when empty (`{}` or `[]`) so callers never render blank panels.
 */
export function normalizeResilienceMap(
  raw: unknown
): Record<string, Record<string, unknown>> | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const out: Record<string, Record<string, unknown>> = {};
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        out[item.trim()] = { name: item.trim(), registered: true };
      } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
        const rec = item as Record<string, unknown>;
        out[String(rec.name)] = rec;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (typeof raw === 'object') {
    const entries = Object.entries(raw as Record<string, unknown>).filter(
      ([k, v]) => Boolean(k) && v !== null && v !== undefined
    );
    if (entries.length === 0) return undefined;
    const out: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of entries) {
      out[k] = typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
    }
    return out;
  }
  return undefined;
}

export async function fetchActuatorSnapshot(
  actuatorBaseUrl: string,
  authHeader?: string,
  options?: { includeExtended?: boolean; includeResilience4j?: boolean }
): Promise<ActuatorSnapshot> {
  const baseUrl = actuatorBaseUrl.replace(/\/+$/, '');
  const fetchedAt = new Date().toLocaleTimeString();
  const includeExtended = options?.includeExtended !== false;
  const includeResilience4j = options?.includeResilience4j !== false;

  const root = await fetchJson(baseUrl, 2500, authHeader);
  if (!root.ok) {
    const healthProbe = await fetchJson(`${baseUrl}/health`, 2500, authHeader);
    if (!healthProbe.ok) {
      return {
        online: false,
        baseUrl,
        fetchedAt,
        error: root.error || healthProbe.error || 'Unreachable',
        availableEndpoints: [],
      };
    }
  }

  const links = (root.data?._links as Record<string, { href: string }> | undefined) ?? {};
  const availableEndpoints = Object.keys(links).filter((k) => k !== 'self');

  const has = (name: string) => availableEndpoints.length === 0 || availableEndpoints.includes(name);
  // Extended and Resilience4j endpoints are ONLY probed when explicitly advertised in Actuator _links AND enabled by feature/classpath detection
  const hasExt = (name: string) => includeExtended && availableEndpoints.includes(name);
  const hasRes = (name: string) => includeResilience4j && availableEndpoints.includes(name);
  const skip = (): Promise<FetchResult> => Promise.resolve({ ok: false });

  const [
    health,
    info,
    cb,
    retries,
    rl,
    bh,
    tl,
    metrics,
    beans,
    env,
    mappings,
    loggers,
    conditionsRes,
    schedRes,
    cachesRes,
    flywayRes,
    liquibaseRes,
    exchangesRes,
  ] = await Promise.all([
    has('health') ? fetchJson(`${baseUrl}/health`, 2500, authHeader) : skip(),
    has('info') ? fetchJson(`${baseUrl}/info`, 2500, authHeader) : skip(),
    hasRes('circuitbreakers') ? fetchJson(`${baseUrl}/circuitbreakers`, 2500, authHeader) : skip(),
    hasRes('retries') ? fetchJson(`${baseUrl}/retries`, 2500, authHeader) : skip(),
    hasRes('ratelimiters') ? fetchJson(`${baseUrl}/ratelimiters`, 2500, authHeader) : skip(),
    hasRes('bulkheads') ? fetchJson(`${baseUrl}/bulkheads`, 2500, authHeader) : skip(),
    hasRes('timelimiters') ? fetchJson(`${baseUrl}/timelimiters`, 2500, authHeader) : skip(),
    has('metrics') ? fetchJson(`${baseUrl}/metrics`, 2500, authHeader) : skip(),
    has('beans') ? fetchJson(`${baseUrl}/beans`, 2500, authHeader) : skip(),
    has('env') ? fetchJson(`${baseUrl}/env`, 2500, authHeader) : skip(),
    has('mappings') ? fetchJson(`${baseUrl}/mappings`, 2500, authHeader) : skip(),
    has('loggers') ? fetchJson(`${baseUrl}/loggers`, 2500, authHeader) : skip(),
    hasExt('conditions') ? fetchJson(`${baseUrl}/conditions`, 2500, authHeader) : skip(),
    hasExt('scheduledtasks') ? fetchJson(`${baseUrl}/scheduledtasks`, 2500, authHeader) : skip(),
    hasExt('caches') ? fetchJson(`${baseUrl}/caches`, 2500, authHeader) : skip(),
    hasExt('flyway') ? fetchJson(`${baseUrl}/flyway`, 2500, authHeader) : skip(),
    hasExt('liquibase') ? fetchJson(`${baseUrl}/liquibase`, 2500, authHeader) : skip(),
    hasExt('httpexchanges') ? fetchJson(`${baseUrl}/httpexchanges`, 2500, authHeader) : skip(),
  ]);

  const parsedBeans: Array<{ name: string; type: string; scope?: string; context: string }> = [];
  if (beans.ok && beans.data?.contexts && typeof beans.data.contexts === 'object') {
    for (const [ctxName, ctxVal] of Object.entries(
      beans.data.contexts as Record<string, { beans?: Record<string, { type?: string; scope?: string }> }>
    )) {
      for (const [beanName, beanInfo] of Object.entries(ctxVal.beans ?? {})) {
        parsedBeans.push({
          name: beanName,
          type: beanInfo.type ?? '',
          scope: beanInfo.scope,
          context: ctxName,
        });
      }
    }
  }

  const parsedLoggers: LoggerEntry[] = [];
  if (loggers.ok && loggers.data?.loggers && typeof loggers.data.loggers === 'object') {
    for (const [name, val] of Object.entries(
      loggers.data.loggers as Record<string, { configuredLevel?: string | null; effectiveLevel?: string }>
    )) {
      parsedLoggers.push({
        name,
        configuredLevel: val.configuredLevel ?? null,
        effectiveLevel: val.effectiveLevel ?? 'INFO',
      });
    }
  }

  // Parse /actuator/conditions
  const parsedConditions: ActuatorConditionEntry[] = [];
  if (conditionsRes.ok && conditionsRes.data?.contexts && typeof conditionsRes.data.contexts === 'object') {
    for (const ctxVal of Object.values(
      conditionsRes.data.contexts as Record<
        string,
        {
          positiveMatches?: Record<string, Array<{ condition?: string; message?: string }>>;
          negativeMatches?: Record<
            string,
            { notMatched?: Array<{ condition?: string; message?: string }>; matched?: Array<{ condition?: string; message?: string }> }
          >;
        }
      >
    )) {
      for (const [k, list] of Object.entries(ctxVal.positiveMatches ?? {})) {
        parsedConditions.push({
          name: k,
          matched: true,
          conditions: (list ?? []).map((x) => ({ condition: x.condition ?? '', message: x.message ?? '' })),
        });
      }
      for (const [k, val] of Object.entries(ctxVal.negativeMatches ?? {})) {
        parsedConditions.push({
          name: k,
          matched: false,
          conditions: (val.notMatched ?? []).map((x) => ({ condition: x.condition ?? '', message: x.message ?? '' })),
        });
      }
    }
  }

  // Parse /actuator/scheduledtasks
  const parsedSched: ActuatorScheduledTask[] = [];
  if (schedRes.ok && schedRes.data) {
    const addSched = (
      kind: ActuatorScheduledTask['kind'],
      arr: Array<{ runnable?: { target?: string }; expression?: string; interval?: number; nextExecution?: { time?: string } }> | undefined
    ) => {
      for (const t of arr ?? []) {
        parsedSched.push({
          kind,
          target: t.runnable?.target ?? 'scheduledTask',
          expression: t.expression,
          intervalMs: t.interval,
          nextExecution: t.nextExecution?.time,
        });
      }
    };
    addSched('cron', schedRes.data.cron as Array<{ runnable?: { target?: string }; expression?: string; nextExecution?: { time?: string } }> | undefined);
    addSched('fixedDelay', schedRes.data.fixedDelay as Array<{ runnable?: { target?: string }; interval?: number; nextExecution?: { time?: string } }> | undefined);
    addSched('fixedRate', schedRes.data.fixedRate as Array<{ runnable?: { target?: string }; interval?: number; nextExecution?: { time?: string } }> | undefined);
  }

  // Parse /actuator/caches
  const parsedCaches: ActuatorCacheEntry[] = [];
  if (cachesRes.ok && cachesRes.data?.cacheManagers && typeof cachesRes.data.cacheManagers === 'object') {
    for (const [mgr, mgrVal] of Object.entries(
      cachesRes.data.cacheManagers as Record<string, { caches?: Record<string, { target?: string }> }>
    )) {
      for (const [cName, cVal] of Object.entries(mgrVal.caches ?? {})) {
        parsedCaches.push({ cacheManager: mgr, name: cName, target: cVal.target ?? '' });
      }
    }
  }

  // Parse /actuator/flyway & /actuator/liquibase
  const parsedMigrations: ActuatorMigrationEntry[] = [];
  if (flywayRes.ok && flywayRes.data?.contexts && typeof flywayRes.data.contexts === 'object') {
    for (const ctxVal of Object.values(
      flywayRes.data.contexts as Record<
        string,
        {
          flywayBeans?: Record<
            string,
            {
              migrations?: Array<{
                version?: string;
                script?: string;
                description?: string;
                state?: string;
                installedOn?: string;
                executionTime?: number;
              }>;
            }
          >;
        }
      >
    )) {
      for (const beanVal of Object.values(ctxVal.flywayBeans ?? {})) {
        for (const m of beanVal.migrations ?? []) {
          parsedMigrations.push({
            tool: 'flyway',
            id: m.version ? `V${m.version}` : m.script ?? 'R',
            description: m.description ?? m.script ?? '',
            state: m.state ?? 'APPLIED',
            installedOn: m.installedOn,
            executionTimeMs: m.executionTime,
          });
        }
      }
    }
  }
  if (liquibaseRes.ok && liquibaseRes.data?.contexts && typeof liquibaseRes.data.contexts === 'object') {
    for (const ctxVal of Object.values(
      liquibaseRes.data.contexts as Record<
        string,
        {
          liquibaseBeans?: Record<
            string,
            {
              changeSets?: Array<{
                id?: string;
                description?: string;
                execType?: string;
                dateExecuted?: string;
              }>;
            }
          >;
        }
      >
    )) {
      for (const beanVal of Object.values(ctxVal.liquibaseBeans ?? {})) {
        for (const cs of beanVal.changeSets ?? []) {
          parsedMigrations.push({
            tool: 'liquibase',
            id: cs.id ?? 'changeset',
            description: cs.description ?? '',
            state: cs.execType ?? 'EXECUTED',
            installedOn: cs.dateExecuted,
          });
        }
      }
    }
  }

  // Parse /actuator/httpexchanges
  const parsedExchanges: ActuatorHttpExchangeEntry[] = [];
  if (exchangesRes.ok && Array.isArray(exchangesRes.data?.exchanges)) {
    for (const ex of (exchangesRes.data.exchanges as Array<{
      timestamp?: string;
      request?: { method?: string; uri?: string };
      response?: { status?: number };
      timeTaken?: string | number;
    }>).slice(0, 50)) {
      let timeMs: number | undefined;
      if (typeof ex.timeTaken === 'number') timeMs = Math.round(ex.timeTaken * 1000);
      else if (typeof ex.timeTaken === 'string') {
        const secM = ex.timeTaken.match(/PT([\d.]+)S/);
        if (secM) timeMs = Math.round(Number(secM[1]) * 1000);
      }
      parsedExchanges.push({
        timestamp: ex.timestamp ?? '',
        method: ex.request?.method ?? 'GET',
        uri: ex.request?.uri ?? '',
        status: ex.response?.status ?? 0,
        timeTakenMs: timeMs,
      });
    }
  }

  const parsedMetricNames =
    metrics.ok && Array.isArray(metrics.data?.names) && metrics.data.names.length > 0
      ? (metrics.data.names as string[])
      : undefined;

  return {
    online: true,
    baseUrl,
    fetchedAt,
    availableEndpoints,
    health: health.ok ? health.data : undefined,
    info: info.ok ? info.data : undefined,
    circuitBreakers: cb.ok ? normalizeResilienceMap(cb.data?.circuitBreakers) : undefined,
    retries: retries.ok ? normalizeResilienceMap(retries.data?.retries) : undefined,
    rateLimiters: rl.ok ? normalizeResilienceMap(rl.data?.rateLimiters) : undefined,
    bulkheads: bh.ok ? normalizeResilienceMap(bh.data?.bulkheads) : undefined,
    timeLimiters: tl.ok ? normalizeResilienceMap(tl.data?.timeLimiters) : undefined,
    metricNames: parsedMetricNames,
    beans: parsedBeans.length > 0 ? parsedBeans : undefined,
    env: env.ok ? (env.data as ActuatorSnapshot['env']) : undefined,
    mappings: mappings.ok ? mappings.data : undefined,
    loggers: parsedLoggers.length > 0 ? parsedLoggers : undefined,
    conditions: parsedConditions.length > 0 ? parsedConditions : undefined,
    scheduledTasks: parsedSched.length > 0 ? parsedSched : undefined,
    caches: parsedCaches.length > 0 ? parsedCaches : undefined,
    migrations: parsedMigrations.length > 0 ? parsedMigrations : undefined,
    httpExchanges: parsedExchanges.length > 0 ? parsedExchanges : undefined,
    hasThreadDump: availableEndpoints.includes('threaddump'),
  };
}

export async function fetchMetricDetail(
  actuatorBaseUrl: string,
  metricName: string,
  authHeader?: string
): Promise<Record<string, unknown> | undefined> {
  const base = actuatorBaseUrl.replace(/\/+$/, '');
  const url = metricName ? `${base}/metrics/${encodeURIComponent(metricName)}` : `${base}/metrics`;
  const res = await fetchJson(url, 2500, authHeader);
  return res.ok ? res.data : undefined;
}

export async function fetchResilienceBrief(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<Record<string, string>> {
  const base = actuatorBaseUrl.replace(/\/+$/, '');
  const [cb, retries, rl, bh] = await Promise.all([
    fetchJson(`${base}/circuitbreakers`, 1200, authHeader),
    fetchJson(`${base}/retries`, 1200, authHeader),
    fetchJson(`${base}/ratelimiters`, 1200, authHeader),
    fetchJson(`${base}/bulkheads`, 1200, authHeader),
  ]);

  const out: Record<string, string> = {};
  const cbMap = cb.ok ? normalizeResilienceMap(cb.data?.circuitBreakers) : undefined;
  if (cbMap) {
    for (const [name, v] of Object.entries(cbMap)) {
      out[`CB:${name}`] = v.registered ? 'registered' : `${v.state ?? '?'}(fail:${v.failureRate ?? '?'})`;
    }
  }
  const retryMap = retries.ok ? normalizeResilienceMap(retries.data?.retries) : undefined;
  if (retryMap) {
    for (const [name, v] of Object.entries(retryMap)) {
      out[`Retry:${name}`] = v.registered
        ? 'registered'
        : `ok:${v.numberOfSuccessfulCallsWithoutRetryAttempt ?? 0}/retried:${v.numberOfSuccessfulCallsWithRetryAttempt ?? 0}/fail:${v.numberOfFailedCallsWithRetryAttempt ?? 0}`;
    }
  }
  const rlMap = rl.ok ? normalizeResilienceMap(rl.data?.rateLimiters) : undefined;
  if (rlMap) {
    for (const [name, v] of Object.entries(rlMap)) {
      out[`RL:${name}`] = v.registered ? 'registered' : `avail:${v.availablePermissions ?? '?'}`;
    }
  }
  const bhMap = bh.ok ? normalizeResilienceMap(bh.data?.bulkheads) : undefined;
  if (bhMap) {
    for (const [name, v] of Object.entries(bhMap)) {
      out[`BH:${name}`] = v.registered
        ? 'registered'
        : `avail:${v.availableConcurrentCalls ?? '?'}/${v.maxAllowedConcurrentCalls ?? '?'}`;
    }
  }
  return out;
}

export async function setLiveLogLevel(
  actuatorBaseUrl: string,
  loggerName: string,
  level: string | null,
  authHeader?: string
): Promise<{ ok: boolean; error?: string }> {
  const url = `${actuatorBaseUrl.replace(/\/+$/, '')}/loggers/${encodeURIComponent(loggerName)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ configuredLevel: level }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status} ${res.statusText}` };
    }
    return { ok: true };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetchThreadDump(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<Record<string, unknown> | undefined> {
  const res = await fetchJson(`${actuatorBaseUrl.replace(/\/+$/, '')}/threaddump`, 5000, authHeader);
  return res.ok ? res.data : undefined;
}

export async function evictActuatorCache(
  actuatorBaseUrl: string,
  cacheName?: string,
  authHeader?: string
): Promise<{ ok: boolean; error?: string }> {
  const base = actuatorBaseUrl.replace(/\/+$/, '');
  const url = cacheName ? `${base}/caches/${encodeURIComponent(cacheName)}` : `${base}/caches`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, { method: 'DELETE', headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status} ${res.statusText}` };
    return { ok: true };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
