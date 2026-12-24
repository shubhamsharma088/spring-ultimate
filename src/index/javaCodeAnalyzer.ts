import type * as vscode from 'vscode';

export type JavaTypeKind = 'class' | 'interface' | 'record' | 'enum' | 'annotation';
export type JavaSmellSeverity = 'error' | 'warn' | 'info';
export type JavaSmellCategory =
  | 'Concurrency'
  | 'Nullability & Optional'
  | 'Exceptions'
  | 'Resources'
  | 'Performance'
  | 'Correctness'
  | 'Design & OOP'
  | 'Complexity'
  | 'Observability'
  | 'Modern Java';

export interface JavaFieldDeep {
  name: string;
  type: string;
  visibility: string;
  isStatic: boolean;
  isFinal: boolean;
  isVolatile: boolean;
  isTransient: boolean;
  isInjected: boolean;
  annotations: string[];
  line: number;
}

export interface JavaMethodDeep {
  name: string;
  isConstructor: boolean;
  visibility: string;
  returnType: string;
  paramCount: number;
  paramsSummary: string;
  throwsTypes: string[];
  annotations: string[];
  isStatic: boolean;
  isSynchronized: boolean;
  isOverride: boolean;
  isAbstract: boolean;
  isDefault: boolean;
  line: number;
  endLine: number;
  loc: number;
  cyclomaticComplexity: number;
  maxNestingDepth: number;
}

export interface JavaTypeDeep {
  name: string;
  fqn: string;
  packageName: string;
  kind: JavaTypeKind;
  visibility: string;
  modifiers: string[];
  typeParams?: string;
  extendsTypes: string[];
  implementsTypes: string[];
  permitsTypes: string[];
  annotations: string[];
  isAbstract: boolean;
  isFinal: boolean;
  isSealed: boolean;
  isTest: boolean;
  isException: boolean;
  isSpringBean: boolean;
  springStereotype?: string;
  uri: string;
  fileName: string;
  line: number;
  endLine: number;
  loc: number;
  fields: JavaFieldDeep[];
  methods: JavaMethodDeep[];
  wmc: number;
  maxMethodCC: number;
  mutableInstanceFieldCount: number;
  hasEquals: boolean;
  hasHashCode: boolean;
  hasToString: boolean;
  // Populated during workspace aggregation:
  subTypes: string[];
  dependsOn: string[];
  usedBy: string[];
  fanIn: number;
  fanOut: number;
}

export interface JavaCodeSmell {
  id: string;
  rule: string;
  severity: JavaSmellSeverity;
  category: JavaSmellCategory;
  title: string;
  detail: string;
  suggestion: string;
  className: string;
  memberName?: string;
  uri: string;
  fileName: string;
  line: number;
}

export interface JavaImportEntry {
  fqn: string;
  isStatic: boolean;
  line: number;
}

export interface ModernJavaStats {
  records: number;
  sealedTypes: number;
  switchExpressions: number;
  patternMatchingInstanceof: number;
  textBlocks: number;
  varUsage: number;
  optionalUsage: number;
  streamPipelines: number;
  virtualThreads: number;
  lambdas: number;
  tryWithResources: number;
}

export interface JavaFileDeepFacts {
  uri: string;
  fileName: string;
  packageName: string;
  isTest: boolean;
  loc: number;
  codeLines: number;
  imports: JavaImportEntry[];
  types: JavaTypeDeep[];
  smells: JavaCodeSmell[];
  modernJava: ModernJavaStats;
}

export interface JavaPackageMetric {
  packageName: string;
  typeCount: number;
  abstractOrInterfaceCount: number;
  methodCount: number;
  loc: number;
  avgComplexity: number;
  ca: number; // afferent coupling (incoming workspace packages)
  ce: number; // efferent coupling (outgoing workspace packages)
  instability: number; // Ce / (Ca + Ce)
  abstractness: number; // abstract / total
  distance: number; // |A + I - 1|
  zone: 'balanced' | 'pain' | 'uselessness';
  outgoingPackages: string[];
  incomingPackages: string[];
  types: string[];
}

export interface JavaPackageCycle {
  packages: string[];
  sampleImport?: { fromPkg: string; toPkg: string; fqn: string; uri: string; fileName: string; line: number };
}

export interface JavaWorkspaceCodeModel {
  javaVersion: string;
  summary: {
    fileCount: number;
    mainFileCount: number;
    testFileCount: number;
    typeCount: number;
    classCount: number;
    interfaceCount: number;
    recordCount: number;
    enumCount: number;
    annotationCount: number;
    methodCount: number;
    totalLoc: number;
    codeLoc: number;
    packageCount: number;
    avgComplexity: number;
    healthScore: number;
    errorSmells: number;
    warnSmells: number;
    infoSmells: number;
    packageCycleCount: number;
  };
  modernJava: ModernJavaStats;
  types: JavaTypeDeep[];
  hotMethods: Array<{
    className: string;
    fqn: string;
    methodName: string;
    returnType: string;
    paramCount: number;
    loc: number;
    cyclomaticComplexity: number;
    maxNestingDepth: number;
    uri: string;
    fileName: string;
    line: number;
    isTest: boolean;
  }>;
  packages: JavaPackageMetric[];
  packageCycles: JavaPackageCycle[];
  smells: JavaCodeSmell[];
  externalImports: Array<{ prefix: string; count: number; sampleTypes: string[] }>;
}

const SPRING_BEAN_STEREOTYPES = new Set([
  'RestController',
  'Controller',
  'Service',
  'Component',
  'Repository',
  'Configuration',
  'RestControllerAdvice',
  'ControllerAdvice',
]);

const SINGLETON_BEAN_STEREOTYPES = new Set([
  'RestController',
  'Controller',
  'Service',
  'Component',
  'Repository',
]);

const SPRING_REPO_BASES = new Set([
  'JpaRepository',
  'CrudRepository',
  'ListCrudRepository',
  'PagingAndSortingRepository',
  'ReactiveCrudRepository',
  'R2dbcRepository',
  'MongoRepository',
  'ElasticsearchRepository',
  'Repository',
]);

const COLLECTION_RETURN_TYPES = new Set([
  'List',
  'Set',
  'Map',
  'Collection',
  'Iterable',
  'Optional',
  'Stream',
  'Queue',
  'Deque',
]);

