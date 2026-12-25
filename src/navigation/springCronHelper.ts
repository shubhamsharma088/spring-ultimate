/**
 * Pure 6-field Spring `@Scheduled(cron = "...")` parser, plain-English explainer,
 * next-N execution calculator, and 5-field Unix-cron mistake detector.
 */

export interface SpringCronAnalysis {
  raw: string;
  valid: boolean;
  isFiveFieldMistake?: boolean;
  error?: string;
  summary: string;
  nextRuns: string[];
}

export interface ScheduledCronSite {
  expr: string;
  line: number;
  startCol: number;
  endCol: number;
  analysis: SpringCronAnalysis;
}

const MACROS: Record<string, string> = {
  '@yearly': '0 0 0 1 1 *',
  '@annually': '0 0 0 1 1 *',
  '@monthly': '0 0 0 1 * *',
  '@weekly': '0 0 0 * * 0',
  '@daily': '0 0 0 * * *',
  '@midnight': '0 0 0 * * *',
  '@hourly': '0 0 * * * *',
};

const MONTH_NAMES: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
};

const DOW_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function normalizeToken(tok: string, map?: Record<string, number>): number | undefined {
  const up = tok.toUpperCase();
  if (map && up in map) return map[up];
  if (/^\d+$/.test(up)) return Number(up);
  return undefined;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  nameMap?: Record<string, number>,
  isDow = false
): Set<number> | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const out = new Set<number>();

  if (s === '*' || s === '?') {
    for (let v = min; v <= max; v++) out.add(v);
    return out;
  }

  for (const part of s.split(',')) {
    const p = part.trim();
    if (!p) return undefined;
    const [rangePart, stepPart] = p.split('/');
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return undefined;

    if (rangePart === '*' || rangePart === '?') {
      for (let v = min; v <= max; v += step) out.add(v);
      continue;
    }

    if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      let a = normalizeToken(aStr, nameMap);
      let b = normalizeToken(bStr, nameMap);
      if (a === undefined || b === undefined) return undefined;
      if (isDow && a === 7) a = 0;
      if (isDow && b === 7) b = 0;
      if (a < min || a > max || b < min || b > max) return undefined;
      if (a <= b) {
        for (let v = a; v <= b; v += step) out.add(v);
      } else {
        // Wrap-around (e.g. FRI-MON)
        for (let v = a; v <= max; v += step) out.add(v);
        for (let v = min; v <= b; v += step) out.add(v);
      }
      continue;
    }

    let val = normalizeToken(rangePart, nameMap);
    if (val === undefined) return undefined;
    if (isDow && val === 7) val = 0;
    if (val < min || val > max) return undefined;
    if (stepPart !== undefined) {
      for (let v = val; v <= max; v += step) out.add(v);
    } else {
      out.add(val);
    }
  }

  return out.size > 0 ? out : undefined;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function describeSpringCron(fields: string[]): string {
  const [sec, min, hour, dom, month, dow] = fields;
  const anyDom = dom === '*' || dom === '?';
  const anyMonth = month === '*' || month === '?';
  const anyDow = dow === '*' || dow === '?';

  if (sec.startsWith('*/') && min === '*' && hour === '*' && anyDom && anyMonth && anyDow) {
    return `Every ${sec.slice(2)} seconds`;
  }
  if (sec === '0' && min.startsWith('*/') && hour === '*' && anyDom && anyMonth && anyDow) {
    return `Every ${min.slice(2)} minutes`;
  }
  if (sec === '0' && min === '0' && hour.startsWith('*/') && anyDom && anyMonth && anyDow) {
    return `Every ${hour.slice(2)} hours`;
  }
  if (sec === '0' && /^\d+$/.test(min) && hour === '*' && anyDom && anyMonth && anyDow) {
    return min === '0' ? 'Every hour on the hour' : `Every hour at minute :${pad2(Number(min))}`;
  }

  const timePart =
    /^\d+$/.test(hour) && /^\d+$/.test(min)
      ? `${pad2(Number(hour))}:${pad2(Number(min))}${sec !== '0' ? `:${pad2(Number(sec))}` : ''}`
      : `sec(${sec}) min(${min}) hour(${hour})`;

  if (anyDom && anyMonth && anyDow) {
    return `Every day at ${timePart}`;
  }
  if (anyDom && anyMonth && (dow.toUpperCase() === 'MON-FRI' || dow === '1-5')) {
    return `Every weekday (Mon–Fri) at ${timePart}`;
  }
  if (anyDom && anyMonth && /^\d+$/.test(dow)) {
    const dIdx = Number(dow) % 7;
    return `Every ${DOW_LABELS[dIdx]} at ${timePart}`;
  }
  if (!anyDom && anyMonth && anyDow) {
    return `On day ${dom} of every month at ${timePart}`;
  }
  return `At ${timePart} (dom=${dom}, month=${month}, dow=${dow})`;
}

/**
 * Parses a 6-field Spring cron expression (or Spring `@daily`/`@hourly` macro)
 * and computes up to `count` next fire timestamps (UTC ISO-like strings).
 */
