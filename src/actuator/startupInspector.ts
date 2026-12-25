/**
 * Spring Boot `/actuator/startup` Bottleneck Breakdown parser & fetcher.
 * Parses `BufferingApplicationStartup` timeline JSON and ranks slowest bean creations,
 * auto-configurations, and context-refresh phases by duration.
 */

export interface StartupEventEntry {
  id: number;
  name: string;
  target: string;
  durationMs: number;
  pctOfTotal: number;
  category: 'bean' | 'autoconfig' | 'context' | 'other';
  tags: Record<string, string>;
}

export interface StartupBreakdownReport {
  online: boolean;
  totalDurationMs: number;
  eventCount: number;
  slowestBeans: StartupEventEntry[];
  slowestAll: StartupEventEntry[];
  error?: string;
}

interface RawStartupEvent {
  startupStep?: {
    id?: number;
    name?: string;
    tags?: Array<{ key?: string; value?: string }>;
  };
  startTime?: string | number;
  endTime?: string | number;
}

function parseTimestampMs(raw: string | number | undefined): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Spring Boot serializes Instant as epoch seconds (float) or epoch ms
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function classifyStartupEvent(name: string): StartupEventEntry['category'] {
  if (/beans\.instantiate|beans\.smart-initialize/i.test(name)) return 'bean';
  if (/config-classes|autoconfig|condition/i.test(name)) return 'autoconfig';
  if (/context\.refresh|application\./i.test(name)) return 'context';
  return 'other';
}

/**
 * Parses Spring Boot `/actuator/startup` JSON payload into a ranked bottleneck breakdown.
 */
export function parseActuatorStartupPayload(payload: unknown): StartupBreakdownReport {
  const root = payload as { timeline?: { events?: RawStartupEvent[]; startTime?: string | number } } | undefined;
  const rawEvents = Array.isArray(root?.timeline?.events) ? root!.timeline!.events! : [];
  if (rawEvents.length === 0) {
    return {
      online: false,
      totalDurationMs: 0,
      eventCount: 0,
      slowestBeans: [],
      slowestAll: [],
      error:
        'No startup timeline events returned. Enable BufferingApplicationStartup in your main() and expose management.endpoints.web.exposure.include=startup.',
    };
  }

  let minStart = Infinity;
  let maxEnd = -Infinity;
  const parsed: Array<{
    id: number;
    name: string;
    target: string;
    durationMs: number;
    category: StartupEventEntry['category'];
    tags: Record<string, string>;
  }> = [];

  for (const ev of rawEvents) {
    const s = parseTimestampMs(ev.startTime);
    const e = parseTimestampMs(ev.endTime);
    if (s === undefined || e === undefined) continue;
    if (s < minStart) minStart = s;
    if (e > maxEnd) maxEnd = e;
    const durationMs = Math.max(0, Math.round(e - s));
    const name = ev.startupStep?.name ?? 'unknown';
    const tags: Record<string, string> = {};
    for (const t of ev.startupStep?.tags ?? []) {
      if (t.key) tags[t.key] = String(t.value ?? '');
    }
    const target = tags.beanName || tags.beanType || tags.className || tags.source || name;
    parsed.push({
      id: ev.startupStep?.id ?? parsed.length,
      name,
      target,
      durationMs,
      category: classifyStartupEvent(name),
      tags,
    });
  }

  const totalDurationMs =
    Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart
      ? Math.max(1, Math.round(maxEnd - minStart))
      : Math.max(1, parsed.reduce((acc, x) => Math.max(acc, x.durationMs), 1));

  const enriched: StartupEventEntry[] = parsed
    .map((p) => ({
      ...p,
      pctOfTotal: Math.min(100, Number(((p.durationMs / totalDurationMs) * 100).toFixed(1))),
    }))
    .sort((a, b) => b.durationMs - a.durationMs);

  return {
    online: true,
    totalDurationMs,
    eventCount: enriched.length,
    slowestBeans: enriched.filter((e) => e.category === 'bean').slice(0, 20),
    slowestAll: enriched.slice(0, 25),
  };
}

/**
 * Fetches `/actuator/startup` from the running Spring Boot app.
 */
export async function fetchActuatorStartupBreakdown(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<StartupBreakdownReport> {
  if (!actuatorBaseUrl) {
    return { online: false, totalDurationMs: 0, eventCount: 0, slowestBeans: [], slowestAll: [], error: 'No Actuator URL configured.' };
  }
  const url = `${actuatorBaseUrl.replace(/\/+$/, '')}/startup`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (authHeader) headers.Authorization = authHeader;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    // Spring Boot /actuator/startup supports GET (non-draining) or POST (draining)
    let res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    if (res.status === 405) {
      res = await fetch(url, { method: 'POST', headers, signal: controller.signal });
    }
    if (!res.ok) {
      return {
        online: false,
        totalDurationMs: 0,
        eventCount: 0,
        slowestBeans: [],
        slowestAll: [],
        error: `Actuator /startup returned HTTP ${res.status}. Configure BufferingApplicationStartup(2048) and expose 'startup' endpoint.`,
      };
    }
    const json = await res.json();
    return parseActuatorStartupPayload(json);
  } catch (err) {
    return {
      online: false,
      totalDurationMs: 0,
      eventCount: 0,
      slowestBeans: [],
      slowestAll: [],
      error: `Could not reach ${url}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
