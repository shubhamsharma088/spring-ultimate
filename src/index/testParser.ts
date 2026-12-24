import type * as vscode from 'vscode';

export type SpringTestSliceKind =
  | 'SpringBootTest'
  | 'WebMvcTest'
  | 'WebFluxTest'
  | 'DataJpaTest'
  | 'JdbcTest'
  | 'JsonTest'
  | 'GraphQlTest'
  | 'UnitTest';

export interface SpringTestSuiteDef {
  className: string;
  sliceKind: SpringTestSliceKind;
  profiles: string[];
  mockBeans: string[];
  hasDirtiesContext: boolean;
  dirtiesContextLine?: number;
  containers: string[];
  hasServiceConnection: boolean;
  testMethods: Array<{ name: string; line: number }>;
  contextSignature: string;
  uri: vscode.Uri;
  line: number;
}

export interface TestContextAudit {
  suites: SpringTestSuiteDef[];
  contextGroups: Array<{
    signature: string;
    sliceKind: SpringTestSliceKind;
    suites: string[];
    thrashingRisk: boolean;
  }>;
  estimatedContextBoots: number;
  dirtiesContextCount: number;
  testcontainersCount: number;
  recommendations: string[];
}

const SLICE_ANNS: SpringTestSliceKind[] = [
  'SpringBootTest',
  'WebMvcTest',
  'WebFluxTest',
  'DataJpaTest',
  'JdbcTest',
  'JsonTest',
  'GraphQlTest',
];

function extractStrings(input: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) out.push(m[1]);
  return out;
}

export function isTestSourcePath(fsPath: string): boolean {
  const norm = fsPath.replace(/\\/g, '/');
  return norm.includes('/src/test/') || /(?:Test|Tests|IT|Spec)\.(java|kt)$/.test(norm);
}

export function parseSpringTestFile(uri: vscode.Uri, content: string): SpringTestSuiteDef | undefined {
  if (!isTestSourcePath(uri.fsPath)) return undefined;
  const hasAnyTestSignal =
    /@(?:Test|ParameterizedTest|RepeatedTest|SpringBootTest|WebMvcTest|WebFluxTest|DataJpaTest|JdbcTest|JsonTest|GraphQlTest)\b/.test(
      content
    );
  if (!hasAnyTestSignal) return undefined;

  const lines = content.split(/\r?\n/);
  let className = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'TestClass';
  let classLine = 0;
  let sliceKind: SpringTestSliceKind = 'UnitTest';
  let sliceArgKey = '';
  const profiles: string[] = [];
  const mockBeans: string[] = [];
  let hasDirtiesContext = false;
  let dirtiesContextLine: number | undefined;
  const containers: string[] = [];
  let hasServiceConnection = false;
  const testMethods: Array<{ name: string; line: number }> = [];
  let pendingTestAnn = false;
  let pendingContainer = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    if (!trimmed) continue;

    for (const s of SLICE_ANNS) {
      const m = trimmed.match(new RegExp(`@${s}(?:\\s*\\(([^)]*)\\))?`));
      if (m) {
        sliceKind = s;
        sliceArgKey = (m[1] ?? '').replace(/\s+/g, '');
      }
    }

    const apM = trimmed.match(/@ActiveProfiles\s*\(([^)]+)\)/);
    if (apM) {
      profiles.push(...extractStrings(apM[1]));
    }

    if (/@DirtiesContext\b/.test(trimmed)) {
      hasDirtiesContext = true;
      dirtiesContextLine = i;
    }

    if (/@(?:MockitoBean|MockBean|MockitoSpyBean|SpyBean)\b/.test(trimmed)) {
      const next = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
      const fieldM = next.match(/\b(?:private|protected|public|lateinit\s+var|var|val)?\s*([\w.<>]+)\s+(\w+)\s*[;=]?/);
      mockBeans.push(fieldM?.[1]?.replace(/<.*>/, '') || `mock@${i + 1}`);
    }

    if (/@Container\b/.test(trimmed)) {
      pendingContainer = true;
    }
    if (/@ServiceConnection\b/.test(trimmed)) {
      hasServiceConnection = true;
    }
    if (pendingContainer && !trimmed.startsWith('@')) {
      const cM = trimmed.match(/\b(PostgreSQLContainer|MySQLContainer|MariaDBContainer|MongoDBContainer|KafkaContainer|RabbitMQContainer|GenericContainer|RedisContainer|ElasticsearchContainer)\b/);
      if (cM) {
        containers.push(cM[1]);
        pendingContainer = false;
      }
    }

    const clsM = trimmed.match(/\bclass\s+(\w+)/);
    if (clsM && classLine === 0 && !trimmed.startsWith('import ')) {
      className = clsM[1];
      classLine = i;
    }

    if (/@(?:Test|ParameterizedTest|RepeatedTest)\b/.test(trimmed)) {
      pendingTestAnn = true;
      continue;
    }
    if (pendingTestAnn && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const mM = trimmed.match(/\b(?:fun\s+|void\s+|[\w<>]+\s+)(\w+)\s*\(/);
      if (mM) {
        testMethods.push({ name: mM[1], line: i });
        pendingTestAnn = false;
      }
    }
  }

  const contextSignature =
    sliceKind === 'UnitTest'
      ? 'NO_SPRING_CONTEXT'
      : [
          sliceKind,
          sliceArgKey || 'default',
          `profiles=[${[...new Set(profiles)].sort().join(',')}]`,
          `mocks=[${[...new Set(mockBeans)].sort().join(',')}]`,
          hasDirtiesContext ? `DIRTY:${className}` : '',
        ]
          .filter(Boolean)
          .join(' | ');

  return {
    className,
    sliceKind,
    profiles: [...new Set(profiles)],
    mockBeans: [...new Set(mockBeans)],
    hasDirtiesContext,
    dirtiesContextLine,
    containers: [...new Set(containers)],
    hasServiceConnection,
    testMethods,
    contextSignature,
    uri,
    line: classLine,
  };
}

