import type * as vscode from 'vscode';

export interface BeanConditionDef {
  kind:
    | 'Profile'
    | 'ConditionalOnProperty'
    | 'ConditionalOnBean'
    | 'ConditionalOnMissingBean'
    | 'ConditionalOnClass'
    | 'ConditionalOnExpression'
    | 'Conditional';
  targetClass: string;
  targetMember?: string;
  expression: string;
  propertyName?: string;
  havingValue?: string;
  matchIfMissing?: boolean;
  profiles?: string[];
  uri: vscode.Uri;
  line: number;
}

export interface SecurityRuleDef {
  kind: 'httpMatcher' | 'methodAuth' | 'filterChain';
  pattern: string;
  access: string;
  enclosingClass: string;
  isReactive?: boolean;
  uri: vscode.Uri;
  line: number;
}

export interface JpaRelationDef {
  relation: 'OneToMany' | 'ManyToOne' | 'OneToOne' | 'ManyToMany';
  fetchType: 'EAGER' | 'LAZY';
  isDefaultFetch: boolean;
  targetType: string;
  fieldName: string;
  line: number;
}

export type DataStoreKind = 'jpa' | 'mongo' | 'redis' | 'jdbc-r2dbc';

export interface JpaEntityDef {
  entityName: string;
  storeKind: DataStoreKind;
  tableName?: string;
  relations: JpaRelationDef[];
  uri: vscode.Uri;
  line: number;
}

