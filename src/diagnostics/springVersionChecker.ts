import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';

export const CODE_SPRING_BOOT_VERSION = 'spring-boot-version-check';

export interface SpringGenerationInfo {
  name: string; // e.g. "3.4.x"
  initialReleaseDate?: string;
  ossSupportEndDate?: string;
  commercialSupportEndDate?: string;
  latestPatch?: string; // e.g. "3.4.5"
}

export interface DetectedBootVersion {
  version: string;
  line: number;
  startCol: number;
  endCol: number;
  source: 'maven-parent' | 'maven-bom' | 'maven-property' | 'gradle-plugin' | 'gradle-bom';
}

export interface BootVersionEvaluation {
  status: 'up-to-date' | 'patch-available' | 'eol' | 'unknown';
  currentVersion: string;
  generationName?: string;
  latestPatch?: string;
  recommendedVersion?: string;
  ossSupportEndDate?: string;
  message?: string;
}

const GENERATIONS_API_URL = 'https://api.spring.io/projects/spring-boot/generations';
const CACHE_KEY = 'springUltimate.springBootGenerationsCache.v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Offline fallback table so version validation works immediately even in air-gapped networks.
 * Automatically superseded whenever `https://api.spring.io/projects/spring-boot/generations` is reachable.
 */
export const FALLBACK_SPRING_BOOT_GENERATIONS: SpringGenerationInfo[] = [
  { name: '2.7.x', ossSupportEndDate: '2023-11-24', latestPatch: '2.7.18' },
  { name: '3.0.x', ossSupportEndDate: '2023-11-24', latestPatch: '3.0.13' },
  { name: '3.1.x', ossSupportEndDate: '2024-05-24', latestPatch: '3.1.12' },
  { name: '3.2.x', ossSupportEndDate: '2024-11-24', latestPatch: '3.2.12' },
  { name: '3.3.x', ossSupportEndDate: '2025-06-30', latestPatch: '3.3.13' },
  { name: '3.4.x', ossSupportEndDate: '2025-12-31', latestPatch: '3.4.13' },
  { name: '3.5.x', ossSupportEndDate: '2026-06-30', latestPatch: '3.5.10' },
  { name: '4.0.x', ossSupportEndDate: '2026-12-31', latestPatch: '4.0.4' },
];

export function parseSemverTuple(version: string): [number, number, number] | undefined {
  const m = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return 0;
  for (let i = 0; i < 3; i++) {
    if (ta[i] !== tb[i]) return ta[i] - tb[i];
  }
  return 0;
}

/**
 * Extracts Spring Boot version + exact line/column span from a Maven `pom.xml`.
 */
export function extractSpringBootVersionFromPom(content: string): DetectedBootVersion | undefined {
  const lines = content.split(/\r?\n/);

  const findTagLineInBlock = (startLine: number, endLine: number, tag: string): DetectedBootVersion | undefined => {
    const tagRe = new RegExp(`<${tag}>\\s*([^<\\s]+)\\s*</${tag}>`);
    for (let i = startLine; i <= Math.min(endLine, lines.length - 1); i++) {
      const m = tagRe.exec(lines[i]);
      if (m) {
        const val = m[1];
        const col = lines[i].indexOf(val, m.index);
        return {
          version: val,
          line: i,
          startCol: col,
          endCol: col + val.length,
          source: 'maven-parent',
        };
      }
    }
    return undefined;
  };

  // 1. <parent> ... <artifactId>spring-boot-starter-parent</artifactId> ... <version>X.Y.Z</version>
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('<parent>')) {
      let end = i;
      while (end < lines.length && !lines[end].includes('</parent>')) end++;
      const block = lines.slice(i, end + 1).join('\n');
      if (block.includes('spring-boot-starter-parent')) {
        const hit = findTagLineInBlock(i, end, 'version');
        if (hit && /^\d+\.\d+\.\d+/.test(hit.version)) {
          return { ...hit, source: 'maven-parent' };
        }
      }
    }
  }

  // 2. <dependency> ... <artifactId>spring-boot-dependencies</artifactId> ... <version>...</version>
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('spring-boot-dependencies')) {
      const blockStart = Math.max(0, i - 4);
      const blockEnd = Math.min(lines.length - 1, i + 6);
      const hit = findTagLineInBlock(blockStart, blockEnd, 'version');
      if (hit) {
        if (/^\d+\.\d+\.\d+/.test(hit.version)) {
          return { ...hit, source: 'maven-bom' };
        }
        // Resolve `${spring-boot.version}` property
        const propRef = hit.version.match(/^\$\{([^}]+)\}$/);
        if (propRef) {
          const propTag = propRef[1];
          const propHit = findTagLineInBlock(0, lines.length - 1, propTag);
          if (propHit && /^\d+\.\d+\.\d+/.test(propHit.version)) {
            return { ...propHit, source: 'maven-property' };
          }
        }
      }
    }
  }

  return undefined;
}