export function analyzeSpringCron(
  rawExpr: string,
  now: Date = new Date(),
  count = 5
): SpringCronAnalysis {
  const trimmed = rawExpr.trim();
  if (!trimmed) {
    return { raw: rawExpr, valid: false, error: 'Empty cron expression.', summary: 'Invalid cron', nextRuns: [] };
  }
  if (trimmed === '-' || trimmed.includes('${') || trimmed.includes('#{')) {
    return {
      raw: rawExpr,
      valid: true,
      summary:
        trimmed === '-'
          ? 'Disabled (`-` disables `@Scheduled`)'
          : `Dynamic cron expression (\`${trimmed}\`)`,
      nextRuns: [],
    };
  }

  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const parts = expanded.split(/\s+/);

  if (parts.length === 5) {
    return {
      raw: rawExpr,
      valid: false,
      isFiveFieldMistake: true,
      error:
        'Spring `@Scheduled(cron = ...)` requires 6 fields (`second minute hour day-of-month month day-of-week`), not 5-field Unix cron! Prepend `0 ` for seconds (e.g. `0 ' +
        trimmed +
        '`).',
      summary: 'Invalid 5-field Unix cron (Spring requires 6 fields with leading seconds)',
      nextRuns: [],
    };
  }

  if (parts.length !== 6) {
    return {
      raw: rawExpr,
      valid: false,
      error: `Expected 6 space-separated fields (sec min hour dom month dow), got ${parts.length}.`,
      summary: 'Invalid Spring cron expression',
      nextRuns: [],
    };
  }

  const secs = parseField(parts[0], 0, 59);
  const mins = parseField(parts[1], 0, 59);
  const hours = parseField(parts[2], 0, 23);
  const hasExtendedDaySyntax =
    /^(?:LW|L(?:-\d+)?|\d+W)$/i.test(parts[3]) ||
    /^(?:(?:[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT)(?:L|#\d+)|L)$/i.test(parts[5]);
  const doms = parseField(parts[3], 1, 31);
  const months = parseField(parts[4], 1, 12, MONTH_NAMES);
  const dows = parseField(parts[5], 0, 6, DOW_NAMES, true);

  if (!secs || !mins || !hours || !months || (!hasExtendedDaySyntax && (!doms || !dows))) {
    return {
      raw: rawExpr,
      valid: false,
      error: 'One or more cron fields have invalid syntax or out-of-range values.',
      summary: 'Invalid Spring cron field',
      nextRuns: [],
    };
  }

  const summary = describeSpringCron(parts);
  if (hasExtendedDaySyntax || !doms || !dows) {
    return { raw: rawExpr, valid: true, summary, nextRuns: [] };
  }
  const nextRuns: string[] = [];

  // Fast forward simulation in UTC (bounded iterations to stay <1ms even for yearly crons)
  const cursor = new Date(now.getTime());
  cursor.setUTCMilliseconds(0);
  cursor.setUTCSeconds(cursor.getUTCSeconds() + 1);

  const domWildcard = parts[3] === '*' || parts[3] === '?';
  const dowWildcard = parts[5] === '*' || parts[5] === '?';

  let guard = 0;
  const maxSteps = 200_000;
  while (nextRuns.length < count && guard < maxSteps) {
    guard++;
    const mon = cursor.getUTCMonth() + 1;
    if (!months.has(mon)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    const dayOk =
      domWildcard && dowWildcard
        ? true
        : domWildcard
          ? dows.has(dow)
          : dowWildcard
            ? doms.has(dom)
            : doms.has(dom) && dows.has(dow);
    if (!dayOk) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hr = cursor.getUTCHours();
    if (!hours.has(hr)) {
      cursor.setUTCHours(hr + 1, 0, 0, 0);
      continue;
    }

    const mn = cursor.getUTCMinutes();
    if (!mins.has(mn)) {
      cursor.setUTCMinutes(mn + 1, 0, 0);
      continue;
    }

    const sc = cursor.getUTCSeconds();
    if (!secs.has(sc)) {
      cursor.setUTCSeconds(sc + 1, 0);
      continue;
    }

    nextRuns.push(
      `${cursor.getUTCFullYear()}-${pad2(mon)}-${pad2(dom)} ${pad2(hr)}:${pad2(mn)}:${pad2(sc)} UTC`
    );
    cursor.setUTCSeconds(sc + 1, 0);
  }

  return { raw: rawExpr, valid: true, summary, nextRuns };
}

/**
 * Finds all `@Scheduled(cron = "...")` sites in a Java/Kotlin file.
 */
export function findScheduledCronSites(source: string, now?: Date): ScheduledCronSite[] {
  const sites: ScheduledCronSite[] = [];
  const lines = source.split(/\r?\n/);
  const re = /@Scheduled\s*\([^)]*\bcron\s*=\s*"([^"]+)"/g;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const expr = m[1];
      const exprStart = line.indexOf(`"${expr}"`, m.index);
      const startCol = exprStart >= 0 ? exprStart : m.index;
      const endCol = startCol + expr.length + 2;
      sites.push({
        expr,
        line: i,
        startCol,
        endCol,
        analysis: analyzeSpringCron(expr, now),
      });
    }
  }
  return sites;
}
