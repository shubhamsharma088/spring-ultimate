import type * as vscode from 'vscode';
import * as fs from 'fs';
import type { BeanStereotype, SpringBeanDef } from './javaParser';

const CORE_STEREOTYPES: Record<string, BeanStereotype> = {
  RestController: 'RestController',
  Controller: 'Controller',
  Service: 'Service',
  Repository: 'Repository',
  Component: 'Component',
  Configuration: 'Configuration',
};

export interface CustomStereotypeDef {
  annotationName: string;
  resolvedStereotype: BeanStereotype;
  isInherited: boolean;
}

export interface ClassMetaInfo {
  className: string;
  packageName: string;
  fqn: string;
  isAbstract: boolean;
  isInterface: boolean;
  annotations: string[];
  qualifiers: string[];
  directSuperTypes: string[];
  uri: vscode.Uri;
  line: number;
  col: number;
}

/**
 * Discovers custom Spring stereotype meta-annotations (e.g., `@interface DomainService` annotated with
 * `@Service` / `@Component`) and `@Inherited` markers across workspace Java/Kotlin files (#1438).
 */
export function discoverCustomStereotypes(
  sources: Array<{ uri: vscode.Uri; content: string }>
): Map<string, CustomStereotypeDef> {
  interface RawAnn {
    name: string;
    metaAnns: string[];
    isInherited: boolean;
  }
  const rawAnns: RawAnn[] = [];

  for (const src of sources) {
    if (!/(?:@interface|annotation\s+class)\s+\w+/.test(src.content)) continue;
    const lines = src.content.split(/\r?\n/);
    let pending: string[] = [];
    for (const line of lines) {
      const trimmed = line.replace(/\/\/.*$/, '').trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('@') && !trimmed.startsWith('@interface')) {
        for (const m of trimmed.matchAll(/@(?:[\w.]+\.)?([A-Za-z_]\w*)/g)) {
          pending.push(m[1]);
        }
        continue;
      }
      const declM = trimmed.match(/(?:@interface|annotation\s+class)\s+([A-Za-z_]\w*)/);
      if (declM) {
        rawAnns.push({
          name: declM[1],
          metaAnns: [...pending],
          isInherited: pending.includes('Inherited'),
        });
        pending = [];
      } else if (!trimmed.startsWith('package ') && !trimmed.startsWith('import ')) {
        pending = [];
      }
    }
  }

  const resolved = new Map<string, CustomStereotypeDef>();
  // Fixed-point propagation to support multi-level meta-annotations
  let changed = true;
  for (let pass = 0; pass < 4 && changed; pass++) {
    changed = false;
    for (const ra of rawAnns) {
      if (resolved.has(ra.name)) continue;
      for (const ma of ra.metaAnns) {
        if (ma in CORE_STEREOTYPES) {
          resolved.set(ra.name, {
            annotationName: ra.name,
            resolvedStereotype: CORE_STEREOTYPES[ma],
            isInherited: ra.isInherited,
          });
          changed = true;
          break;
        }
        const parent = resolved.get(ma);
        if (parent) {
          resolved.set(ra.name, {
            annotationName: ra.name,
            resolvedStereotype: parent.resolvedStereotype,
            isInherited: ra.isInherited || parent.isInherited,
          });
          changed = true;
          break;
        }
      }
    }
  }

  return resolved;
}

/**
 * Extracts class declarations, direct supertypes, class-level annotations, and `@Qualifier("...")` values
 * for transitive supertype & `@Inherited` propagation (#1438).
 */
export function extractClassMetaInfos(
  sources: Array<{ uri: vscode.Uri; content: string }>
): ClassMetaInfo[] {
  const out: ClassMetaInfo[] = [];

  for (const src of sources) {
    const lines = src.content.split(/\r?\n/);
    const pkgM = src.content.match(/^\s*package\s+([\w.]+)/m);
    const packageName = pkgM?.[1] ?? '';
    let pendingAnns: string[] = [];
    let pendingQuals: string[] = [];
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const code = raw.replace(/\/\/.*$/, '');
      const trimmed = code.trim();
      if (!trimmed) continue;

      if (braceDepth === 0 && trimmed.startsWith('@') && !trimmed.startsWith('@interface')) {
        for (const am of trimmed.matchAll(/@(?:[\w.]+\.)?([A-Za-z_]\w*)/g)) {
          pendingAnns.push(am[1]);
        }
        for (const qm of trimmed.matchAll(/@Qualifier\s*\(\s*(?:value\s*=\s*)?"([^"]+)"\s*\)/g)) {
          pendingQuals.push(qm[1]);
        }
      } else if (braceDepth === 0 && !trimmed.startsWith('package ') && !trimmed.startsWith('import ')) {
        const declM = trimmed.match(/\b(class|interface|object|record)\s+([A-Za-z_]\w*)/);
        if (declM && !trimmed.includes('@interface') && !/\bannotation\s+class\b/.test(trimmed)) {
          const kind = declM[1];
          const className = declM[2];
          const isAbstract = /\babstract\b/.test(trimmed.split(kind)[0]);
          const header = lines.slice(i, Math.min(lines.length, i + 4)).join(' ').split('{')[0] ?? '';

          const directSuperTypes: string[] = [];
          const extM = header.match(/\bextends\s+([\s\S]*?)(?=\bimplements\b|$)/);
          if (extM) {
            for (const t of extM[1].replace(/<[^>]*>/g, '').split(',')) {
              const clean = t.trim().split('.').pop();
              if (clean && /^[A-Za-z_]\w*$/.test(clean)) directSuperTypes.push(clean);
            }
          }
          const implM = header.match(/\bimplements\s+(.+)$/);
          if (implM) {
            for (const t of implM[1].replace(/<[^>]*>/g, '').split(',')) {
              const clean = t.trim().split('.').pop();
              if (clean && /^[A-Za-z_]\w*$/.test(clean)) directSuperTypes.push(clean);
            }
          }
          // Kotlin `: SuperClass(), SomeInterface`
          if (!extM && !implM && header.includes(':')) {
            const afterColon = header.slice(header.indexOf(':') + 1);
            for (const t of afterColon.replace(/<[^>]*>/g, '').replace(/\([^)]*\)/g, '').split(',')) {
              const clean = t.trim().split('.').pop();
              if (clean && /^[A-Za-z_]\w*$/.test(clean)) directSuperTypes.push(clean);
            }
          }

          out.push({
            className,
            packageName,
            fqn: packageName ? `${packageName}.${className}` : className,
            isAbstract,
            isInterface: kind === 'interface',
            annotations: [...pendingAnns],
            qualifiers: [...pendingQuals],
            directSuperTypes,
            uri: src.uri,
            line: i,
            col: Math.max(0, raw.indexOf(className)),
          });
          pendingAnns = [];
          pendingQuals = [];
        }
      }

      for (const ch of code) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      }
    }
  }

  return out;
}