function stripCommentsAndStrings(code: string): string {
  // Replace string literals and char literals with empty placeholders while preserving newlines
  let out = '';
  let i = 0;
  let inBlock = false;
  let inLine = false;
  let inDouble = false;
  let inSingle = false;
  let inTextBlock = false;

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    const next2 = code[i + 2];

    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    if (inLine) {
      if (ch === '\n') {
        inLine = false;
        out += '\n';
      } else {
        out += ' ';
      }
      i++;
      continue;
    }
    if (inTextBlock) {
      if (ch === '"' && next === '"' && next2 === '"') {
        inTextBlock = false;
        out += '   ';
        i += 3;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < code.length) {
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        out += ' ';
      } else {
        out += ch === '\n' ? '\n' : ' ';
      }
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === '\\' && i + 1 < code.length) {
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        out += ' ';
      } else {
        out += ' ';
      }
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlock = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLine = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '"' && next === '"' && next2 === '"') {
      inTextBlock = true;
      out += '   ';
      i += 3;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ' ';
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ' ';
      i++;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

function simpleTypeName(raw: string): string {
  const cleaned = raw
    .replace(/@\w+(?:\([^)]*\))?/g, '')
    .replace(/\bfinal\b/g, '')
    .trim();
  const lt = cleaned.indexOf('<');
  const base = lt >= 0 ? cleaned.slice(0, lt).trim() : cleaned;
  const dot = base.lastIndexOf('.');
  return (dot >= 0 ? base.slice(dot + 1) : base).replace(/\[\]$/, '').trim();
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let p = 0;
  let a = 0;
  let b = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(') p++;
    else if (ch === ')') p--;
    else if (ch === '<') a++;
    else if (ch === '>') a--;
    else if (ch === '{') b++;
    else if (ch === '}') b--;
    else if (ch === ',' && p === 0 && a === 0 && b === 0) {
      const seg = input.slice(start, i).trim();
      if (seg) parts.push(seg);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function computeMethodMetrics(sanitizedBodyLines: string[]): {
  cyclomaticComplexity: number;
  maxNestingDepth: number;
} {
  let cc = 1;
  let nesting = 0;
  let maxNesting = 0;
  let bodyStarted = false;

  for (const line of sanitizedBodyLines) {
    // Decision points
    const branches = line.match(
      /\b(?:if|else\s+if|for|while|case|catch)\b|&&|\|\||\?(?!\s*[.,:>\]\)])|\bdefault\s*->/g
    );
    if (branches) {
      cc += branches.length;
    }

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '{') {
        if (!bodyStarted) {
          bodyStarted = true;
        } else {
          nesting++;
          if (nesting > maxNesting) maxNesting = nesting;
        }
      } else if (ch === '}') {
        if (nesting > 0) nesting--;
      }
    }
  }

  return { cyclomaticComplexity: cc, maxNestingDepth: maxNesting };
}

function collectParen(lines: string[], startLine: number, openCol: number): { text: string; endLine: number } {
  let depth = 0;
  let acc = '';
  for (let l = startLine; l < Math.min(lines.length, startLine + 20); l++) {
    const line = lines[l];
    const from = l === startLine ? openCol : 0;
    for (let c = from; c < line.length; c++) {
      const ch = line[c];
      if (ch === '(') {
        depth++;
        if (depth === 1) continue;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) return { text: acc, endLine: l };
      }
      if (depth >= 1) acc += ch;
    }
    if (depth >= 1) acc += ' ';
  }
  return { text: acc, endLine: startLine };
}

