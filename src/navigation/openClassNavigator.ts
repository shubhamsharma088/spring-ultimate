import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { AutoCreatedBeanDef } from '../index/autoBeansCatalog';

function normalizeFqn(raw: string): string {
  return raw
    .replace(/\$\$SpringCGLIB\$\$.*$/, '')
    .replace(/\$\$EnhancerBySpringCGLIB\$\$.*$/, '')
    .replace(/\$Proxy\d+.*$/, '')
    .trim();
}

function isDefinitionLocation(loc: vscode.Location | vscode.LocationLink): { uri: vscode.Uri; range: vscode.Range } {
  if ('targetUri' in loc) {
    return { uri: loc.targetUri, range: loc.targetSelectionRange ?? loc.targetRange };
  }
  return { uri: loc.uri, range: loc.range };
}

function scoreSymbolMatch(sym: vscode.SymbolInformation, cleanFqn: string, outerType: string, innerType?: string): number {
  const fqnPkg = cleanFqn.includes('.') ? cleanFqn.slice(0, cleanFqn.lastIndexOf('.')) : '';
  const pkgPath = fqnPkg.replace(/\./g, '/');
  const uriPath = (sym.location.uri.path || sym.location.uri.toString()).replace(/\\/g, '/');
  const container = sym.containerName || '';
  const fullContainer = container ? `${container}.${sym.name}` : sym.name;

  if (fullContainer === cleanFqn || fullContainer === cleanFqn.replace('$', '.')) return 100;
  if (innerType && sym.name === innerType && (container.endsWith(outerType) || uriPath.includes(`/${outerType}`))) {
    return 95;
  }
  if (sym.name === outerType && pkgPath && uriPath.includes(pkgPath)) return 90;
  if (sym.name === outerType && container && fqnPkg && container.includes(fqnPkg)) return 88;
  if (sym.name === outerType && sym.location.uri.scheme === 'jdt') return 75;
  if (sym.name === outerType) return 60;
  return 0;
}

async function openLocation(uri: vscode.Uri, range: vscode.Range): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  editor.selection = new vscode.Selection(range.start, range.start);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
}

/**
 * Navigates to the actual compiled/source Java class for an auto-created (or framework) Spring bean:
 * 1. Checks workspace beans first in case the user overrode/defined it locally.
 * 2. Uses JDT LS `executeDefinitionProvider` on a workspace injection point (exact `jdt://` target).
 * 3. Uses `executeWorkspaceSymbolProvider` to resolve the class directly from Maven/Gradle dependency JARs (`jdt://`).
 * 4. Falls back cleanly to the auto-configuration class, first workspace consumer, or starter dependency in `pom.xml`.
 */
export async function openActualBeanClass(
  index: SpringIndex,
  fqnRaw: string,
  typeName?: string,
  autoBean?: AutoCreatedBeanDef
): Promise<boolean> {
  const cleanFqn = normalizeFqn(fqnRaw || autoBean?.fqn || typeName || '');
  const rawSimple = (typeName || cleanFqn.split('.').pop() || cleanFqn).trim();
  const [outerType, innerType] = rawSimple.includes('$')
    ? rawSimple.split('$')
    : rawSimple.includes('.')
      ? rawSimple.split('.')
      : [rawSimple, undefined];

  // 1. If a workspace bean matches this exact FQN, jump directly to its source
  const localBean = index
    .getBeans()
    .find((b) => b.fqn === cleanFqn || (cleanFqn === rawSimple && b.typeName === outerType));
  if (localBean) {
    await openLocation(localBean.uri, new vscode.Range(localBean.line, localBean.col, localBean.line, localBean.col));
    return true;
  }

  // 2. If injected in workspace code, ask JDT LS / Kotlin LSP for the exact definition at that injection token
  const resolvedAuto =
    autoBean ??
    index
      .getAutoCreatedBeans()
      .find((ab) => normalizeFqn(ab.fqn) === cleanFqn || ab.typeName === rawSimple);

  if (resolvedAuto) {
    const consumers = index.getConsumersOfAutoBean(resolvedAuto);
    for (const c of consumers.slice(0, 3)) {
      try {
        const defs = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
          'vscode.executeDefinitionProvider',
          c.uri,
          new vscode.Position(c.line, c.startCol)
        );
        if (defs && defs.length > 0) {
          const picked =
            defs.map(isDefinitionLocation).find((d) => d.uri.toString() !== c.uri.toString()) ??
            isDefinitionLocation(defs[0]);
          if (picked.uri.toString() !== c.uri.toString()) {
            await openLocation(picked.uri, picked.range);
            return true;
          }
        }
      } catch {
        // continue to workspace symbol search
      }
    }
  }

  // 3. Query VS Code Workspace Symbol Provider (JDT LS indexes dependency JAR classes via jdt://)
  const queries = [innerType || outerType, outerType].filter(
    (q, idx, arr): q is string => Boolean(q) && arr.indexOf(q) === idx
  );
  for (const query of queries) {
    try {
      const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        'vscode.executeWorkspaceSymbolProvider',
        query
      );
      if (symbols && symbols.length > 0) {
        const ranked = symbols
          .map((sym) => ({ sym, score: scoreSymbolMatch(sym, cleanFqn, outerType, innerType) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score);
        if (ranked.length > 0) {
          const best = ranked[0].sym;
          await openLocation(best.location.uri, best.location.range);
          return true;
        }
      }
    } catch {
      // ignore if language server unavailable
    }
  }

  // 3b. Try resolving the Spring Boot AutoConfiguration class itself (e.g. JacksonAutoConfiguration)
  if (resolvedAuto?.autoConfigClass && !resolvedAuto.autoConfigClass.includes('.')) {
    try {
      const acSymbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        'vscode.executeWorkspaceSymbolProvider',
        resolvedAuto.autoConfigClass
      );
      const exactAc = acSymbols?.find((s) => s.name === resolvedAuto.autoConfigClass);
      if (exactAc) {
        await openLocation(exactAc.location.uri, exactAc.location.range);
        return true;
      }
    } catch {
      // ignore
    }
  }

  // 4. Graceful fallback when Java Language Server isn't active/indexed yet
  if (resolvedAuto) {
    const consumers = index.getConsumersOfAutoBean(resolvedAuto);
    if (consumers.length > 0) {
      await openLocation(
        consumers[0].uri,
        new vscode.Range(consumers[0].line, consumers[0].startCol, consumers[0].line, consumers[0].startCol)
      );
      vscode.window.setStatusBarMessage(
        `Spring Ultimate: Jumped to workspace usage of ${rawSimple} (Java LS did not expose JAR class yet)`,
        4500
      );
      return true;
    }
    if (resolvedAuto.configUri) {
      await openLocation(
        vscode.Uri.parse(resolvedAuto.configUri),
        new vscode.Range(resolvedAuto.configLine ?? 0, 0, resolvedAuto.configLine ?? 0, 0)
      );
      vscode.window.setStatusBarMessage(
        `Spring Ultimate: Opened starter dependency for ${cleanFqn} (install/wait for Java LS to open JAR class)`,
        4500
      );
      return true;
    }
  }

  vscode.window.showInformationMessage(
    `Could not locate class '${cleanFqn}' in Java Language Server classpath yet. Wait for Java indexing to finish or check your dependencies.`
  );
  return false;
}