/**
 * Enriches beans with:
 * 1. Beans discovered via custom Spring stereotype meta-annotations or `@Inherited` stereotypes on superclasses.
 * 2. Transitive `superTypes` (grandparent classes & interfaces).
 * 3. Direct + `@Inherited` `@Qualifier("...")` values from superclasses/interfaces.
 */
export function enrichBeansWithMetaAndInherited(
  baseBeans: SpringBeanDef[],
  sources: Array<{ uri: vscode.Uri; content: string }>
): SpringBeanDef[] {
  const customStereotypes = discoverCustomStereotypes(sources);
  const classInfos = extractClassMetaInfos(sources);
  const infoByName = new Map<string, ClassMetaInfo>();
  for (const ci of classInfos) infoByName.set(ci.className, ci);

  const collectTransitiveSupers = (className: string, visited = new Set<string>()): string[] => {
    if (visited.has(className)) return [];
    visited.add(className);
    const info = infoByName.get(className);
    if (!info) return [];
    const res: string[] = [];
    for (const s of info.directSuperTypes) {
      if (!res.includes(s)) res.push(s);
      for (const grand of collectTransitiveSupers(s, visited)) {
        if (!res.includes(grand)) res.push(grand);
      }
    }
    return res;
  };

  const collectInheritedQualifiers = (className: string): string[] => {
    const quals = new Set<string>();
    const self = infoByName.get(className);
    if (self) self.qualifiers.forEach((q) => quals.add(q));
    for (const sup of collectTransitiveSupers(className)) {
      const supInfo = infoByName.get(sup);
      if (supInfo) supInfo.qualifiers.forEach((q) => quals.add(q));
    }
    return [...quals];
  };

  const existingTypes = new Set(baseBeans.map((b) => `${b.fqn}#${b.beanName}`));
  const enriched: SpringBeanDef[] = baseBeans.map((b) => {
    const transSupers = collectTransitiveSupers(b.typeName);
    const mergedSupers = [...new Set([...b.superTypes, ...transSupers])];
    const mergedQuals = [...new Set([...(b.qualifiers ?? []), ...collectInheritedQualifiers(b.typeName)])];
    return {
      ...b,
      superTypes: mergedSupers,
      qualifiers: mergedQuals.length > 0 ? mergedQuals : undefined,
    };
  });

  // Synthesize beans for classes carrying custom stereotype meta-annotations or @Inherited stereotypes
  for (const ci of classInfos) {
    if (ci.isInterface || ci.isAbstract) continue;
    const beanName = ci.className[0].toLowerCase() + ci.className.slice(1);
    if (existingTypes.has(`${ci.fqn}#${beanName}`) || baseBeans.some((b) => b.typeName === ci.className)) {
      continue;
    }

    let matchedStereo: BeanStereotype | undefined;
    // Direct custom stereotype meta-annotation on class
    for (const ann of ci.annotations) {
      const custom = customStereotypes.get(ann);
      if (custom) {
        matchedStereo = custom.resolvedStereotype;
        break;
      }
    }
    // Inherited stereotype from superclass (when marked @Inherited)
    if (!matchedStereo) {
      for (const sup of collectTransitiveSupers(ci.className)) {
        const supInfo = infoByName.get(sup);
        if (!supInfo) continue;
        for (const ann of supInfo.annotations) {
          const custom = customStereotypes.get(ann);
          if (custom && custom.isInherited) {
            matchedStereo = custom.resolvedStereotype;
            break;
          }
        }
        if (matchedStereo) break;
      }
    }

    if (matchedStereo) {
      const mergedSupers = collectTransitiveSupers(ci.className);
      const mergedQuals = collectInheritedQualifiers(ci.className);
      enriched.push({
        beanName,
        typeName: ci.className,
        packageName: ci.packageName,
        fqn: ci.fqn,
        stereotype: matchedStereo,
        superTypes: mergedSupers,
        qualifiers: mergedQuals.length > 0 ? mergedQuals : undefined,
        uri: ci.uri,
        line: ci.line,
        col: ci.col,
      });
    }
  }

  return enriched;
}

export function readSourceContentsForUris(uris: vscode.Uri[]): Array<{ uri: vscode.Uri; content: string }> {
  const out: Array<{ uri: vscode.Uri; content: string }> = [];
  for (const uri of uris) {
    try {
      out.push({ uri, content: fs.readFileSync(uri.fsPath, 'utf8') });
    } catch {
      // ignore unreadable
    }
  }
  return out;
}
