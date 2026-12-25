/**
 * Pure cross-profile Spring configuration diff & hardcoded secret detector.
 * Compares `default` / `dev` / `staging` / `prod` property definitions to surface
 * missing keys, differing values, and literal (non-`${ENV}`) credentials.
 */

export interface ProfilePropInput {
  key: string;
  rawValue: string;
  profile: string;
  fileName: string;
  uri: string;
  line: number;
}

export interface ProfileDiffRow {
  key: string;
  status: 'missing-in-profile' | 'differs' | 'same';
  valuesByProfile: Record<string, string | undefined>;
  missingProfiles: string[];
  sensitive: boolean;
  hardcodedSecretProfiles: string[];
}

export interface ProfileDiffReport {
  profiles: string[];
  rows: ProfileDiffRow[];
  missingCount: number;
  differsCount: number;
  hardcodedSecretCount: number;
}

const SECRET_KEY_RE =
  /(?:password|passwd|secret|api[_.-]?key|private[_.-]?key|access[_.-]?key|client[_.-]?secret|jwt|token)/i;

function isPlaceholderOrEmpty(val: string): boolean {
  const t = val.trim();
  if (!t || t === '""' || t === "''") return true;
  if (/\$\{[^}]+\}/.test(t)) return true;
  if (/^(?:changeme|placeholder|todo|dummy|test|example|none|null|false|true)$/i.test(t)) return true;
  return false;
}

/**
 * Computes a deterministic cross-profile configuration diff across all Spring profiles.
 */
export function buildProfileConfigDiff(defs: ProfilePropInput[]): ProfileDiffReport {
  const profileSet = new Set<string>();
  const keyMap = new Map<string, Map<string, string>>();

  for (const d of defs) {
    if (!d.key || d.rawValue === '') continue;
    const prof = d.profile || 'default';
    profileSet.add(prof);
    const byProf = keyMap.get(d.key) ?? new Map<string, string>();
    byProf.set(prof, d.rawValue);
    keyMap.set(d.key, byProf);
  }

  const profiles = [...profileSet].sort((a, b) => {
    if (a === 'default') return -1;
    if (b === 'default') return 1;
    return a.localeCompare(b);
  });

  const nonDefaultProfiles = profiles.filter((p) => p !== 'default');
  const rows: ProfileDiffRow[] = [];
  let missingCount = 0;
  let differsCount = 0;
  let hardcodedSecretCount = 0;

  for (const [key, byProf] of keyMap.entries()) {
    const sensitive = SECRET_KEY_RE.test(key);
    const valuesByProfile: Record<string, string | undefined> = {};
    const hardcodedSecretProfiles: string[] = [];

    for (const p of profiles) {
      const raw = byProf.get(p);
      if (raw !== undefined) {
        if (sensitive && !isPlaceholderOrEmpty(raw)) {
          hardcodedSecretProfiles.push(p);
          valuesByProfile[p] = '•••••••• (literal!)';
        } else {
          valuesByProfile[p] = sensitive ? raw : raw;
        }
      } else {
        valuesByProfile[p] = undefined;
      }
    }

    // A key is "missing in a profile" if it is NOT in `default` and exists in some non-default profiles but not others
    const missingProfiles: string[] = [];
    if (!byProf.has('default') && nonDefaultProfiles.length >= 2) {
      for (const p of nonDefaultProfiles) {
        if (!byProf.has(p)) missingProfiles.push(p);
      }
    }

    const distinctVals = new Set([...byProf.values()]);
    let status: ProfileDiffRow['status'] = 'same';
    if (missingProfiles.length > 0) {
      status = 'missing-in-profile';
      missingCount++;
    } else if (distinctVals.size > 1) {
      status = 'differs';
      differsCount++;
    }

    if (hardcodedSecretProfiles.length > 0) hardcodedSecretCount++;

    rows.push({
      key,
      status,
      valuesByProfile,
      missingProfiles,
      sensitive,
      hardcodedSecretProfiles,
    });
  }

  // Sort highest-signal first: hardcoded secrets -> missing -> differs -> same
  const rank = (r: ProfileDiffRow): number => {
    if (r.hardcodedSecretProfiles.length > 0) return 0;
    if (r.status === 'missing-in-profile') return 1;
    if (r.status === 'differs') return 2;
    return 3;
  };
  rows.sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));

  return { profiles, rows, missingCount, differsCount, hardcodedSecretCount };
}
