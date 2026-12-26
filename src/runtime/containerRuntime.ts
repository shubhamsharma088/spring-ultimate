import * as fs from 'fs';
import * as path from 'path';

export type OciRuntimeId =
  | 'podman'
  | 'nerdctl'
  | 'finch'
  | 'docker'
  | 'podman-compose'
  | 'docker-compose';

export interface OciComposeRuntime {
  id: OciRuntimeId;
  /** CNCF/OCI friendly display label (e.g. "Podman (OCI)", "nerdctl / containerd", "Docker (OCI)"). */
  displayName: string;
  /** Executable name to invoke (e.g. "podman", "nerdctl", "finch", "docker"). */
  bin: string;
  /** Subcommand prefix before `-f <file>` (e.g. ["compose"] or []). */
  composePrefix: string[];
}

/**
 * Matches port-forwarding / rootless networking helper processes used by CNCF/OCI container
 * runtimes (Podman, containerd/nerdctl, Finch, Colima, OrbStack, Lima, Rancher Desktop, Docker).
 */
export const OCI_CONTAINER_PROXY_PATTERN =
  /docker|com\.docker|podman|gvproxy|conmon|rootlessport|pasta|slirp4netns|containerd|nerdctl|finch|colima|orbstack|lima|rancher|vpnkit|ssh/i;

const RUNTIME_CATALOG: Record<OciRuntimeId, OciComposeRuntime> = {
  podman: {
    id: 'podman',
    displayName: 'Podman (OCI)',
    bin: 'podman',
    composePrefix: ['compose'],
  },
  nerdctl: {
    id: 'nerdctl',
    displayName: 'nerdctl / containerd (CNCF)',
    bin: 'nerdctl',
    composePrefix: ['compose'],
  },
  finch: {
    id: 'finch',
    displayName: 'Finch / containerd (OCI)',
    bin: 'finch',
    composePrefix: ['compose'],
  },
  docker: {
    id: 'docker',
    displayName: 'Docker (OCI)',
    bin: 'docker',
    composePrefix: ['compose'],
  },
  'podman-compose': {
    id: 'podman-compose',
    displayName: 'podman-compose (OCI)',
    bin: 'podman-compose',
    composePrefix: [],
  },
  'docker-compose': {
    id: 'docker-compose',
    displayName: 'docker-compose (OCI)',
    bin: 'docker-compose',
    composePrefix: [],
  },
};

const PROBE_ORDER: OciRuntimeId[] = [
  'podman',
  'nerdctl',
  'finch',
  'docker',
  'podman-compose',
  'docker-compose',
];

function isExecutableOnPath(bin: string, env: NodeJS.ProcessEnv): boolean {
  const pathVal = env.PATH || env.Path || '';
  const extraDirs =
    process.platform === 'win32'
      ? []
      : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/opt/podman/bin'];
  const dirs = [...pathVal.split(path.delimiter).filter(Boolean), ...extraDirs];
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${bin}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return true;
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }
  return false;
}

/**
 * Resolves the available OCI-compliant Compose CLI on the developer's machine
 * (Podman, nerdctl/containerd, Finch, Docker, podman-compose, or docker-compose).
 * Honors `CONTAINER_RUNTIME` or `OCI_RUNTIME` environment overrides when set.
 */
export function resolveOciComposeRuntime(opts?: {
  env?: NodeJS.ProcessEnv;
  hasBinary?: (bin: string) => boolean;
}): OciComposeRuntime {
  const env = opts?.env ?? process.env;
  const hasBinary = opts?.hasBinary ?? ((bin: string) => isExecutableOnPath(bin, env));

  const override = (env.CONTAINER_RUNTIME || env.OCI_RUNTIME || '').trim().toLowerCase() as OciRuntimeId;
  if (override && override in RUNTIME_CATALOG) {
    return RUNTIME_CATALOG[override];
  }

  for (const id of PROBE_ORDER) {
    const rt = RUNTIME_CATALOG[id];
    if (hasBinary(rt.bin)) {
      return rt;
    }
  }

  // Fallback when no OCI runtime CLI is discoverable on PATH
  return RUNTIME_CATALOG.docker;
}

export function buildOciComposeSpawnArgs(
  runtime: OciComposeRuntime,
  composeFileName: string,
  subArgs: string[]
): { bin: string; args: string[] } {
  return {
    bin: runtime.bin,
    args: [...runtime.composePrefix, '-f', composeFileName, ...subArgs],
  };
}

export function buildOciComposeShellCommand(
  runtime: OciComposeRuntime,
  composeFileName: string,
  subArgs: string[]
): string {
  const { bin, args } = buildOciComposeSpawnArgs(runtime, composeFileName, subArgs);
  const formatted = args.map((a) => (a === composeFileName || /\s/.test(a) ? `"${a}"` : a));
  return `${bin} ${formatted.join(' ')}`;
}