/**
 * Extracts Spring Boot version + exact line/column span from `build.gradle` or `build.gradle.kts`.
 */
export function extractSpringBootVersionFromGradle(content: string): DetectedBootVersion | undefined {
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Kotlin DSL & Groovy DSL plugin declaration:
    // id("org.springframework.boot") version "3.4.1"
    // id 'org.springframework.boot' version '3.4.1'
    const pluginMatch = line.match(
      /id\s*\(?\s*["']org\.springframework\.boot["']\s*\)?\s*version\s*\(?\s*["'](\d+\.\d+\.\d+[^"']*)["']/
    );
    if (pluginMatch) {
      const ver = pluginMatch[1];
      const col = line.indexOf(ver, pluginMatch.index);
      return {
        version: ver,
        line: i,
        startCol: col,
        endCol: col + ver.length,
        source: 'gradle-plugin',
      };
    }

    // BOM coordinate: org.springframework.boot:spring-boot-dependencies:3.4.1
    const bomMatch = line.match(/org\.springframework\.boot:spring-boot-dependencies:(\d+\.\d+\.\d+[^"'\s)]*)/);
    if (bomMatch) {
      const ver = bomMatch[1];
      const col = line.indexOf(ver, bomMatch.index);
      return {
        version: ver,
        line: i,
        startCol: col,
        endCol: col + ver.length,
        source: 'gradle-bom',
      };
    }
  }

  return undefined;
}

/**
 * Evaluates a Spring Boot version against `api.spring.io/projects/spring-boot/generations` metadata,
 * using each generation's `latestPatch` and `ossSupportEndDate` (issue #1960).
 */
export function evaluateSpringBootVersion(
  currentVersion: string,
  generations: SpringGenerationInfo[],
  todayIso = new Date().toISOString().slice(0, 10)
): BootVersionEvaluation {
  const tuple = parseSemverTuple(currentVersion);
  if (!tuple || generations.length === 0) {
    return { status: 'unknown', currentVersion };
  }

  const isPreRelease = /-(?:SNAPSHOT|M\d+|RC\d+)$/i.test(currentVersion.trim());
  const genKey = `${tuple[0]}.${tuple[1]}.x`;
  const gen = generations.find((g) => g.name === genKey);

  // Determine the newest currently OSS-supported generation for upgrade guidance
  const supported = generations
    .filter((g) => g.latestPatch && (!g.ossSupportEndDate || g.ossSupportEndDate >= todayIso))
    .sort((a, b) => compareSemver(b.latestPatch!, a.latestPatch!));
  const latestSupportedPatch = supported[0]?.latestPatch;

  if (!gen) {
    // Generation older than anything listed in generations metadata
    const oldestKnown = [...generations]
      .filter((g) => g.latestPatch)
      .sort((a, b) => compareSemver(a.latestPatch!, b.latestPatch!))[0];
    if (oldestKnown?.latestPatch && compareSemver(currentVersion, oldestKnown.latestPatch) < 0) {
      return {
        status: 'eol',
        currentVersion,
        generationName: genKey,
        recommendedVersion: latestSupportedPatch,
        message: `Spring Boot ${currentVersion} is out of OSS support.${
          latestSupportedPatch ? ` Latest supported release: ${latestSupportedPatch}.` : ''
        }`,
      };
    }
    return { status: 'unknown', currentVersion, generationName: genKey };
  }

  const isEol = Boolean(gen.ossSupportEndDate && gen.ossSupportEndDate < todayIso);
  const latestPatch = gen.latestPatch;

  if (isEol) {
    const patchNote =
      latestPatch && compareSemver(currentVersion, latestPatch) < 0
        ? ` Final ${gen.name} patch was ${latestPatch}.`
        : '';
    const upgradeNote = latestSupportedPatch
      ? ` Consider upgrading to ${latestSupportedPatch}.`
      : '';
    return {
      status: 'eol',
      currentVersion,
      generationName: gen.name,
      latestPatch,
      recommendedVersion: latestPatch && compareSemver(currentVersion, latestPatch) < 0 ? latestPatch : latestSupportedPatch,
      ossSupportEndDate: gen.ossSupportEndDate,
      message: `Spring Boot ${currentVersion} (${gen.name}) reached OSS EOL on ${gen.ossSupportEndDate}.${patchNote}${upgradeNote}`,
    };
  }

  if (latestPatch && !isPreRelease && compareSemver(currentVersion, latestPatch) < 0) {
    return {
      status: 'patch-available',
      currentVersion,
      generationName: gen.name,
      latestPatch,
      recommendedVersion: latestPatch,
      ossSupportEndDate: gen.ossSupportEndDate,
      message: `Spring Boot ${currentVersion} is behind the latest ${gen.name} patch (${latestPatch}).`,
    };
  }

  return {
    status: 'up-to-date',
    currentVersion,
    generationName: gen.name,
    latestPatch,
    ossSupportEndDate: gen.ossSupportEndDate,
  };
}

function parseGenerationsApiPayload(raw: unknown): SpringGenerationInfo[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as {
    _embedded?: { generations?: unknown[] };
    generations?: unknown[];
  };
  const arr = Array.isArray(raw)
    ? raw
    : Array.isArray(obj._embedded?.generations)
      ? obj._embedded!.generations!
      : Array.isArray(obj.generations)
        ? obj.generations
        : [];
  const out: SpringGenerationInfo[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== 'string') continue;
    out.push({
      name: rec.name,
      initialReleaseDate: typeof rec.initialReleaseDate === 'string' ? rec.initialReleaseDate : undefined,
      ossSupportEndDate: typeof rec.ossSupportEndDate === 'string' ? rec.ossSupportEndDate : undefined,
      commercialSupportEndDate:
        typeof rec.commercialSupportEndDate === 'string' ? rec.commercialSupportEndDate : undefined,
      latestPatch: typeof rec.latestPatch === 'string' ? rec.latestPatch : undefined,
    });
  }
  return out;
}

export class SpringBootVersionChecker implements vscode.Disposable, vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  private readonly collection: vscode.DiagnosticCollection;
  private readonly disposables: vscode.Disposable[] = [];
  private generations: SpringGenerationInfo[] = FALLBACK_SPRING_BOOT_GENERATIONS;
  private readonly recommendedByUri = new Map<string, { range: vscode.Range; version: string; current: string }>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly index: SpringIndex
  ) {
    this.collection = vscode.languages.createDiagnosticCollection('spring-ultimate-version');
    this.disposables.push(
      this.collection,
      index.onDidChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('springUltimate.checkSpringBootVersion') ||
          e.affectsConfiguration('springUltimate.enableDiagnostics')
        ) {
          this.refresh();
        }
      })
    );

    void this.loadGenerationsMetadata().then(() => this.refresh());
  }

  private async loadGenerationsMetadata(): Promise<void> {
    const cached = this.context.globalState.get<{ fetchedAt: number; generations: SpringGenerationInfo[] }>(
      CACHE_KEY
    );
    if (cached && Array.isArray(cached.generations) && cached.generations.length > 0) {
      this.generations = cached.generations;
      if (Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return;
      }
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(GENERATIONS_API_URL, {
        headers: { Accept: 'application/json', 'User-Agent': 'spring-ultimate-vscode' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as unknown;
        const parsed = parseGenerationsApiPayload(json);
        if (parsed.length > 0) {
          this.generations = parsed;
          await this.context.globalState.update(CACHE_KEY, {
            fetchedAt: Date.now(),
            generations: parsed,
          });
        }
      }
    } catch {
      // Offline / firewall: silently keep cached or built-in fallback generations
    }
  }

  public refresh(): void {
    this.collection.clear();
    this.recommendedByUri.clear();

    const cfg = vscode.workspace.getConfiguration('springUltimate');
    if (!cfg.get<boolean>('enableDiagnostics', true) || !cfg.get<boolean>('checkSpringBootVersion', true)) {
      return;
    }

    for (const bf of this.index.getBuildFiles()) {
      let content: string;
      try {
        content = fs.readFileSync(bf.uri.fsPath, 'utf8');
      } catch {
        continue;
      }

      const detected = bf.uri.fsPath.endsWith('pom.xml')
        ? extractSpringBootVersionFromPom(content)
        : extractSpringBootVersionFromGradle(content);
      if (!detected) continue;

      const evalRes = evaluateSpringBootVersion(detected.version, this.generations);
      if (evalRes.status !== 'patch-available' && evalRes.status !== 'eol') {
        continue;
      }

      const range = new vscode.Range(detected.line, detected.startCol, detected.line, detected.endCol);
      const diag = new vscode.Diagnostic(
        range,
        evalRes.message ?? `Spring Boot ${detected.version} can be updated.`,
        evalRes.status === 'eol'
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Information
      );
      diag.source = 'Spring Ultimate';
      diag.code = CODE_SPRING_BOOT_VERSION;
      this.collection.set(bf.uri, [diag]);

      if (evalRes.recommendedVersion) {
        this.recommendedByUri.set(bf.uri.toString(), {
          range,
          version: evalRes.recommendedVersion,
          current: detected.version,
        });
      }
    }
  }

  public provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const rec = this.recommendedByUri.get(document.uri.toString());
    if (!rec) return [];

    const actions: vscode.CodeAction[] = [];
    for (const diag of context.diagnostics) {
      if (diag.code !== CODE_SPRING_BOOT_VERSION) continue;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, rec.range, rec.version);
      const action = new vscode.CodeAction(
        `Spring Ultimate: Upgrade Spring Boot ${rec.current} → ${rec.version}`,
        vscode.CodeActionKind.QuickFix
      );
      action.diagnostics = [diag];
      action.edit = edit;
      action.isPreferred = true;
      actions.push(action);
    }
    return actions;
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
