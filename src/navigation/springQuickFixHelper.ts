/**
 * Pure source-line refactoring helpers for Spring Ultimate 1-click Quick Fixes.
 * Tested directly without needing VS Code editor hosts.
 */

/**
 * Rewrites `@ManyToOne` / `@OneToOne` / `@OneToMany` / `@ManyToMany` to use `fetch = FetchType.LAZY`.
 */
export function rewriteAnnotationToLazyFetch(lineText: string): string | undefined {
  if (/FetchType\.EAGER/.test(lineText)) {
    return lineText.replace(/FetchType\.EAGER/g, 'FetchType.LAZY');
  }
  const m = lineText.match(/@(ManyToOne|OneToOne|OneToMany|ManyToMany)\s*(\(([^)]*)\))?/);
  if (!m) return undefined;
  const ann = m[1];
  const existingArgs = (m[3] ?? '').trim();
  const replacement = existingArgs
    ? `@${ann}(${existingArgs}, fetch = FetchType.LAZY)`
    : `@${ann}(fetch = FetchType.LAZY)`;
  return lineText.replace(m[0], replacement);
}

/**
 * Rewrites `@Transactional` / `@Transactional(...)` to include `rollbackFor = Exception.class`.
 */
export function addRollbackForToTransactional(lineText: string, isKotlin = false): string | undefined {
  if (/\brollbackFor\s*=/.test(lineText)) return undefined;
  const m = lineText.match(/@Transactional\s*(\(([^)]*)\))?/);
  if (!m) return undefined;
  const existing = (m[2] ?? '').trim();
  const attr = isKotlin ? 'rollbackFor = [Exception::class]' : 'rollbackFor = Exception.class';
  const replacement = existing
    ? `@Transactional(${existing}, ${attr})`
    : `@Transactional(${attr})`;
  return lineText.replace(m[0], replacement);
}

/**
 * Wraps an injected bean type on a field or constructor parameter in `ObjectProvider<T>`.
 */
export function wrapInjectionWithObjectProvider(
  lineText: string,
  targetType: string
): string | undefined {
  if (lineText.includes(`ObjectProvider<${targetType}>`)) return undefined;
  const re = new RegExp(`(?<![\\w<])${targetType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w>])`);
  if (!re.test(lineText)) return undefined;
  return lineText.replace(re, `ObjectProvider<${targetType}>`);
}

/**
 * Flips `open-in-view: true` or `spring.jpa.open-in-view=true` to `false`.
 */
export function disableOpenInViewOnLine(lineText: string): string | undefined {
  if (!/open-in-view/.test(lineText) || !/\btrue\b/i.test(lineText)) return undefined;
  return lineText.replace(/\btrue\b/i, 'false');
}

/**
 * Converts a `synchronized (lockExpr) { body }` block snippet to a `ReentrantLock` `try/finally` block.
 */
export function convertSynchronizedBlockToReentrantLock(blockText: string): string | undefined {
  const m = blockText.match(/^(\s*)synchronized\s*\(\s*([^)]+)\s*\)\s*\{([\s\S]*)\}\s*$/);
  if (!m) return undefined;
  const [, indent, rawTarget, innerBody] = m;
  const lockExpr = rawTarget.trim() === 'this' ? 'reentrantLock' : rawTarget.trim();
  const inner = innerBody.replace(/^\r?\n/, '').replace(/\r?\n\s*$/, '');
  const indentedBody = inner
    .split(/\r?\n/)
    .map((l) => (l.trim() ? `${indent}  ${l.trimStart()}` : ''))
    .join('\n');
  return [
    `${indent}${lockExpr}.lock();`,
    `${indent}try {`,
    indentedBody,
    `${indent}} finally {`,
    `${indent}  ${lockExpr}.unlock();`,
    `${indent}}`,
  ].join('\n');
}

/**
 * Fixes a 5-field Unix cron inside `@Scheduled(cron = "...")` by prepending `0 ` for seconds.
 */
export function fixFiveFieldSpringCron(lineText: string): string | undefined {
  const m = lineText.match(/(\bcron\s*=\s*")([^"]+)(")/);
  if (!m) return undefined;
  const parts = m[2].trim().split(/\s+/);
  if (parts.length !== 5) return undefined;
  return lineText.replace(m[0], `${m[1]}0 ${m[2].trim()}${m[3]}`);
}

/**
 * Detects whether a Java/Kotlin file uses `javax.persistence` (Spring Boot 2.x / JEE)
 * or `jakarta.persistence` (Spring Boot 3.x+ / Jakarta EE).
 */
export function detectPersistenceNamespace(source: string): 'javax.persistence' | 'jakarta.persistence' {
  if (/^\s*import\s+javax\.persistence\./m.test(source)) {
    return 'javax.persistence';
  }
  return 'jakarta.persistence';
}

/**
 * Computes a clean import insertion edit if `fqn` (or its wildcard package `pkg.*`) is not
 * already imported in `source`. Works for both Java (with `;`) and Kotlin (without `;`).
 */
export function buildMissingJavaImportEdit(
  source: string,
  fqn: string,
  isKotlin = false
): { line: number; text: string } | undefined {
  const trimmedFqn = fqn.trim();
  if (!trimmedFqn.includes('.')) return undefined;
  const lastDot = trimmedFqn.lastIndexOf('.');
  const pkg = trimmedFqn.slice(0, lastDot);
  const escapedFqn = trimmedFqn.replace(/\./g, '\\.');
  const escapedPkg = pkg.replace(/\./g, '\\.');

  // Already imported explicitly or via wildcard
  if (
    new RegExp(`^\\s*import\\s+(?:${escapedFqn}|${escapedPkg}\\.\\*)\\s*;?\\s*$`, 'm').test(source)
  ) {
    return undefined;
  }

  const lines = source.split(/\r?\n/);
  let lastImportLine = -1;
  let packageLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^package\s+/.test(t)) packageLine = i;
    else if (/^import\s+/.test(t)) lastImportLine = i;
    else if (/^(?:public\s+|final\s+|abstract\s+|sealed\s+|data\s+)?(?:class|interface|enum|record)\s+/.test(t)) {
      break;
    }
  }

  const stmt = isKotlin ? `import ${trimmedFqn}\n` : `import ${trimmedFqn};\n`;
  if (lastImportLine >= 0) {
    return { line: lastImportLine + 1, text: stmt };
  }
  if (packageLine >= 0) {
    return { line: packageLine + 1, text: `\n${stmt}` };
  }
  return { line: 0, text: `${stmt}\n` };
}
