/**
 * Pure multi-project / multi-module workspace scoping helpers.
 * Enables app-specific views across Bean Graph, Endpoints, Spring Magic,
 * Dependencies, Live Actuator, and JVM Inspector in multi-project workspaces.
 */

export interface WorkspaceProjectModule {
  name: string;
  dir: string;
  appClass?: string;
  appName?: string;
  port?: string;
}

function normalizeDir(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Returns true if `fsPath` belongs to `activeModuleDir` (or if no module filter is active).
 * Uses path-segment boundary matching so `/ws/app2` never matches `/ws/app`.
 */
export function isPathInModule(
  fsPath: string | undefined,
  activeModuleDir: string | undefined
): boolean {
  if (!activeModuleDir) return true;
  if (!fsPath) return false;
  const normMod = normalizeDir(activeModuleDir);
  if (!normMod) return true;
  const normPath = normalizeDir(fsPath);
  return normPath === normMod || normPath.startsWith(normMod + '/');
}

/**
 * Filters build files (`pom.xml`, `build.gradle*`) to the active module when one is selected,
 * keeping parent aggregator builds only if the selected module has no build file of its own.
 */
export function selectModuleScopedBuildFiles<T extends { uri: { fsPath: string } }>(
  allBuilds: T[],
  activeModuleDir: string | undefined
): T[] {
  if (!activeModuleDir) return allBuilds;
  const direct = allBuilds.filter((b) => isPathInModule(b.uri.fsPath, activeModuleDir));
  if (direct.length > 0) return direct;
  // Fall back to nearest ancestor build file (e.g., parent POM / root Gradle build)
  const normMod = normalizeDir(activeModuleDir);
  const ancestors = allBuilds
    .filter((b) => {
      const bDir = normalizeDir(b.uri.fsPath).replace(/\/[^/]+$/, '');
      return bDir.length > 0 && normMod.startsWith(bDir + '/');
    })
    .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length);
  return ancestors.length > 0 ? [ancestors[0]] : [];
}

/**
 * Builds the sorted list of selectable project/service modules in a workspace,
 * omitting redundant parent aggregator directories that contain no `@SpringBootApplication`
 * when child sub-modules already exist.
 */
export function buildAvailableProjectModules(
  apps: Array<{ moduleDir?: string; moduleName?: string; className: string }>,
  builds: Array<{ dir: string; moduleName?: string }>,
  resolveModuleMeta: (dir: string) => { appName?: string; port?: string }
): WorkspaceProjectModule[] {
  const map = new Map<string, WorkspaceProjectModule>();
  const appDirs = new Set<string>();

  for (const app of apps) {
    if (!app.moduleDir) continue;
    const norm = normalizeDir(app.moduleDir);
    appDirs.add(norm);
    const meta = resolveModuleMeta(app.moduleDir);
    const baseName = norm.split('/').pop() || app.moduleDir;
    map.set(norm, {
      name: app.moduleName || meta.appName || baseName,
      dir: app.moduleDir,
      appClass: app.className,
      appName: meta.appName,
      port: meta.port,
    });
  }

  for (const b of builds) {
    const norm = normalizeDir(b.dir);
    if (map.has(norm)) continue;
    const meta = resolveModuleMeta(b.dir);
    const baseName = norm.split('/').pop() || b.dir;
    map.set(norm, {
      name: b.moduleName || meta.appName || baseName,
      dir: b.dir,
      appName: meta.appName,
      port: meta.port,
    });
  }

  // Filter out pure aggregator parent dirs (no @SpringBootApplication) that strictly enclose child modules
  const entries = [...map.entries()];
  const filtered = entries.filter(([norm]) => {
    if (appDirs.has(norm)) return true;
    const hasChild = entries.some(([otherNorm]) => otherNorm !== norm && otherNorm.startsWith(norm + '/'));
    return !hasChild;
  });

  return filtered
    .map(([, mod]) => mod)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Matches a discovered workspace JVM (via its working directory or launch command)
 * to the most specific project/service module in a multi-project workspace.
 */
export function matchJvmToModule(
  jvm: { cwd?: string; cmd?: string },
  modules: WorkspaceProjectModule[]
): WorkspaceProjectModule | undefined {
  if (modules.length === 0) return undefined;

  if (jvm.cwd) {
    const byCwd = modules
      .filter((m) => isPathInModule(jvm.cwd, m.dir))
      .sort((a, b) => b.dir.length - a.dir.length);
    if (byCwd.length > 0) return byCwd[0];
  }

  const cmdLower = (jvm.cmd || '').toLowerCase();
  if (cmdLower) {
    const byClass = modules.find((m) => m.appClass && cmdLower.includes(m.appClass.toLowerCase()));
    if (byClass) return byClass;
    const byName = modules.find(
      (m) =>
        (m.appName && m.appName.length >= 3 && cmdLower.includes(m.appName.toLowerCase())) ||
        (m.name.length >= 3 && cmdLower.includes(m.name.toLowerCase()))
    );
    if (byName) return byName;
  }

  return undefined;
}

