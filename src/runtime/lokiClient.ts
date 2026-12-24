import { SpringIndex } from '../index/springIndex';
import { logger } from '../utils/logger';

export interface ReachableLokiTarget {
  base: string;
  query: string;
}

/**
 * Probes for a workspace-configured Loki instance (from application properties or docker-compose)
 * and verifies `/ready` with a tight timeout. Always scopes LogQL strictly to `spring.application.name`.
 */
export async function probeReachableLoki(
  index: SpringIndex
): Promise<ReachableLokiTarget | undefined> {
  const lokiProp = index.getLeafProperties().find((p) => /loki.*url/i.test(p.key));
  const lokiCompose = index
    .getComposeFiles()
    .flatMap((cf) => cf.services)
    .find((s) => /loki/i.test(s.name) || /loki/i.test(s.image ?? ''));
  const lokiRaw =
    (lokiProp ? index.resolveProperty(lokiProp.key) : undefined) ||
    (lokiCompose ? `http://localhost:${lokiCompose.hostPorts[0] || 3100}` : '');
  if (!lokiRaw) return undefined;

  // Never fall back to wildcard {app=~".+"} which pulls logs from other apps!
  const appName = index.resolveProperty('spring.application.name') || '';
  if (!appName) return undefined;

  const base = lokiRaw.replace(/\/loki\/api\/v1\/push.*$/, '').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await fetch(`${base}/ready`, { signal: ctrl.signal });
    if (!res.ok) return undefined;
    return { base, query: `{app="${appName}"}` };
  } catch (err) {
    logger.debug('lokiClient', `Loki probe failed at ${base}`, err);
    return undefined;
  } finally {
    clearTimeout(t);
  }
}