export interface JpaQueryDef {
  kind: 'Query' | 'EntityGraph' | 'Modifying';
  detail: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface DerivedQueryDef {
  repositoryName: string;
  methodName: string;
  breakdown: string;
  uri: vscode.Uri;
  line: number;
}

export interface CacheOpDef {
  kind: 'EnableCaching' | 'Cacheable' | 'CachePut' | 'CacheEvict' | 'Caching' | 'CacheManager';
  cacheNames: string[];
  spelKey?: string;
  enclosingClass: string;
  memberName?: string;
  uri: vscode.Uri;
  line: number;
}

export interface DeepTxWarning {
  kind: 'privateOrFinalAop' | 'checkedException' | 'ioInsideTx';
  annotation: string;
  enclosingClass: string;
  methodName: string;
  detail: string;
  uri: vscode.Uri;
  line: number;
}

export interface ApplicationModuleDef {
  moduleName: string;
  basePackage: string;
  allowedDependencies: string[];
  uri: vscode.Uri;
  line: number;
}

export interface FileSpringMagicFacts {
  conditions: BeanConditionDef[];
  securityRules: SecurityRuleDef[];
  entities: JpaEntityDef[];
  jpaQueries: JpaQueryDef[];
  derivedQueries: DerivedQueryDef[];
  cacheOps: CacheOpDef[];
  deepTxWarnings: DeepTxWarning[];
  applicationModules: ApplicationModuleDef[];
}

function stripLineComment(line: string): string {
  let inStr = false;
  let quote = '';
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function extractStrings(input: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    out.push(m[1]);
  }
  return out;
}

function extractNamedString(args: string, names: string[]): string | undefined {
  for (const n of names) {
    const m = args.match(new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`));
    if (m) return m[1];
  }
  return undefined;
}

const DERIVED_QUERY_PREFIX_RE =
  /^(find|read|get|query|search|stream|count|exists|delete|remove)(All|Distinct|First\d*|Top\d*)?By(.+)$/;

const SPRING_DATA_REPO_RE =
  /\b(?:JpaRepository|CrudRepository|ListCrudRepository|PagingAndSortingRepository|ListPagingAndSortingRepository|ReactiveCrudRepository|ReactiveSortingRepository|R2dbcRepository|MongoRepository|ReactiveMongoRepository|ElasticsearchRepository|RedisRepository|CassandraRepository|Neo4jRepository)\b/;

const AOP_PROXY_ANN_RE =
  /@(Transactional|Async|Cacheable|CacheEvict|CachePut|Retry|CircuitBreaker|Bulkhead|RateLimiter|TimeLimiter|Retryable)(?:\s*\(([^)]*)\))?/;

export function explainDerivedQueryMethod(methodName: string): string | undefined {
  const m = methodName.match(DERIVED_QUERY_PREFIX_RE);
  if (!m) return undefined;
  const actionRaw = m[1];
  const modifier = m[2] ?? '';
  let rest = m[3];

  const action =
    actionRaw === 'count'
      ? 'SELECT COUNT(*)'
      : actionRaw === 'exists'
        ? 'SELECT EXISTS'
        : actionRaw === 'delete' || actionRaw === 'remove'
          ? 'DELETE'
          : 'SELECT';

  const limitStr = modifier
    ? /^(First|Top)(\d*)$/.test(modifier)
      ? ` LIMIT ${modifier.replace(/^(First|Top)/, '') || '1'}`
      : modifier === 'Distinct'
        ? ' DISTINCT'
        : ''
    : '';

  let orderClause = '';
  const orderIdx = rest.indexOf('OrderBy');
  if (orderIdx >= 0) {
    const orderPart = rest.slice(orderIdx + 7);
    rest = rest.slice(0, orderIdx);
    const dir = orderPart.endsWith('Desc') ? 'DESC' : 'ASC';
    const prop = orderPart.replace(/(Asc|Desc)$/, '');
    const propName = prop ? prop[0].toLowerCase() + prop.slice(1) : 'id';
    orderClause = ` ORDER BY ${propName} ${dir}`;
  }

  const formatPredicate = (tok: string): string => {
    const operators: Array<[RegExp, string]> = [
      [/IgnoreCase$/, ' ILIKE ?'],
      [/Containing$/, ' LIKE %?%'],
      [/StartingWith$/, ' LIKE ?%'],
      [/EndingWith$/, ' LIKE %?'],
      [/GreaterThanEqual$/, ' >= ?'],
      [/GreaterThan$/, ' > ?'],
      [/LessThanEqual$/, ' <= ?'],
      [/LessThan$/, ' < ?'],
      [/Between$/, ' BETWEEN ? AND ?'],
      [/NotIn$/, ' NOT IN (?)'],
      [/In$/, ' IN (?)'],
      [/IsNotNull$|NotNull$/, ' IS NOT NULL'],
      [/IsNull$|Null$/, ' IS NULL'],
      [/True$/, ' = TRUE'],
      [/False$/, ' = FALSE'],
      [/Before$/, ' < ?'],
      [/After$/, ' > ?'],
      [/Not$/, ' != ?'],
    ];
    for (const [rx, sqlOp] of operators) {
      if (rx.test(tok)) {
        const field = tok.replace(rx, '');
        const clean = field ? field[0].toLowerCase() + field.slice(1) : tok;
        return `${clean}${sqlOp}`;
      }
    }
    const clean = tok ? tok[0].toLowerCase() + tok.slice(1) : tok;
    return `${clean} = ?`;
  };

  const parts = rest.split(/(And|Or)(?=[A-Z])/).filter(Boolean);
  const whereExpr = parts
    .map((p) => (p === 'And' ? 'AND' : p === 'Or' ? 'OR' : formatPredicate(p)))
    .join(' ');

  return `${action}${limitStr} WHERE ${whereExpr}${orderClause}`;
}

export function parseSpringMagicFacts(uri: vscode.Uri, content: string): FileSpringMagicFacts {
  const conditions: BeanConditionDef[] = [];
  const securityRules: SecurityRuleDef[] = [];
  const entities: JpaEntityDef[] = [];
  const jpaQueries: JpaQueryDef[] = [];
  const derivedQueries: DerivedQueryDef[] = [];
  const cacheOps: CacheOpDef[] = [];
  const deepTxWarnings: DeepTxWarning[] = [];
  const applicationModules: ApplicationModuleDef[] = [];

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  const pkgMatch = content.match(/^\s*package\s+([\w.]+)/m);
  const packageName = pkgMatch ? pkgMatch[1] : '';

  let currentClass = fileBaseClass;
  let braceDepth = 0;
  let inBlockComment = false;
  let currentEntity: JpaEntityDef | undefined;
  let currentClassIsRepo = false;
  let pendingTableName: string | undefined;
  let pendingEntityLine = -1;
  let pendingStoreKind: DataStoreKind | undefined;
  let pendingAopAnn: { name: string; args: string; line: number } | undefined;
  let pendingCacheAnn: { kind: CacheOpDef['kind']; cacheNames: string[]; spelKey?: string; line: number } | undefined;

  for (let i = 0; i < lines.length; i++) {
    let code = lines[i];
    if (inBlockComment) {
      const end = code.indexOf('*/');
      if (end < 0) continue;
      code = code.slice(end + 2);
      inBlockComment = false;
    }
    const sb = code.indexOf('/*');
    if (sb >= 0) {
      const eb = code.indexOf('*/', sb + 2);
      if (eb >= 0) code = code.slice(0, sb) + code.slice(eb + 2);
      else {
        code = code.slice(0, sb);
        inBlockComment = true;
      }
    }

    code = stripLineComment(code);
    const trimmed = code.trim();
    if (!trimmed) continue;

    // ---- 0. Spring Modulith @ApplicationModule (supports both short & FQN in package-info.java) ----
    const modM = trimmed.match(/@(?:[\w.]+\.)?ApplicationModule\b(?:\s*\(([^)]*)\))?/);
    if (modM) {
      const args = modM[1] ?? '';
      const displayName =
        extractNamedString(args, ['displayName', 'id']) ||
        packageName.split('.').pop() ||
        fileBaseClass;
      const allowedMatch = args.match(/allowedDependencies\s*=\s*(?:\{([^}]*)\}|"([^"]*)")/);
      const allowedDeps = allowedMatch
        ? extractStrings(allowedMatch[1] ?? `"${allowedMatch[2] ?? ''}"`)
        : [];
      applicationModules.push({
        moduleName: displayName,
        basePackage: packageName,
        allowedDependencies: allowedDeps,
        uri,
        line: i,
      });
    }

    if (braceDepth === 0) {
      const clsM = trimmed.match(/\b(?:class|interface|record|object)\s+(\w+)/);
      if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
        currentClass = clsM[1];
        const headerSlice = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
        currentClassIsRepo = SPRING_DATA_REPO_RE.test(headerSlice);

        if (pendingEntityLine >= 0 && i - pendingEntityLine <= 8) {
          currentEntity = {
            entityName: currentClass,
            storeKind: pendingStoreKind ?? 'jpa',
            tableName: pendingTableName,
            relations: [],
            uri,
            line: i,
          };
          entities.push(currentEntity);
          pendingEntityLine = -1;
          pendingTableName = undefined;
          pendingStoreKind = undefined;
        } else {
          currentEntity = undefined;
        }
      }
    }

    // ---- 1. @Profile & @ConditionalOn* ----
    const profM = trimmed.match(/@Profile\s*\(([^)]+)\)/);
    if (profM) {
      const profs = extractStrings(profM[1]);
      const nextMember = lines.slice(i + 1, Math.min(lines.length, i + 5)).join(' ');
      const memM = nextMember.match(/\b(?:class|interface|fun|\w+)\s+(\w+)\s*[({]/);
      conditions.push({
        kind: 'Profile',
        targetClass: currentClass,
        targetMember: braceDepth > 0 ? memM?.[1] : undefined,
        expression: profs.join(', ') || profM[1].trim(),
        profiles: profs,
        uri,
        line: i,
      });
    }

    const condPropM = trimmed.match(/@ConditionalOnProperty\s*\(([^)]*)\)/);
    if (condPropM) {
      const args = condPropM[1];
      const prefix = extractNamedString(args, ['prefix']);
      const nameVal = extractNamedString(args, ['name', 'value']) ?? extractStrings(args)[0];
      const fullProp = prefix && nameVal ? `${prefix.replace(/\.+$/, '')}.${nameVal}` : nameVal || args.trim();
      const havingValue = extractNamedString(args, ['havingValue']);
      const matchIfMissing = /\bmatchIfMissing\s*=\s*true\b/.test(args);
      conditions.push({
        kind: 'ConditionalOnProperty',
        targetClass: currentClass,
        expression: `${fullProp}${havingValue ? `=${havingValue}` : ''}${matchIfMissing ? ' (matchIfMissing)' : ''}`,
        propertyName: fullProp,
        havingValue,
        matchIfMissing,
        uri,
        line: i,
      });
    }

    const otherCondM = trimmed.match(
      /@(ConditionalOnBean|ConditionalOnMissingBean|ConditionalOnClass|ConditionalOnExpression|Conditional)\s*\(([^)]*)\)/
    );
    if (otherCondM) {
      conditions.push({
        kind: otherCondM[1] as BeanConditionDef['kind'],
        targetClass: currentClass,
        expression: otherCondM[2].trim().slice(0, 80),
        uri,
        line: i,
      });
    }

    // ---- 2. Spring Security (4.x–7.x Servlet & WebFlux): SecurityFilterChain, SecurityWebFilterChain, WebSecurityConfigurerAdapter, matchers, @PreAuthorize ----
    if (
      (/\b(SecurityWebFilterChain|SecurityFilterChain)\b/.test(trimmed) && /\b\w+\s*\(/.test(trimmed) && !trimmed.startsWith('import ')) ||
      (/\bextends\s+WebSecurityConfigurerAdapter\b/.test(trimmed))
    ) {
      const m = trimmed.match(/(SecurityWebFilterChain|SecurityFilterChain)\s+(\w+)\s*\(/);
      const isReactive = Boolean(m?.[1] === 'SecurityWebFilterChain' || /SecurityWebFilterChain/.test(trimmed));
      const isLegacyAdapter = /\bextends\s+WebSecurityConfigurerAdapter\b/.test(trimmed);
      securityRules.push({
        kind: 'filterChain',
        pattern: isLegacyAdapter
          ? `Adapter: ${currentClass}`
          : m
            ? `Bean: ${m[2]}()`
            : isReactive
              ? 'SecurityWebFilterChain'
              : 'SecurityFilterChain',
        access: isReactive ? 'Reactive WebFlux Security Filter Chain' : 'HTTP Security Filter Chain',
        enclosingClass: currentClass,
        isReactive: isReactive || undefined,
        uri,
        line: i,
      });
    }

    const reqMatchM = trimmed.match(/\.(?:requestMatchers|pathMatchers|antMatchers|mvcMatchers|regexMatchers)\s*\(([^)]*)\)/);
    if (reqMatchM) {
      const snippet = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
      const paths = extractStrings(reqMatchM[1]);
      const isReactive = /\.pathMatchers\s*\(/.test(trimmed);
      const accessM = snippet.match(
        /\.\s*(permitAll|authenticated|denyAll|anonymous|fullyAuthenticated|hasRole\s*\([^)]*\)|hasAnyRole\s*\([^)]*\)|hasAuthority\s*\([^)]*\)|hasAnyAuthority\s*\([^)]*\))\s*\(?/
      );
      securityRules.push({
        kind: 'httpMatcher',
        pattern: paths.length ? paths.join(', ') : reqMatchM[1].trim().slice(0, 60),
        access: accessM ? accessM[1].replace(/\s+/g, '') : 'custom rule',
        enclosingClass: currentClass,
        isReactive: isReactive || undefined,
        uri,
        line: i,
      });
    } else if (/\.(?:anyRequest|anyExchange)\s*\(\s*\)/.test(trimmed)) {
      const isReactive = /\.anyExchange\s*\(/.test(trimmed);
      const snippet = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
      const accessM = snippet.match(/\.\s*(permitAll|authenticated|denyAll|has\w+\s*\([^)]*\))/);
      securityRules.push({
        kind: 'httpMatcher',
        pattern: isReactive ? 'anyExchange (/**)' : 'anyRequest (/**)',
        access: accessM ? accessM[1].replace(/\s+/g, '') : 'fallback rule',
        enclosingClass: currentClass,
        isReactive: isReactive || undefined,
        uri,
        line: i,
      });
    }

    const methodAuthM = trimmed.match(/@(PreAuthorize|PostAuthorize|Secured|RolesAllowed)\s*\(([^)]*)\)/);
    if (methodAuthM) {
      const nextSig = lines.slice(i + 1, Math.min(lines.length, i + 4)).join(' ');
      const methM = nextSig.match(/\b(\w+)\s*\(/);
      securityRules.push({
        kind: 'methodAuth',
        pattern: methM ? `${currentClass}.${methM[1]}()` : currentClass,
        access: `@${methodAuthM[1]}(${methodAuthM[2].trim().slice(0, 64)})`,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // ---- 3. Multi-Store Entities (@Entity, @Document, @RedisHash, JDBC/R2DBC @Table) ----
    if (/@Entity\b/.test(trimmed)) {
      pendingEntityLine = i;
      pendingStoreKind = 'jpa';
    } else if (/@Document\b/.test(trimmed)) {
      pendingEntityLine = i;
      pendingStoreKind = 'mongo';
      const docM = trimmed.match(/@Document\s*\(([^)]*)\)/);
      if (docM) {
        pendingTableName = extractNamedString(docM[1], ['collection', 'indexName', 'value']) ?? extractStrings(docM[1])[0];
      }
    } else if (/@RedisHash\b/.test(trimmed)) {
      pendingEntityLine = i;
      pendingStoreKind = 'redis';
      const rhM = trimmed.match(/@RedisHash\s*\(([^)]*)\)/);
      if (rhM) {
        pendingTableName = extractNamedString(rhM[1], ['value']) ?? extractStrings(rhM[1])[0];
      }
    }
    const tableM = trimmed.match(/@Table\s*\(([^)]*)\)/);
    if (tableM) {
      pendingTableName = extractNamedString(tableM[1], ['name', 'value']) ?? extractStrings(tableM[1])[0];
      // Spring Data JDBC/R2DBC entity uses @Table + @Id without @Entity
      if (pendingEntityLine < 0 && /org\.springframework\.data\.relational\.core\.mapping\.Table/.test(content)) {
        pendingEntityLine = i;
        pendingStoreKind = 'jdbc-r2dbc';
      }
    }

    if (currentEntity) {
      const relM = trimmed.match(/@(OneToMany|ManyToOne|OneToOne|ManyToMany)(?:\s*\(([^)]*)\))?/);
      if (relM) {
        const rel = relM[1] as JpaRelationDef['relation'];
        const args = relM[2] ?? '';
        const explicitFetch = args.match(/FetchType\s*\.\s*(EAGER|LAZY)/)?.[1] as 'EAGER' | 'LAZY' | undefined;
        const defaultFetch: 'EAGER' | 'LAZY' = rel === 'ManyToOne' || rel === 'OneToOne' ? 'EAGER' : 'LAZY';
        const lookAhead = lines.slice(i + 1, Math.min(lines.length, i + 5)).join(' ');
        const fieldM = lookAhead.match(/\b(?:private|protected|public|val|var)?\s*([\w.<>,\s]+?)\s+(\w+)\s*[;=]/);
        currentEntity.relations.push({
          relation: rel,
          fetchType: explicitFetch ?? defaultFetch,
          isDefaultFetch: !explicitFetch,
          targetType: fieldM?.[1]?.trim() || 'Entity',
          fieldName: fieldM?.[2] || 'relation',
          line: i,
        });
      }
    }

    const queryM = trimmed.match(/@(Query|EntityGraph|Modifying)(?:\s*\(([^)]*)\))?/);
    if (queryM) {
      const qKind = queryM[1] as JpaQueryDef['kind'];
      const detail = queryM[2] ? queryM[2].trim().slice(0, 90) : `@${qKind}`;
      jpaQueries.push({
        kind: qKind,
        detail,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // Derived repository query methods (e.g. findByCustomerIdAndStatusOrderByCreatedAtDesc)
    if (currentClassIsRepo && braceDepth === 1 && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const repoMethM = trimmed.match(/\b(?:fun\s+)?((?:find|read|get|query|search|stream|count|exists|delete|remove)(?:All|Distinct|First\d*|Top\d*)?By[A-Z]\w*)\s*\(/);
      if (repoMethM) {
        const breakdown = explainDerivedQueryMethod(repoMethM[1]);
        if (breakdown) {
          derivedQueries.push({
            repositoryName: currentClass,
            methodName: repoMethM[1],
            breakdown,
            uri,
            line: i,
          });
        }
      }
    }

    // ---- 4. Spring Cache (@EnableCaching, @Cacheable, @CachePut, @CacheEvict, @Caching, CacheManager) ----
    if (/@EnableCaching\b/.test(trimmed)) {
      cacheOps.push({
        kind: 'EnableCaching',
        cacheNames: [],
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }
    const cacheAnnM = trimmed.match(/@(Cacheable|CachePut|CacheEvict|Caching)(?:\s*\(([^)]*)\))?/);
    if (cacheAnnM) {
      const kind = cacheAnnM[1] as CacheOpDef['kind'];
      const args = cacheAnnM[2] ?? '';
      const keyArg = extractNamedString(args, ['key']);
      const withoutKey = args.replace(/\bkey\s*=\s*"[^"]*"/g, '').replace(/\bcondition\s*=\s*"[^"]*"/g, '').replace(/\bunless\s*=\s*"[^"]*"/g, '');
      const names = extractStrings(withoutKey);
      pendingCacheAnn = { kind, cacheNames: names, spelKey: keyArg, line: i };
    }
    if (/\bCacheManager\b/.test(trimmed) && /\b\w+\s*\(/.test(trimmed) && !trimmed.startsWith('import ') && braceDepth === 1) {
      const cmM = trimmed.match(/CacheManager\s+(\w+)\s*\(/);
      cacheOps.push({
        kind: 'CacheManager',
        cacheNames: [],
        enclosingClass: currentClass,
        memberName: cmM?.[1] || 'cacheManager',
        uri,
        line: i,
      });
    }

    // ---- 5. Deep @Transactional & AOP proxy visibility checks ----
    const aopM = trimmed.match(AOP_PROXY_ANN_RE);
    if (aopM && braceDepth >= 1) {
      pendingAopAnn = { name: aopM[1], args: aopM[2] ?? '', line: i };
    }

    if (braceDepth === 1 && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const mSig = trimmed.match(
        /^(?:(private|protected|public)\s+)?(?:(static|final|synchronized)\s+)*(?:<[^>]+>\s+)?([\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(/
      );
      const ktSig = trimmed.match(/^(?:(private|internal|protected|public)\s+)?(?:(final)\s+)?(?:suspend\s+)?fun\s+(\w+)\s*\(/);
      const mName = ktSig ? ktSig[3] : mSig && !['if', 'for', 'while', 'switch', 'catch'].includes(mSig[4]) ? mSig[4] : undefined;

      if (mName && mName !== currentClass) {
        if (pendingCacheAnn) {
          cacheOps.push({
            kind: pendingCacheAnn.kind,
            cacheNames: pendingCacheAnn.cacheNames,
            spelKey: pendingCacheAnn.spelKey,
            enclosingClass: currentClass,
            memberName: mName,
            uri,
            line: pendingCacheAnn.line,
          });
          pendingCacheAnn = undefined;
        }

        if (pendingAopAnn) {
          const isPrivate = (ktSig ? ktSig[1] === 'private' : mSig?.[1] === 'private') || /\bprivate\b/.test(trimmed.split('(')[0]);
          const isFinal = /\bfinal\b/.test(trimmed.split('(')[0]);
          if (isPrivate || isFinal) {
            deepTxWarnings.push({
              kind: 'privateOrFinalAop',
              annotation: pendingAopAnn.name,
              enclosingClass: currentClass,
              methodName: mName,
              detail: `@${pendingAopAnn.name} on ${isPrivate ? 'private' : 'final'} method '${mName}()' is silently ignored by Spring CGLIB proxies.`,
              uri,
              line: pendingAopAnn.line,
            });
          }

          if (pendingAopAnn.name === 'Transactional') {
            const sigBlock = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
            const throwsM = sigBlock.match(/\bthrows\s+([A-Za-z0-9_,\s]+?)(?:\{|$)/);
            const hasRollbackFor = /\brollbackFor\b/.test(pendingAopAnn.args);
            if (throwsM && !hasRollbackFor) {
              const thrownList = throwsM[1].split(',').map((t) => t.trim()).filter(Boolean);
              const checked = thrownList.filter((t) => !/(?:RuntimeException|Error|IllegalArgumentException|IllegalStateException|NullPointerException)$/.test(t));
              if (checked.length > 0) {
                deepTxWarnings.push({
                  kind: 'checkedException',
                  annotation: 'Transactional',
                  enclosingClass: currentClass,
                  methodName: mName,
                  detail: `@Transactional method '${mName}()' declares checked exception(s) (${checked.join(', ')}) without rollbackFor = Exception.class — Spring will commit instead of rolling back!`,
                  uri,
                  line: pendingAopAnn.line,
                });
              }
            }

            // Scan method body for outbound HTTP / LLM I/O inside @Transactional
            const bodyLines = lines.slice(i + 1, Math.min(lines.length, i + 45));
            let depth = 1;
            for (let b = 0; b < bodyLines.length && depth > 0; b++) {
              const bl = stripLineComment(bodyLines[b]);
              const ioMatch = bl.match(
                /\b(\w*(?:restClient|webClient|restTemplate|feignClient|httpClient|chatClient)\w*\s*\.\s*\w+)\s*\(/i
              );
              if (ioMatch) {
                deepTxWarnings.push({
                  kind: 'ioInsideTx',
                  annotation: 'Transactional',
                  enclosingClass: currentClass,
                  methodName: mName,
                  detail: `Outbound I/O call '${ioMatch[1]}()' inside @Transactional '${mName}()' pins a HikariCP DB connection during network/LLM latency.`,
                  uri,
                  line: i + 1 + b,
                });
                break;
              }
              for (const ch of bl) {
                if (ch === '{') depth++;
                else if (ch === '}') depth--;
              }
            }
          }
          pendingAopAnn = undefined;
        }
      }
    }

    for (const ch of trimmed) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (braceDepth === 0) {
          currentEntity = undefined;
          currentClassIsRepo = false;
        }
      }
    }
  }

  return {
    conditions,
    securityRules,
    entities,
    jpaQueries,
    derivedQueries,
    cacheOps,
    deepTxWarnings,
    applicationModules,
  };
}