export function analyzeJavaFileDeep(uri: vscode.Uri, rawContent: string): JavaFileDeepFacts {
  const uriStr = uri.toString();
  const fsPath = uri.fsPath;
  const fileName = fsPath.split(/[/\\]/).pop() || fsPath;
  const isTest = /[/\\]src[/\\]test[/\\]/i.test(fsPath) || /Test(?:s)?\.java$/i.test(fileName);
  const rawLines = rawContent.split(/\r?\n/);
  const sanitized = stripCommentsAndStrings(rawContent);
  const cleanLines = sanitized.split(/\r?\n/);

  const pkgMatch = sanitized.match(/^\s*package\s+([\w.]+)\s*;/m);
  const packageName = pkgMatch ? pkgMatch[1] : '';

  const imports: JavaImportEntry[] = [];
  for (let i = 0; i < cleanLines.length; i++) {
    const m = cleanLines[i].match(/^\s*import\s+(static\s+)?([\w.*]+)\s*;/);
    if (m) {
      imports.push({ fqn: m[2], isStatic: Boolean(m[1]), line: i });
    }
  }

  const codeLines = cleanLines.filter((l) => l.trim().length > 0).length;

  // Modern Java language adoption counters
  const modernJava: ModernJavaStats = {
    records: (sanitized.match(/\brecord\s+[A-Z]\w*\s*(?:<[^>]+>)?\s*\(/g) ?? []).length,
    sealedTypes: (sanitized.match(/\bsealed\s+(?:class|interface)\b/g) ?? []).length,
    switchExpressions: (sanitized.match(/\b(?:case\s+[^:;]+|default)\s*->/g) ?? []).length,
    patternMatchingInstanceof: (sanitized.match(/\binstanceof\s+[A-Z][\w.<>,\s?]*\s+[a-z_]\w*\b/g) ?? []).length,
    textBlocks: Math.floor((rawContent.match(/"""/g) ?? []).length / 2),
    varUsage: (sanitized.match(/(?:^|[;{(\s])var\s+[a-z_]\w*\s*=/gm) ?? []).length,
    optionalUsage: (sanitized.match(/\bOptional(?:\s*<|\.)/g) ?? []).length,
    streamPipelines: (sanitized.match(/\.stream\s*\(\s*\)/g) ?? []).length,
    virtualThreads: (sanitized.match(/\b(?:newVirtualThreadPerTaskExecutor|ofVirtual|startVirtualThread)\b/g) ?? []).length,
    lambdas: (sanitized.match(/->/g) ?? []).length,
    tryWithResources: (sanitized.match(/\btry\s*\(/g) ?? []).length,
  };

  const types: JavaTypeDeep[] = [];
  const smells: JavaCodeSmell[] = [];
  let smellSeq = 0;
  const addSmell = (
    rule: string,
    severity: JavaSmellSeverity,
    category: JavaSmellCategory,
    title: string,
    detail: string,
    suggestion: string,
    className: string,
    line: number,
    memberName?: string
  ) => {
    smells.push({
      id: `${fileName}:${line}:${rule}:${++smellSeq}`,
      rule,
      severity,
      category,
      title,
      detail,
      suggestion,
      className: className || fileName.replace(/\.java$/, ''),
      memberName,
      uri: uriStr,
      fileName,
      line,
    });
  };

  interface OpenTypeCtx {
    def: JavaTypeDeep;
    bodyDepth: number;
    hasLombokArgsCtor: boolean;
    hasEntityAnn: boolean;
  }

  const typeStack: OpenTypeCtx[] = [];
  let braceDepth = 0;
  let pendingAnns: string[] = [];

  interface OpenMethodCtx {
    owner: JavaTypeDeep;
    def: JavaMethodDeep;
    bodyDepth: number;
    startLine: number;
    sanitizedLines: string[];
    rawLines: string[];
  }
  let openMethod: OpenMethodCtx | undefined;

  for (let i = 0; i < cleanLines.length; i++) {
    const clean = cleanLines[i];
    const raw = rawLines[i];
    const trimmed = clean.trim();

    if (openMethod) {
      openMethod.sanitizedLines.push(clean);
      openMethod.rawLines.push(raw);
    }

    if (!trimmed) continue;

    // Collect annotations on lines
    if (trimmed.startsWith('@')) {
      for (const am of trimmed.matchAll(/@(\w+)/g)) {
        pendingAnns.push(am[1]);
      }
      // Check if line only contains annotations
      const withoutAnns = trimmed.replace(/@\w+(?:\s*\([^)]*\))?/g, '').trim();
      if (!withoutAnns) {
        continue;
      }
    }

    // Also pick up inline annotations on declaration lines
    const inlineAnns = [...trimmed.matchAll(/@(\w+)/g)].map((m) => m[1]);
    const allAnns = [...new Set([...pendingAnns, ...inlineAnns])];

    // 1. Type declarations (class, interface, record, enum, @interface)
    const typeMatch = clean.match(
      /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(public|protected|private)?\s*((?:abstract|final|sealed|non-sealed|static|strictfp)\s+)*(@interface|class|interface|record|enum)\s+([A-Za-z_]\w*)(?:\s*(<[^>]+>))?/
    );

    if (typeMatch && !openMethod) {
      const visibility = typeMatch[1] || 'package-private';
      const modStr = (typeMatch[2] || '').trim();
      const modifiers = modStr ? modStr.split(/\s+/).filter(Boolean) : [];
      const rawKind = typeMatch[3];
      const kind: JavaTypeKind = rawKind === '@interface' ? 'annotation' : (rawKind as JavaTypeKind);
      const typeName = typeMatch[4];
      const typeParams = typeMatch[5];

      // Gather header text up to '{' (handles multiline extends/implements/permits)
      let header = clean;
      let hLine = i;
      while (!header.includes('{') && hLine + 1 < Math.min(cleanLines.length, i + 8)) {
        hLine++;
        header += ' ' + cleanLines[hLine];
      }
      const headerBeforeBrace = header.includes('{') ? header.slice(0, header.indexOf('{')) : header;

      const extendsTypes: string[] = [];
      const implementsTypes: string[] = [];
      const permitsTypes: string[] = [];

      const extM = headerBeforeBrace.match(/\bextends\s+([\w.<>,\s?]+?)(?:\bimplements\b|\bpermits\b|$)/);
      if (extM) {
        for (const t of splitTopLevelCommas(extM[1])) {
          const s = simpleTypeName(t);
          if (s) extendsTypes.push(s);
        }
      }
      const impM = headerBeforeBrace.match(/\bimplements\s+([\w.<>,\s?]+?)(?:\bpermits\b|$)/);
      if (impM) {
        for (const t of splitTopLevelCommas(impM[1])) {
          const s = simpleTypeName(t);
          if (s) implementsTypes.push(s);
        }
      }
      const permM = headerBeforeBrace.match(/\bpermits\s+([\w.<>,\s]+?)$/);
      if (permM) {
        for (const t of splitTopLevelCommas(permM[1])) {
          const s = simpleTypeName(t);
          if (s) permitsTypes.push(s);
        }
      }

      const outerPrefix = typeStack.length > 0 ? typeStack[typeStack.length - 1].def.fqn : packageName;
      const fqn = outerPrefix ? `${outerPrefix}.${typeName}` : typeName;
      const stereo = allAnns.find((a) => SPRING_BEAN_STEREOTYPES.has(a));
      const isSpringDataRepo =
        kind === 'interface' && extendsTypes.some((e) => SPRING_REPO_BASES.has(e));
      const isSpringBean = Boolean(stereo || isSpringDataRepo || allAnns.includes('SpringBootApplication'));
      const isException =
        /Exception$|Error$/.test(typeName) ||
        extendsTypes.some((e) => /Exception$|Throwable$|Error$/.test(e));

      const fields: JavaFieldDeep[] = [];
      if (kind === 'record') {
        const openParenCol = clean.indexOf('(', clean.indexOf(typeName));
        if (openParenCol >= 0) {
          const paren = collectParen(cleanLines, i, openParenCol);
          for (const comp of splitTopLevelCommas(paren.text)) {
            const cAnns = [...comp.matchAll(/@(\w+)/g)].map((m) => m[1]);
            const stripped = comp.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
            const toks = stripped.split(/\s+/);
            if (toks.length >= 2) {
              fields.push({
                name: toks[toks.length - 1],
                type: toks.slice(0, -1).join(' '),
                visibility: 'private',
                isStatic: false,
                isFinal: true,
                isVolatile: false,
                isTransient: false,
                isInjected: false,
                annotations: cAnns,
                line: i,
              });
            }
          }
        }
      }

      const typeDef: JavaTypeDeep = {
        name: typeName,
        fqn,
        packageName,
        kind,
        visibility,
        modifiers,
        typeParams,
        extendsTypes,
        implementsTypes,
        permitsTypes,
        annotations: allAnns,
        isAbstract: modifiers.includes('abstract') || kind === 'interface',
        isFinal: modifiers.includes('final') || kind === 'record' || kind === 'enum',
        isSealed: modifiers.includes('sealed'),
        isTest: isTest || allAnns.some((a) => /Test|SpringBootTest|WebMvcTest|DataJpaTest/.test(a)),
        isException,
        isSpringBean,
        springStereotype: stereo || (isSpringDataRepo ? 'Repository' : undefined),
        uri: uriStr,
        fileName,
        line: i,
        endLine: i,
        loc: 1,
        fields,
        methods: [],
        wmc: 0,
        maxMethodCC: 0,
        mutableInstanceFieldCount: 0,
        hasEquals: kind === 'record',
        hasHashCode: kind === 'record',
        hasToString: kind === 'record',
        subTypes: [],
        dependsOn: [],
        usedBy: [],
        fanIn: 0,
        fanOut: 0,
      };
      types.push(typeDef);
      typeStack.push({
        def: typeDef,
        bodyDepth: braceDepth + 1,
        hasLombokArgsCtor:
          allAnns.includes('RequiredArgsConstructor') || allAnns.includes('AllArgsConstructor'),
        hasEntityAnn:
          allAnns.includes('Entity') || allAnns.includes('Document') || allAnns.includes('Embeddable'),
      });
      pendingAnns = [];
    } else if (typeStack.length > 0 && !openMethod) {
      const currentCtx = typeStack[typeStack.length - 1];
      const currentType = currentCtx.def;

      if (braceDepth === currentCtx.bodyDepth) {
        // 2. Method / Constructor declaration at class body level
        const ctorRegex = new RegExp(
          `^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(public|protected|private)?\\s*(?:synchronized\\s+)?${currentType.name}\\s*\\(`
        );
        const ctorMatch = clean.match(ctorRegex);
        const methMatch = !ctorMatch
          ? clean.match(
              /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(public|protected|private)?\s*((?:static|final|synchronized|abstract|default|native|strictfp)\s+)*(?:<[^>]+>\s+)?([\w.<>,\[\]?\s]+?)\s+([a-zA-Z_]\w*)\s*\(/
            )
          : null;

        const isControlKeyword =
          methMatch && ['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'throw'].includes(methMatch[4]);

        if (ctorMatch || (methMatch && !isControlKeyword)) {
          const isCtor = Boolean(ctorMatch);
          const visibility = (isCtor ? ctorMatch![1] : methMatch![1]) || (currentType.kind === 'interface' ? 'public' : 'package-private');
          const modTokens = !isCtor && methMatch![2] ? methMatch![2].trim().split(/\s+/) : [];
          const returnType = isCtor ? currentType.name : methMatch![3].trim();
          const methodName = isCtor ? currentType.name : methMatch![4];

          const openParenCol = clean.indexOf('(', clean.indexOf(methodName));
          const paren = openParenCol >= 0 ? collectParen(cleanLines, i, openParenCol) : { text: '', endLine: i };
          const paramsList = splitTopLevelCommas(paren.text);

          // Check Optional as parameter smell
          for (const p of paramsList) {
            if (/\bOptional\s*</.test(p)) {
              addSmell(
                'optional-param',
                'info',
                'Nullability & Optional',
                `Optional used as method parameter in ${currentType.name}.${methodName}()`,
                'Passing Optional<T> as a parameter forces callers to wrap values and can still be null itself.',
                'Prefer method overloading or @Nullable parameter instead of Optional<T> arguments.',
                currentType.name,
                i,
                methodName
              );
            }
          }

          // Check throws clause on signature lines
          let sigTail = '';
          for (let sl = i; sl <= Math.min(cleanLines.length - 1, paren.endLine + 1); sl++) {
            sigTail += ' ' + cleanLines[sl];
          }
          const throwsMatch = sigTail.match(/\bthrows\s+([\w.,\s]+?)(?:\{|;|$)/);
          const throwsTypes = throwsMatch
            ? throwsMatch[1].split(',').map((t) => simpleTypeName(t)).filter(Boolean)
            : [];

          const isAbstractOrNoBody =
            modTokens.includes('abstract') ||
            (sigTail.includes(';') && !sigTail.includes('{'));

          const methodDef: JavaMethodDeep = {
            name: methodName,
            isConstructor: isCtor,
            visibility,
            returnType,
            paramCount: paramsList.length,
            paramsSummary: paramsList
              .map((p) => {
                const cleanedP = p.replace(/@\w+(?:\([^)]*\))?/g, '').replace(/\bfinal\b/g, '').trim();
                const toks = cleanedP.split(/\s+/);
                return toks.length >= 2 ? simpleTypeName(toks.slice(0, -1).join(' ')) : cleanedP;
              })
              .join(', '),
            throwsTypes,
            annotations: allAnns,
            isStatic: modTokens.includes('static'),
            isSynchronized: modTokens.includes('synchronized') || /\bsynchronized\b/.test(clean.slice(0, clean.indexOf('('))),
            isOverride: allAnns.includes('Override'),
            isAbstract: modTokens.includes('abstract') || (currentType.kind === 'interface' && !modTokens.includes('default') && !modTokens.includes('static')),
            isDefault: modTokens.includes('default'),
            line: i,
            endLine: paren.endLine,
            loc: Math.max(1, paren.endLine - i + 1),
            cyclomaticComplexity: 1,
            maxNestingDepth: 0,
          };

          if (methodName === 'equals' && paramsList.length === 1) currentType.hasEquals = true;
          if (methodName === 'hashCode' && paramsList.length === 0) currentType.hasHashCode = true;
          if (methodName === 'toString' && paramsList.length === 0) currentType.hasToString = true;

          currentType.methods.push(methodDef);

          if (!isAbstractOrNoBody) {
            openMethod = {
              owner: currentType,
              def: methodDef,
              bodyDepth: braceDepth,
              startLine: i,
              sanitizedLines: [clean],
              rawLines: [raw],
            };
          }
          pendingAnns = [];
        } else if (trimmed.endsWith(';')) {
          // 3. Field declaration at class body level
          const fieldMatch = clean.match(
            /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(public|protected|private)?\s*((?:static|final|volatile|transient)\s+)*([\w.<>?,\s\[\]]+?)\s+([a-zA-Z_]\w*)\s*(?:=[^;]*)?;\s*$/
          );
          if (fieldMatch && !/\b(?:return|throw|new|break|continue)\b/.test(fieldMatch[3])) {
            const visibility = fieldMatch[1] || 'package-private';
            const mods = fieldMatch[2] ? fieldMatch[2].trim().split(/\s+/) : [];
            const fieldType = fieldMatch[3].trim();
            const fieldName = fieldMatch[4];
            const isStatic = mods.includes('static');
            const isFinal = mods.includes('final');
            const isVolatile = mods.includes('volatile');
            const isTransient = mods.includes('transient');
            const isInjected =
              allAnns.includes('Autowired') ||
              allAnns.includes('Inject') ||
              allAnns.includes('Value') ||
              allAnns.includes('Resource') ||
              (currentCtx.hasLombokArgsCtor && isFinal);

            currentType.fields.push({
              name: fieldName,
              type: fieldType,
              visibility,
              isStatic,
              isFinal,
              isVolatile,
              isTransient,
              isInjected,
              annotations: allAnns,
              line: i,
            });

            // Smell: Optional field
            if (/\bOptional\s*</.test(fieldType)) {
              addSmell(
                'optional-field',
                'info',
                'Nullability & Optional',
                `Optional<T> used as class field '${fieldName}' in ${currentType.name}`,
                'Optional is not Serializable and adds wrapper overhead when stored as an object field.',
                'Store a nullable field internally and return Optional.ofNullable(field) from the getter.',
                currentType.name,
                i,
                fieldName
              );
            }

            // Smell: Mutable instance field on Singleton Spring Bean!
            if (
              !isStatic &&
              !isFinal &&
              !isInjected &&
              !currentType.isTest &&
              !currentCtx.hasEntityAnn &&
              currentType.springStereotype &&
              SINGLETON_BEAN_STEREOTYPES.has(currentType.springStereotype) &&
              !allAnns.includes('Scope') &&
              !/(?:Atomic\w+|Concurrent\w+|LongAdder|Logger|MeterRegistry|Counter|Timer|Semaphore|Reentrant\w+|Lock)/.test(fieldType)
            ) {
              currentType.mutableInstanceFieldCount++;
              addSmell(
                'mutable-singleton-field',
                'warn',
                'Concurrency',
                `Mutable field '${fieldName}' on singleton @${currentType.springStereotype} ${currentType.name}`,
                `Non-final field '${fieldType} ${fieldName}' is shared across all concurrent HTTP/virtual threads hitting this singleton bean.`,
                'Make the field final (constructor-injected), thread-safe (Atomic*/ConcurrentHashMap), or move per-request state into local variables.',
                currentType.name,
                i,
                fieldName
              );
            }

            // Smell: Non-thread-safe SimpleDateFormat field
            if (/\bSimpleDateFormat\b/.test(fieldType)) {
              addSmell(
                'simpledateformat',
                'warn',
                'Concurrency',
                `Thread-unsafe SimpleDateFormat field '${fieldName}' in ${currentType.name}`,
                'SimpleDateFormat mutates internal Calendar state and corrupts dates under concurrent access.',
                'Replace with immutable, thread-safe java.time.format.DateTimeFormatter.',
                currentType.name,
                i,
                fieldName
              );
            }
          }
          pendingAnns = [];
        }
      }
    }

    // Track brace depth transitions
    let opens = 0;
    let closes = 0;
    for (let c = 0; c < clean.length; c++) {
      if (clean[c] === '{') opens++;
      else if (clean[c] === '}') closes++;
    }
    const prevDepth = braceDepth;
    braceDepth += opens - closes;

    // Close open method if depth returned to class body level
    if (openMethod && prevDepth >= openMethod.bodyDepth && braceDepth <= openMethod.bodyDepth && (opens > 0 || closes > 0 || i > openMethod.startLine)) {
      if (braceDepth <= openMethod.bodyDepth && closes > 0) {
        openMethod.def.endLine = i;
        openMethod.def.loc = Math.max(1, i - openMethod.startLine + 1);
        const metrics = computeMethodMetrics(openMethod.sanitizedLines);
        openMethod.def.cyclomaticComplexity = metrics.cyclomaticComplexity;
        openMethod.def.maxNestingDepth = metrics.maxNestingDepth;

        // Run per-method expert Java smell checks
        inspectMethodBodySmells(openMethod.owner, openMethod.def, openMethod.sanitizedLines, openMethod.rawLines, addSmell);

        openMethod = undefined;
      }
    }

    // Close any types whose body ended
    while (typeStack.length > 0 && braceDepth < typeStack[typeStack.length - 1].bodyDepth) {
      const finished = typeStack.pop()!;
      finished.def.endLine = i;
      finished.def.loc = Math.max(1, i - finished.def.line + 1);
    }

    if (!trimmed.startsWith('@') && (trimmed.endsWith('{') || trimmed.endsWith(';'))) {
      pendingAnns = [];
    }
  }

  // Finalize any still-open types & run class-level smells
  for (const t of types) {
    if (t.endLine < t.line) t.endLine = rawLines.length - 1;
    t.loc = Math.max(1, t.endLine - t.line + 1);
    t.wmc = t.methods.reduce((acc, m) => acc + m.cyclomaticComplexity, 0);
    t.maxMethodCC = t.methods.reduce((acc, m) => Math.max(acc, m.cyclomaticComplexity), 0);

    // equals without hashCode (or vice versa)
    if (t.hasEquals !== t.hasHashCode && t.kind === 'class') {
      addSmell(
        'equals-hashcode-mismatch',
        'error',
        'Design & OOP',
        `${t.name} overrides ${t.hasEquals ? 'equals()' : 'hashCode()'} without ${t.hasEquals ? 'hashCode()' : 'equals()'}`,
        'Violates the Object.hashCode() contract — breaks HashMap, HashSet, and Spring Cache keys.',
        'Override both equals() and hashCode() consistently, or convert this type to a Java record.',
        t.name,
        t.line
      );
    }

    // God class smell
    if (!t.isTest && (t.loc >= 400 || t.methods.length >= 22)) {
      addSmell(
        'god-class',
        'warn',
        'Design & OOP',
        `Large class ${t.name} (${t.loc} LOC, ${t.methods.length} methods, WMC ${t.wmc})`,
        'Classes with high LOC and method count accumulate multiple responsibilities and become brittle to test.',
        'Extract cohesive collaborators/domain services by responsibility.',
        t.name,
        t.line
      );
    }

    // Modern Java hint: immutable POJO class -> record candidate
    if (
      !t.isTest &&
      t.kind === 'class' &&
      !t.isAbstract &&
      !t.isSpringBean &&
      !t.isException &&
      t.extendsTypes.length === 0 &&
      t.fields.length >= 1 &&
      t.fields.length <= 12 &&
      t.fields.every((f) => !f.isStatic && f.isFinal) &&
      !t.annotations.some((a) => /^(?:Entity|Document|Embeddable|MappedSuperclass|Data|Value|Builder)$/.test(a))
    ) {
      addSmell(
        'modernize-record',
        'info',
        'Modern Java',
        `${t.name} is an immutable data holder — candidate for a Java record`,
        `All ${t.fields.length} instance field(s) are final with no superclass.`,
        'Converting to `public record ' + t.name + '(...)` eliminates boilerplate equals/hashCode/toString/getters.',
        t.name,
        t.line
      );
    }
  }

  // File-level code pattern smells
  inspectFileLevelSmells(types, rawLines, cleanLines, isTest, addSmell);

  return {
    uri: uriStr,
    fileName,
    packageName,
    isTest,
    loc: rawLines.length,
    codeLines,
    imports,
    types,
    smells,
    modernJava,
  };
}

function inspectMethodBodySmells(
  owner: JavaTypeDeep,
  method: JavaMethodDeep,
  sanitizedLines: string[],
  rawLines: string[],
  addSmell: (
    rule: string,
    severity: JavaSmellSeverity,
    category: JavaSmellCategory,
    title: string,
    detail: string,
    suggestion: string,
    className: string,
    line: number,
    memberName?: string
  ) => void
): void {
  // 1. High cyclomatic complexity or deep nesting
  if (!owner.isTest && (method.cyclomaticComplexity >= 12 || method.maxNestingDepth >= 4)) {
    addSmell(
      'high-complexity',
      method.cyclomaticComplexity >= 18 || method.maxNestingDepth >= 5 ? 'error' : 'warn',
      'Complexity',
      `High complexity in ${owner.name}.${method.name}() (CC=${method.cyclomaticComplexity}, depth=${method.maxNestingDepth})`,
      `Method spans ${method.loc} lines with ${method.cyclomaticComplexity} decision paths and nesting depth ${method.maxNestingDepth}.`,
      'Flatten with guard clauses (early returns), extract helper methods, or replace branching with polymorphism/switch expressions.',
      owner.name,
      method.line,
      method.name
    );
  }

  // 2. Too many parameters
  if (!owner.isTest && !method.isConstructor && method.paramCount >= 6) {
    addSmell(
      'many-parameters',
      'info',
      'Design & OOP',
      `${owner.name}.${method.name}() takes ${method.paramCount} parameters`,
      'Long parameter lists make call sites error-prone and hard to evolve cleanly.',
      'Introduce a Java record Command/Criteria parameter object.',
      owner.name,
      method.line,
      method.name
    );
  }

  const retSimple = simpleTypeName(method.returnType);
  const returnsCollectionOrOptional = COLLECTION_RETURN_TYPES.has(retSimple);

  for (let idx = 0; idx < sanitizedLines.length; idx++) {
    const ln = sanitizedLines[idx];
    const absLine = method.line + idx;

    // 3. Returning null for Collection / Map / Optional / Stream
    if (!owner.isTest && returnsCollectionOrOptional && /\breturn\s+null\s*;/.test(ln)) {
      addSmell(
        'null-collection-return',
        'warn',
        'Nullability & Optional',
        `Returning null for ${retSimple} in ${owner.name}.${method.name}()`,
        `Returning null instead of an empty ${retSimple} forces defensive null checks in every caller and invites NullPointerException.`,
        retSimple === 'Optional'
          ? 'Return Optional.empty() instead of null.'
          : `Return an empty collection (e.g. List.of(), Set.of(), Map.of(), Stream.empty()) instead of null.`,
        owner.name,
        absLine,
        method.name
      );
    }

    // 4. Empty catch block (swallowed exception)
    const nextLn = sanitizedLines[idx + 1] ?? '';
    if (
      /\bcatch\s*\([^)]+\)\s*\{\s*\}/.test(ln) ||
      (/\bcatch\s*\([^)]+\)\s*\{\s*$/.test(ln) && /^\s*\}/.test(nextLn))
    ) {
      addSmell(
        'swallowed-exception',
        'warn',
        'Exceptions',
        `Empty catch block in ${owner.name}.${method.name}()`,
        'Silently swallowing exceptions hides production failures and corrupts control flow.',
        'Log the exception with context, rethrow a domain exception, or explicitly handle recovery.',
        owner.name,
        absLine,
        method.name
      );
    }

    // 5. Catching Throwable / Error
    if (/\bcatch\s*\(\s*(?:final\s+)?(?:java\.lang\.)?(?:Throwable|Error)\b/.test(ln)) {
      addSmell(
        'catch-throwable',
        'warn',
        'Exceptions',
        `Catching Throwable/Error in ${owner.name}.${method.name}()`,
        'Catching Throwable intercepts OutOfMemoryError and StackOverflowError that the JVM cannot safely recover from.',
        'Catch specific checked/runtime Exception subclasses instead.',
        owner.name,
        absLine,
        method.name
      );
    }

    // 6. Unguarded Optional.get()
    if (!owner.isTest && /\b[a-zA-Z_]\w*\.get\s*\(\s*\)/.test(ln)) {
      const m = ln.match(/\b([a-zA-Z_]\w*)\.get\s*\(\s*\)/);
      if (m) {
        const varName = m[1];
        const methodText = sanitizedLines.join('\n');
        const looksOptional =
          new RegExp(`\\bOptional\\s*<[^>]*>\\s+${varName}\\b`).test(methodText) ||
          new RegExp(`\\b${varName}\\s*=\\s*[^;]*(?:findBy|findFirst|findAny|ofNullable|Optional\\.)`).test(methodText);
        if (looksOptional) {
          const prevWindow = sanitizedLines.slice(Math.max(0, idx - 4), idx + 1).join(' ');
          if (!/\.(?:isPresent|isEmpty)\s*\(\s*\)/.test(prevWindow)) {
            addSmell(
              'optional-get-unguarded',
              'warn',
              'Nullability & Optional',
              `Unguarded Optional.get() on '${varName}' in ${owner.name}.${method.name}()`,
              'Calling .get() without checking presence throws NoSuchElementException at runtime.',
              'Use .orElseThrow(() -> ...), .orElse(...), .orElseGet(...), or .ifPresent(...).',
              owner.name,
              absLine,
              method.name
            );
          }
        }
      }
    }

    // 7. String == / != comparison
    const rawLine = rawLines[idx] ?? '';
    if (/(?:==|!=)\s*"[^"]*"|"[^"]*"\s*(?:==|!=)/.test(rawLine)) {
      addSmell(
        'string-ref-equality',
        'error',
        'Correctness',
        `String reference equality (== / !=) in ${owner.name}.${method.name}()`,
        'Comparing String objects with == checks reference identity rather than value equality.',
        'Use Objects.equals(a, b) or "literal".equals(value).',
        owner.name,
        absLine,
        method.name
      );
    }

    // 8. new BigDecimal(double) trap
    if (/\bnew\s+BigDecimal\s*\(\s*\d+\.\d+[dDfF]?\s*\)/.test(rawLine)) {
      addSmell(
        'bigdecimal-double',
        'error',
        'Correctness',
        `new BigDecimal(double) precision trap in ${owner.name}.${method.name}()`,
        'new BigDecimal(0.1) produces 0.1000000000000000055511151231257827021181583404541015625 due to IEEE-754 binary representation.',
        'Use BigDecimal.valueOf(0.1) or new BigDecimal("0.1").',
        owner.name,
        absLine,
        method.name
      );
    }

    // 9. Unclosed I/O resource outside try-with-resources
    if (
      !owner.isTest &&
      /\b(?:new\s+(?:FileInputStream|FileOutputStream|FileReader|FileWriter|BufferedReader|BufferedWriter|Socket|ServerSocket)|DriverManager\.getConnection)\s*\(/.test(ln)
    ) {
      const ctxWindow = sanitizedLines.slice(Math.max(0, idx - 2), idx + 1).join(' ');
      if (!/\btry\s*\(/.test(ctxWindow)) {
        addSmell(
          'unclosed-resource',
          'warn',
          'Resources',
          `Closeable resource opened outside try-with-resources in ${owner.name}.${method.name}()`,
          'Opening streams, readers, sockets, or JDBC connections without try-with-resources risks file descriptor / connection leaks on exceptions.',
          'Wrap the resource declaration in `try (var res = ...) { ... }`.',
          owner.name,
          absLine,
          method.name
        );
      }
    }

    // 10. String += inside loop
    if (!owner.isTest && /\b[a-zA-Z_]\w*\s*\+=\s*(?:"|[^;]*String)/.test(rawLine)) {
      const lookback = sanitizedLines.slice(Math.max(0, idx - 6), idx).join('\n');
      if (/\b(?:for|while)\s*\(/.test(lookback)) {
        addSmell(
          'string-concat-loop',
          'info',
          'Performance',
          `String concatenation (+=) inside loop in ${owner.name}.${method.name}()`,
          'Repeated String concatenation inside a loop allocates O(N²) intermediate String/byte[] copies.',
          'Accumulate with StringBuilder or Collectors.joining(...).',
          owner.name,
          absLine,
          method.name
        );
      }
    }
  }
}

function inspectFileLevelSmells(
  types: JavaTypeDeep[],
  rawLines: string[],
  cleanLines: string[],
  isTest: boolean,
  addSmell: (
    rule: string,
    severity: JavaSmellSeverity,
    category: JavaSmellCategory,
    title: string,
    detail: string,
    suggestion: string,
    className: string,
    line: number,
    memberName?: string
  ) => void
): void {
  const mainClass = types[0]?.name || 'Class';
  for (let i = 0; i < cleanLines.length; i++) {
    const clean = cleanLines[i];

    // System.out / System.err / printStackTrace in src/main
    if (!isTest) {
      if (/\bSystem\.(?:out|err)\.(?:println|print|printf)\s*\(/.test(clean)) {
        addSmell(
          'system-out-in-main',
          'info',
          'Observability',
          `System.out/err call in ${mainClass}`,
          'Direct stdout/stderr calls bypass SLF4J log levels, structured JSON logging, and MDC trace IDs.',
          'Inject/declare an SLF4J Logger (or Lombok @Slf4j) and use log.info/warn/error.',
          mainClass,
          i
        );
      } else if (/\.printStackTrace\s*\(\s*\)/.test(clean)) {
        addSmell(
          'print-stack-trace',
          'warn',
          'Observability',
          `e.printStackTrace() in ${mainClass}`,
          'printStackTrace() writes directly to System.err without timestamps, log levels, or correlation IDs.',
          'Log the throwable with SLF4J: `log.error("Context message", e)`.',
          mainClass,
          i
        );
      }
    }

    // Legacy synchronized collection classes
    if (/\bnew\s+(?:Vector|Hashtable|Stack)\s*(?:<|\()/.test(clean)) {
      addSmell(
        'legacy-collection',
        'warn',
        'Modern Java',
        `Legacy synchronized collection in ${mainClass}`,
        'Vector, Hashtable, and Stack synchronize every single method on `this` (which can also pin virtual threads).',
        'Use ArrayList, HashMap/ConcurrentHashMap, or ArrayDeque instead.',
        mainClass,
        i
      );
    }

    // Modern Java 16+: .collect(Collectors.toList()) -> .toList()
    if (/\.collect\s*\(\s*Collectors\.toList\s*\(\s*\)\s*\)/.test(clean)) {
      addSmell(
        'modernize-stream-tolist',
        'info',
        'Modern Java',
        `.collect(Collectors.toList()) can be simplified in ${mainClass}`,
        'Java 16+ provides Stream.toList() returning a compact unmodifiable list (note: keep Collectors.toList() only if caller mutates the list).',
        'Replace `.collect(Collectors.toList())` with `.toList()` when an unmodifiable list is desired.',
        mainClass,
        i
      );
    }

    // Modern Java 16+: instanceof Foo followed by (Foo) cast
    const instM = clean.match(/\binstanceof\s+([A-Z]\w*)\s*\)/);
    if (instM) {
      const castType = instM[1];
      const nextChunk = cleanLines.slice(i, Math.min(cleanLines.length, i + 3)).join(' ');
      if (new RegExp(`\\(\\s*${castType}\\s*\\)`).test(nextChunk)) {
        addSmell(
          'modernize-instanceof-pattern',
          'info',
          'Modern Java',
          `Manual (${castType}) cast after instanceof in ${mainClass}`,
          'Java 16+ pattern matching for instanceof eliminates the redundant cast.',
          `Use \`if (x instanceof ${castType} val)\` directly.`,
          mainClass,
          i
        );
      }
    }

    void rawLines;
  }
}

function findPackageCycles(
  adj: Map<string, Set<string>>,
  edgeSample: Map<string, { fromPkg: string; toPkg: string; fqn: string; uri: string; fileName: string; line: number }>
): JavaPackageCycle[] {
  const cycles: JavaPackageCycle[] = [];
  const seenKey = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const dfs = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const st = state.get(v) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), v];
          const canon = [...cycle.slice(0, -1)].sort().join('|');
          if (!seenKey.has(canon) && cycles.length < 12) {
            seenKey.add(canon);
            const sample = edgeSample.get(`${u}->${v}`);
            cycles.push({ packages: cycle, sampleImport: sample });
          }
        }
      } else if (st === 0) {
        dfs(v);
      }
    }
    stack.pop();
    state.set(u, 2);
  };

  for (const node of adj.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }
  return cycles;
}

export function buildJavaWorkspaceCodeModel(
  fileFacts: JavaFileDeepFacts[],
  javaVersion = ''
): JavaWorkspaceCodeModel {
  const allTypes: JavaTypeDeep[] = [];
  const allSmells: JavaCodeSmell[] = [];
  const modernJava: ModernJavaStats = {
    records: 0,
    sealedTypes: 0,
    switchExpressions: 0,
    patternMatchingInstanceof: 0,
    textBlocks: 0,
    varUsage: 0,
    optionalUsage: 0,
    streamPipelines: 0,
    virtualThreads: 0,
    lambdas: 0,
    tryWithResources: 0,
  };

  let mainFileCount = 0;
  let testFileCount = 0;
  let totalLoc = 0;
  let codeLoc = 0;

  for (const ff of fileFacts) {
    if (ff.isTest) testFileCount++;
    else mainFileCount++;
    totalLoc += ff.loc;
    codeLoc += ff.codeLines;

    for (const k of Object.keys(modernJava) as Array<keyof ModernJavaStats>) {
      modernJava[k] += ff.modernJava[k];
    }

    for (const t of ff.types) {
      allTypes.push({
        ...t,
        subTypes: [],
        dependsOn: [],
        usedBy: [],
        fanIn: 0,
        fanOut: 0,
      });
    }
    allSmells.push(...ff.smells);
  }

  // Build type lookup indexes for hierarchy & cross-reference wiring
  const typeByFqn = new Map<string, JavaTypeDeep>();
  const typesBySimple = new Map<string, JavaTypeDeep[]>();
  const workspacePackages = new Set<string>();

  for (const t of allTypes) {
    typeByFqn.set(t.fqn, t);
    const list = typesBySimple.get(t.name) ?? [];
    list.push(t);
    typesBySimple.set(t.name, list);
    if (t.packageName && !t.isTest) {
      workspacePackages.add(t.packageName);
    }
  }

  const resolveWorkspaceType = (simpleOrFqn: string, pkgHint: string): JavaTypeDeep | undefined => {
    if (typeByFqn.has(simpleOrFqn)) return typeByFqn.get(simpleOrFqn);
    const candidates = typesBySimple.get(simpleOrFqn);
    if (!candidates || candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];
    return candidates.find((c) => c.packageName === pkgHint) ?? candidates[0];
  };

  // Wire subtypes & type cross-references
  const dependsMap = new Map<string, Set<string>>();
  const usedByMap = new Map<string, Set<string>>();
  const subTypesMap = new Map<string, Set<string>>();

  const linkDep = (fromFqn: string, toFqn: string) => {
    if (fromFqn === toFqn) return;
    if (!dependsMap.has(fromFqn)) dependsMap.set(fromFqn, new Set());
    dependsMap.get(fromFqn)!.add(toFqn);
    if (!usedByMap.has(toFqn)) usedByMap.set(toFqn, new Set());
    usedByMap.get(toFqn)!.add(fromFqn);
  };

  // Package-level dependency graph (main source only)
  const pkgOut = new Map<string, Set<string>>();
  const pkgIn = new Map<string, Set<string>>();
  const pkgEdgeSample = new Map<
    string,
    { fromPkg: string; toPkg: string; fqn: string; uri: string; fileName: string; line: number }
  >();
  const externalImportCounts = new Map<string, { count: number; samples: Set<string> }>();

  for (const pkg of workspacePackages) {
    pkgOut.set(pkg, new Set());
    pkgIn.set(pkg, new Set());
  }

  for (const ff of fileFacts) {
    const fileTypes = ff.types.map((t) => typeByFqn.get(t.fqn)).filter((t): t is JavaTypeDeep => Boolean(t));

    // Process imports -> type deps, package graph, external imports
    for (const imp of ff.imports) {
      if (imp.isStatic) continue;
      const targetType = typeByFqn.get(imp.fqn);
      if (targetType) {
        for (const ft of fileTypes) {
          linkDep(ft.fqn, targetType.fqn);
        }
      }

      const impPkg = imp.fqn.endsWith('.*')
        ? imp.fqn.slice(0, -2)
        : imp.fqn.includes('.')
          ? imp.fqn.slice(0, imp.fqn.lastIndexOf('.'))
          : '';

      if (!ff.isTest && ff.packageName && impPkg && impPkg !== ff.packageName) {
        if (workspacePackages.has(impPkg)) {
          pkgOut.get(ff.packageName)?.add(impPkg);
          pkgIn.get(impPkg)?.add(ff.packageName);
          const ek = `${ff.packageName}->${impPkg}`;
          if (!pkgEdgeSample.has(ek)) {
            pkgEdgeSample.set(ek, {
              fromPkg: ff.packageName,
              toPkg: impPkg,
              fqn: imp.fqn,
              uri: ff.uri,
              fileName: ff.fileName,
              line: imp.line,
            });
          }
        } else if (!/^(?:java|javax|jakarta\.annotation)\./.test(imp.fqn)) {
          const prefix = impPkg.split('.').slice(0, 3).join('.');
          if (prefix) {
            const bucket = externalImportCounts.get(prefix) ?? { count: 0, samples: new Set<string>() };
            bucket.count++;
            if (bucket.samples.size < 5) {
              bucket.samples.add(imp.fqn.split('.').pop() || imp.fqn);
            }
            externalImportCounts.set(prefix, bucket);
          }
        }
      }
    }

    // Process type hierarchy, fields, and method signatures for cross-references
    for (const t of fileTypes) {
      for (const parent of [...t.extendsTypes, ...t.implementsTypes]) {
        const resolved = resolveWorkspaceType(parent, t.packageName);
        if (resolved) {
          linkDep(t.fqn, resolved.fqn);
          if (!subTypesMap.has(resolved.fqn)) subTypesMap.set(resolved.fqn, new Set());
          subTypesMap.get(resolved.fqn)!.add(t.fqn);
        }
      }
      for (const f of t.fields) {
        const resolved = resolveWorkspaceType(simpleTypeName(f.type), t.packageName);
        if (resolved) linkDep(t.fqn, resolved.fqn);
      }
      for (const m of t.methods) {
        const retRes = resolveWorkspaceType(simpleTypeName(m.returnType), t.packageName);
        if (retRes) linkDep(t.fqn, retRes.fqn);
        if (m.paramsSummary) {
          for (const pType of m.paramsSummary.split(',').map((s) => s.trim())) {
            const pRes = resolveWorkspaceType(pType, t.packageName);
            if (pRes) linkDep(t.fqn, pRes.fqn);
          }
        }
      }
    }
  }

  for (const t of allTypes) {
    t.subTypes = [...(subTypesMap.get(t.fqn) ?? [])].sort();
    t.dependsOn = [...(dependsMap.get(t.fqn) ?? [])].sort();
    t.usedBy = [...(usedByMap.get(t.fqn) ?? [])].sort();
    t.fanOut = t.dependsOn.length;
    t.fanIn = t.usedBy.length;
  }

  // Package metrics (Robert C. Martin: Ca, Ce, Instability I, Abstractness A, Distance D)
  const packages: JavaPackageMetric[] = [];
  for (const pkg of [...workspacePackages].sort()) {
    const pkgTypes = allTypes.filter((t) => t.packageName === pkg && !t.isTest);
    const abstractCount = pkgTypes.filter((t) => t.isAbstract).length;
    const methods = pkgTypes.flatMap((t) => t.methods);
    const avgCC =
      methods.length > 0
        ? Number((methods.reduce((s, m) => s + m.cyclomaticComplexity, 0) / methods.length).toFixed(2))
        : 0;
    const outgoing = [...(pkgOut.get(pkg) ?? [])].sort();
    const incoming = [...(pkgIn.get(pkg) ?? [])].sort();
    const ca = incoming.length;
    const ce = outgoing.length;
    const instability = ca + ce > 0 ? Number((ce / (ca + ce)).toFixed(2)) : 0;
    const abstractness = pkgTypes.length > 0 ? Number((abstractCount / pkgTypes.length).toFixed(2)) : 0;
    const distance = Number(Math.abs(abstractness + instability - 1).toFixed(2));
    const zone: JavaPackageMetric['zone'] =
      distance >= 0.6 && abstractness < 0.3 && instability < 0.3
        ? 'pain'
        : distance >= 0.6 && abstractness > 0.7 && instability > 0.7
          ? 'uselessness'
          : 'balanced';

    packages.push({
      packageName: pkg,
      typeCount: pkgTypes.length,
      abstractOrInterfaceCount: abstractCount,
      methodCount: methods.length,
      loc: pkgTypes.reduce((s, t) => s + t.loc, 0),
      avgComplexity: avgCC,
      ca,
      ce,
      instability,
      abstractness,
      distance,
      zone,
      outgoingPackages: outgoing,
      incomingPackages: incoming,
      types: pkgTypes.map((t) => t.name).sort(),
    });
  }

  const packageCycles = findPackageCycles(pkgOut, pkgEdgeSample);

  // Hot methods across workspace sorted by complexity & depth
  const allMethods = allTypes.flatMap((t) =>
    t.methods.map((m) => ({
      className: t.name,
      fqn: t.fqn,
      methodName: m.name,
      returnType: m.returnType,
      paramCount: m.paramCount,
      loc: m.loc,
      cyclomaticComplexity: m.cyclomaticComplexity,
      maxNestingDepth: m.maxNestingDepth,
      uri: t.uri,
      fileName: t.fileName,
      line: m.line,
      isTest: t.isTest,
    }))
  );

  const hotMethods = [...allMethods]
    .sort(
      (a, b) =>
        Number(a.isTest) - Number(b.isTest) ||
        b.cyclomaticComplexity - a.cyclomaticComplexity ||
        b.maxNestingDepth - a.maxNestingDepth ||
        b.loc - a.loc
    )
    .slice(0, 80);

  const sevRank: Record<JavaSmellSeverity, number> = { error: 0, warn: 1, info: 2 };
  allSmells.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || a.category.localeCompare(b.category));

  const errorSmells = allSmells.filter((s) => s.severity === 'error').length;
  const warnSmells = allSmells.filter((s) => s.severity === 'warn').length;
  const infoSmells = allSmells.filter((s) => s.severity === 'info').length;

  const avgComplexity =
    allMethods.length > 0
      ? Number((allMethods.reduce((s, m) => s + m.cyclomaticComplexity, 0) / allMethods.length).toFixed(2))
      : 0;

  // Health score (0 - 100) weighted by errors, warnings, package cycles, and average complexity
  const penalty =
    errorSmells * 8 +
    warnSmells * 2.5 +
    packageCycles.length * 7 +
    Math.max(0, avgComplexity - 3) * 4;
  const healthScore = Math.max(15, Math.min(100, Math.round(100 - penalty)));

  const externalImports = [...externalImportCounts.entries()]
    .map(([prefix, info]) => ({
      prefix,
      count: info.count,
      sampleTypes: [...info.samples],
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 25);

  return {
    javaVersion,
    summary: {
      fileCount: fileFacts.length,
      mainFileCount,
      testFileCount,
      typeCount: allTypes.length,
      classCount: allTypes.filter((t) => t.kind === 'class').length,
      interfaceCount: allTypes.filter((t) => t.kind === 'interface').length,
      recordCount: allTypes.filter((t) => t.kind === 'record').length,
      enumCount: allTypes.filter((t) => t.kind === 'enum').length,
      annotationCount: allTypes.filter((t) => t.kind === 'annotation').length,
      methodCount: allMethods.length,
      totalLoc,
      codeLoc,
      packageCount: packages.length,
      avgComplexity,
      healthScore,
      errorSmells,
      warnSmells,
      infoSmells,
      packageCycleCount: packageCycles.length,
    },
    modernJava,
    types: allTypes.sort((a, b) => Number(a.isTest) - Number(b.isTest) || a.name.localeCompare(b.name)),
    hotMethods,
    packages,
    packageCycles,
    smells: allSmells,
    externalImports,
  };
}