export function computeTestContextAudit(suites: SpringTestSuiteDef[]): TestContextAudit {
  const springSuites = suites.filter((s) => s.sliceKind !== 'UnitTest');
  const groupsMap = new Map<string, { sliceKind: SpringTestSliceKind; suites: string[]; dirty: boolean }>();

  for (const s of springSuites) {
    const g = groupsMap.get(s.contextSignature) ?? {
      sliceKind: s.sliceKind,
      suites: [],
      dirty: s.hasDirtiesContext,
    };
    g.suites.push(s.className);
    groupsMap.set(s.contextSignature, g);
  }

  const contextGroups = [...groupsMap.entries()].map(([signature, g]) => ({
    signature,
    sliceKind: g.sliceKind,
    suites: g.suites,
    thrashingRisk: g.dirty || (g.suites.length === 1 && signature.includes('mocks=[') && !signature.includes('mocks=[]')),
  }));

  const dirtiesContextCount = springSuites.filter((s) => s.hasDirtiesContext).length;
  const testcontainersCount = suites.filter((s) => s.containers.length > 0 || s.hasServiceConnection).length;
  const recommendations: string[] = [];

  if (dirtiesContextCount > 0) {
    recommendations.push(
      `${dirtiesContextCount} test class(es) use @DirtiesContext, forcing Spring to destroy & reboot the ApplicationContext. Prefer transactional rollbacks or DB cleanup instead.`
    );
  }
  const uniqueMockGroups = contextGroups.filter((g) => g.thrashingRisk && !g.signature.includes('DIRTY:')).length;
  if (uniqueMockGroups >= 3) {
    recommendations.push(
      `${uniqueMockGroups} distinct @MockitoBean/@MockBean configurations create separate cached Spring contexts. Consolidate shared test mocks in a base test class to speed up builds.`
    );
  }
  if (testcontainersCount > 0 && suites.some((s) => s.containers.length > 0 && !s.hasServiceConnection)) {
    recommendations.push(
      'Spring Boot 3.1+ supports @ServiceConnection on Testcontainers @Container fields to eliminate manual @DynamicPropertySource boilerplate.'
    );
  }

  return {
    suites,
    contextGroups,
    estimatedContextBoots: contextGroups.length,
    dirtiesContextCount,
    testcontainersCount,
    recommendations,
  };
}
