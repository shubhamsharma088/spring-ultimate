import javaLibData from './data/javaLibCatalog.json';

export type LibCategory =
  | 'spring-web'
  | 'spring-core'
  | 'data-connector'
  | 'messaging'
  | 'resilience-http'
  | 'observability'
  | 'serialization-util'
  | 'cloud-connector'
  | 'testing';

export interface JavaLibProfile {
  id: string;
  name: string;
  emoji: string;
  nickname: string;
  category: LibCategory;
  categoryLabel: string;
  color: string;
  protocol?: string;
  matchArtifacts: string[];
  matchGroups?: string[];
  packagePrefixes: string[];
  tagline: string;
  underTheHood: string;
  pullsIn?: string[];
  springAutoConfig?: string[];
  configPrefixes?: string[];
  dockerHints?: string[];
  gotchas: string[];
  commonExceptions?: string[];
}

export interface ExceptionDetectiveProfile {
  id: string;
  matchClasses: string[];
  emoji: string;
  title: string;
  severity: 'critical' | 'high' | 'medium';
  plainEnglish: string;
  likelyCauses: string[];
  howToFix: string[];
  relatedLibIds: string[];
}

export interface SampleStackTrace {
  id: string;
  label: string;
  emoji: string;
  summary: string;
  raw: string;
}

export const LIB_CATEGORY_META: Record<LibCategory, { label: string; emoji: string; color: string }> = {
  'spring-web': { label: 'Spring Web & Security', emoji: '🌱', color: '#6ea178' },
  'spring-core': { label: 'Spring Core, AOP & Cloud', emoji: '🪄', color: '#6c96bd' },
  'data-connector': { label: 'Databases & Connectors', emoji: '🗄️', color: '#9986b5' },
  messaging: { label: 'Messaging & Streaming', emoji: '📨', color: '#5f9e9e' },
  'resilience-http': { label: 'Resilience & HTTP Clients', emoji: '🛡️', color: '#c79a5e' },
  observability: { label: 'Observability & Logging', emoji: '🔭', color: '#5c9c90' },
  'serialization-util': { label: 'JSON, Mapping & Utils', emoji: '🧩', color: '#867fb3' },
  'cloud-connector': { label: 'Cloud & External APIs', emoji: '☁️', color: '#6b9db8' },
  testing: { label: 'Testing & Containers', emoji: '🧪', color: '#b37d92' },
};

const catalogBundle = javaLibData as {
  libs: JavaLibProfile[];
  exceptionDetectives: ExceptionDetectiveProfile[];
  sampleStackTraces: SampleStackTrace[];
};

export const JAVA_SPRING_LIB_CATALOG: JavaLibProfile[] = catalogBundle.libs;
export const EXCEPTION_DETECTIVE_CATALOG: ExceptionDetectiveProfile[] = catalogBundle.exceptionDetectives;
export const SAMPLE_STACK_TRACES: SampleStackTrace[] = catalogBundle.sampleStackTraces;

export function matchCatalogForDependency(groupId: string, artifactId: string): JavaLibProfile | undefined {
  const g = groupId.toLowerCase().trim();
  const a = artifactId.toLowerCase().trim();

  // 1. Exact artifact match
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchArtifacts.some((m) => m.toLowerCase() === a)) {
      return lib;
    }
  }
  // 2. Artifact prefix / substring match (e.g. spring-ai-*, ojdbc11, resilience4j-*)
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchArtifacts.some((m) => a.startsWith(m.toLowerCase()) || a.includes(m.toLowerCase()))) {
      return lib;
    }
  }
  // 3. Group match
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchGroups?.some((mg) => g === mg.toLowerCase() || g.startsWith(mg.toLowerCase() + '.'))) {
      return lib;
    }
  }
  return undefined;
}

export function matchCatalogForPackage(fqn: string): JavaLibProfile | undefined {
  if (!fqn) return undefined;
  let best: JavaLibProfile | undefined;
  let bestLen = 0;
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    for (const prefix of lib.packagePrefixes) {
      if (fqn.startsWith(prefix) && prefix.length > bestLen) {
        best = lib;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

export function matchExceptionDetective(exceptionClass: string): ExceptionDetectiveProfile | undefined {
  if (!exceptionClass) return undefined;
  const cleaned = exceptionClass.trim();
  const simple = cleaned.split('.').pop() || cleaned;
  for (const prof of EXCEPTION_DETECTIVE_CATALOG) {
    if (prof.matchClasses.some((m) => m === cleaned || m === simple || cleaned.endsWith('.' + m))) {
      return prof;
    }
  }
  return undefined;
}
