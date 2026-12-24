import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';
import {
  extractBeanReturnTypeBelow,
  extractMethodParamsBelow,
  extractPointcutMethodsFromContent,
  findNoArgMethodsInType,
  inferQualifierInjectionType,
  suggestClassAnnotationsForName,
} from './springCodeHelpers';
import { getSpringAiModelSuggestionsForProperty } from '../index/springAiParser';

const SECURITY_SPEL_CATALOG: Array<{
  label: string;
  insertText: string;
  detail: string;
  doc: string;
  postOnly?: boolean;
}> = [
  {
    label: "hasRole('ROLE')",
    insertText: "hasRole('${1:ADMIN}')",
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the current principal has the specified role (auto-prefixed with `ROLE_`).',
  },
  {
    label: "hasAnyRole('ROLE1', 'ROLE2')",
    insertText: "hasAnyRole('${1:ADMIN}', '${2:USER}')",
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the current principal has any of the supplied roles.',
  },
  {
    label: "hasAuthority('AUTHORITY')",
    insertText: "hasAuthority('${1:SCOPE_read}')",
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the current principal has the exact granted authority string.',
  },
  {
    label: "hasAnyAuthority('AUTH1', 'AUTH2')",
    insertText: "hasAnyAuthority('${1:SCOPE_read}', '${2:SCOPE_write}')",
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the current principal has any of the supplied authorities.',
  },
  {
    label: 'isAuthenticated()',
    insertText: 'isAuthenticated()',
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the user is not anonymous.',
  },
  {
    label: 'isFullyAuthenticated()',
    insertText: 'isFullyAuthenticated()',
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the user is neither anonymous nor a remember-me user.',
  },
  {
    label: 'isAnonymous()',
    insertText: 'isAnonymous()',
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the current user is anonymous.',
  },
  {
    label: 'isRememberMe()',
    insertText: 'isRememberMe()',
    detail: 'Spring Security SpEL',
    doc: 'Returns `true` if the user was authenticated via remember-me.',
  },
  {
    label: 'permitAll()',
    insertText: 'permitAll()',
    detail: 'Spring Security SpEL',
    doc: 'Always evaluates to `true`.',
  },
  {
    label: 'denyAll()',
    insertText: 'denyAll()',
    detail: 'Spring Security SpEL',
    doc: 'Always evaluates to `false`.',
  },
  {
    label: 'authentication.name',
    insertText: 'authentication.name',
    detail: 'Spring Security SpEL',
    doc: 'The authenticated username / subject (`Authentication.getName()`).',
  },
  {
    label: 'authentication.principal',
    insertText: 'authentication.principal',
    detail: 'Spring Security SpEL',
    doc: 'The underlying principal object (`UserDetails`, `Jwt`, etc.).',
  },
  {
    label: 'principal',
    insertText: 'principal',
    detail: 'Spring Security SpEL',
    doc: 'Direct reference to the current `Authentication.getPrincipal()`.',
  },
  {
    label: 'returnObject',
    insertText: 'returnObject',
    detail: 'Spring Security SpEL (@PostAuthorize / @PostFilter)',
    doc: 'The object returned by the secured method.',
    postOnly: true,
  },
  {
    label: 'filterObject',
    insertText: 'filterObject',
    detail: 'Spring Security SpEL (@PreFilter / @PostFilter)',
    doc: 'Current collection element being evaluated by the filter expression.',
    postOnly: true,
  },
];

export class SpringCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    if (document.languageId === 'java' || document.languageId === 'kotlin') {
      return this.provideJvmCompletions(document, position);
    }
    if (!this.index.isSpringConfigFile(document.uri)) {
      return undefined;
    }

    const metadata = this.index.getAllPropertyMetadata();
    if (metadata.length === 0) return undefined;

    const lineText = document.lineAt(position.line).text;
    const prefixBeforeCursor = lineText.slice(0, position.character);

    // Properties file: complete full dot-delimited keys before '=' or ':', or values (e.g., Spring AI model IDs) after
    if (document.uri.fsPath.toLowerCase().endsWith('.properties')) {
      const sepIdx = prefixBeforeCursor.search(/[=:]/);
      if (sepIdx >= 0) {
        const keyPath = prefixBeforeCursor.slice(0, sepIdx).trim();
        const aiModels = getSpringAiModelSuggestionsForProperty(keyPath);
        if (aiModels.length > 0) {
          return aiModels.map((m) => {
            const item = new vscode.CompletionItem(m.id, vscode.CompletionItemKind.Value);
            item.detail = `${m.provider} (${m.kind})`;
            item.documentation = new vscode.MarkdownString(`**\`${m.id}\`** — ${m.description}`);
            return item;
          });
        }
        return undefined;
      }
      const typed = prefixBeforeCursor.trim();
      return metadata
        .filter((m) => !typed || m.name.startsWith(typed))
        .map((m) => {
          const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Property);
          item.detail = m.type ?? 'Spring Property';
          item.documentation = this.formatDoc(m);
          item.insertText = `${m.name}=${m.defaultValue !== undefined ? String(m.defaultValue) : ''}`;
          if (m.deprecation) {
            item.tags = [vscode.CompletionItemTag.Deprecated];
          }
          return item;
        });
    }

    // YAML file: determine parent key path from indentation
    if (prefixBeforeCursor.includes(':')) {
      // Completing a value for Spring AI model IDs or boolean / known enum properties
      const keyPath = this.resolveYamlParentPath(document, position.line, true);
      const aiModels = getSpringAiModelSuggestionsForProperty(keyPath);
      if (aiModels.length > 0) {
        return aiModels.map((m) => {
          const item = new vscode.CompletionItem(m.id, vscode.CompletionItemKind.Value);
          item.detail = `${m.provider} (${m.kind})`;
          item.documentation = new vscode.MarkdownString(`**\`${m.id}\`** — ${m.description}`);
          return item;
        });
      }
      const matched = metadata.find((m) => m.name === keyPath);
      if (matched?.type?.toLowerCase().includes('boolean')) {
        return ['true', 'false'].map((v) => {
          const item = new vscode.CompletionItem(v, vscode.CompletionItemKind.Value);
          item.detail = matched.name;
          return item;
        });
      }
      return undefined;
    }

    const parentPath = this.resolveYamlParentPath(document, position.line, false);
    const seenSegments = new Set<string>();
    const items: vscode.CompletionItem[] = [];

    for (const m of metadata) {
      if (parentPath) {
        if (!m.name.startsWith(`${parentPath}.`)) continue;
      }
      const remainder = parentPath ? m.name.slice(parentPath.length + 1) : m.name;
      const dotIdx = remainder.indexOf('.');
      const isLeaf = dotIdx === -1;
      const segment = isLeaf ? remainder : remainder.slice(0, dotIdx);

      if (!segment || seenSegments.has(segment)) continue;
      seenSegments.add(segment);

      const item = new vscode.CompletionItem(
        segment,
        isLeaf ? vscode.CompletionItemKind.Property : vscode.CompletionItemKind.Module
      );
      item.detail = isLeaf ? `${m.type ?? 'property'} (${m.source})` : `${parentPath ? parentPath + '.' : ''}${segment}.*`;
      if (isLeaf) {
        item.documentation = this.formatDoc(m);
        const defVal = m.defaultValue !== undefined ? ` ${String(m.defaultValue)}` : ' ';
        item.insertText = `${segment}:${defVal}`;
        if (m.deprecation) {
          item.tags = [vscode.CompletionItemTag.Deprecated];
        }
      } else {
        item.insertText = new vscode.SnippetString(`${segment}:\n  $0`);
      }
      items.push(item);
    }

    return items;
  }

  private provideJvmCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const propItems = this.provideJvmPropertyCompletions(document, position);
    if (propItems && propItems.length > 0) return propItems;

    const qualifierItems = this.provideQualifierCompletions(document, position);
    if (qualifierItems && qualifierItems.length > 0) return qualifierItems;

    const beanLifecycleItems = this.provideBeanLifecycleMethodCompletions(document, position);
    if (beanLifecycleItems && beanLifecycleItems.length > 0) return beanLifecycleItems;

    const spelItems = this.provideSecurityAndSpelCompletions(document, position);
    if (spelItems && spelItems.length > 0) return spelItems;

    const pointcutItems = this.providePointcutCompletions(document, position);
    if (pointcutItems && pointcutItems.length > 0) return pointcutItems;

    const classAnnItems = this.provideClassAnnotationCompletions(document, position);
    if (classAnnItems && classAnnItems.length > 0) return classAnnItems;

    return undefined;
  }

  private provideQualifierCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    const afterCursor = lineText.slice(position.character);

    const qualMatch = beforeCursor.match(/@Qualifier\s*\(\s*(?:value\s*=\s*)?"([A-Za-z0-9_.\-]*)$/);
    if (!qualMatch) return undefined;

    const typed = qualMatch[1];
    const tailLen = (afterCursor.match(/^[A-Za-z0-9_.\-]*/) ?? [''])[0].length;
    const replaceRange = new vscode.Range(
      position.line,
      beforeCursor.length - typed.length,
      position.line,
      beforeCursor.length + tailLen
    );

    const lines = document.getText().split(/\r?\n/);
    const expectedType = inferQualifierInjectionType(lines, position.line, position.character);
    const allBeans = this.index.getBeans();
    const autoBeans = this.index.getAutoCreatedBeans();

    const matchesExpectedType = (typeName: string, superTypes: string[]): boolean => {
      if (!expectedType) return false;
      if (typeName === expectedType) return true;
      return superTypes.some((st) => st === expectedType || st.endsWith(`.${expectedType}`));
    };

    const matchedUser = expectedType
      ? allBeans.filter((b) => matchesExpectedType(b.typeName, b.superTypes))
      : [];
    const matchedAuto = expectedType
      ? autoBeans.filter((ab) => ab.typeName === expectedType)
      : [];

    // Also collect explicit qualifier names already used across the workspace for this type
    const useFiltered = matchedUser.length > 0 || matchedAuto.length > 0;
    const userPool = useFiltered ? matchedUser : allBeans;
    const autoPool = useFiltered ? matchedAuto : [];

    const items: vscode.CompletionItem[] = [];
    const seen = new Set<string>();

    for (const b of userPool) {
      const namesToSuggest = [b.beanName, ...(b.qualifiers ?? [])];
      for (const qName of namesToSuggest) {
        if (seen.has(qName)) continue;
        seen.add(qName);
        const isCustomQual = qName !== b.beanName;
        const item = new vscode.CompletionItem(qName, vscode.CompletionItemKind.Reference);
        item.range = replaceRange;
        item.insertText = qName;
        item.sortText = `0_${isCustomQual ? '0' : '1'}_${qName}`;
        item.detail = `${useFiltered ? '✓ Type match • ' : ''}${isCustomQual ? '@Qualifier • ' : ''}@${b.stereotype} ${b.typeName}`;
        item.documentation = new vscode.MarkdownString(
          `**Spring Bean \`${b.beanName}\`** (\`@${b.stereotype}\` \`${b.fqn}\`)${
            isCustomQual ? ` — matched via \`@Qualifier("${qName}")\`` : ''
          }${b.isPrimary ? ' — `@Primary`' : ''}`
        );
        items.push(item);
      }
    }

    for (const ab of autoPool) {
      if (seen.has(ab.beanName)) continue;
      seen.add(ab.beanName);
      const item = new vscode.CompletionItem(ab.beanName, vscode.CompletionItemKind.Reference);
      item.range = replaceRange;
      item.insertText = ab.beanName;
      item.sortText = `1_${ab.beanName}`;
      item.detail = `Auto-Created • ${ab.typeName} (${ab.starterHint})`;
      item.documentation = new vscode.MarkdownString(`**Auto-Created Bean** \`${ab.fqn}\``);
      items.push(item);
    }

    return items;
  }

  private provideBeanLifecycleMethodCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    const afterCursor = lineText.slice(position.character);

    const attrMatch = beforeCursor.match(/\b(initMethod|destroyMethod)\s*=\s*"([A-Za-z0-9_]*)$/);
    if (!attrMatch) return undefined;

    // Confirm we are inside a @Bean(...) annotation (same line or up to 3 lines above)
    let beanLine = -1;
    for (let l = position.line; l >= Math.max(0, position.line - 3); l--) {
      if (/@Bean\b/.test(document.lineAt(l).text)) {
        beanLine = l;
        break;
      }
    }
    if (beanLine < 0) return undefined;

    const lines = document.getText().split(/\r?\n/);
    const returnType = extractBeanReturnTypeBelow(lines, position.line);
    if (!returnType) return undefined;

    const sourceEntries = this.index.getAllJavaFiles().map((f) => ({
      uri: f.uri,
      content: f.uri.toString() === document.uri.toString() ? document.getText() : undefined,
    }));
    const candidates = findNoArgMethodsInType(returnType, sourceEntries);
    if (candidates.length === 0) return undefined;

    const typed = attrMatch[2];
    const tailLen = (afterCursor.match(/^[A-Za-z0-9_]*/) ?? [''])[0].length;
    const replaceRange = new vscode.Range(
      position.line,
      beforeCursor.length - typed.length,
      position.line,
      beforeCursor.length + tailLen
    );

    return candidates.map((c) => {
      const item = new vscode.CompletionItem(c.methodName, vscode.CompletionItemKind.Method);
      item.range = replaceRange;
      item.insertText = c.methodName;
      item.sortText = `${c.returnType === 'void' || c.returnType === 'Unit' ? '0' : '1'}_${c.methodName}`;
      item.detail = `${c.visibility} ${c.returnType} ${c.ownerType}.${c.methodName}()`;
      item.documentation = new vscode.MarkdownString(
        `No-arg method on \`${c.ownerType}\` valid for \`@Bean(${attrMatch[1]} = "${c.methodName}")\`.`
      );
      return item;
    });
  }

  private provideSecurityAndSpelCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    const afterCursor = lineText.slice(position.character);

    // Ensure cursor is inside a double-quoted string
    let inStr = false;
    for (let i = 0; i < beforeCursor.length; i++) {
      if (beforeCursor[i] === '"' && beforeCursor[i - 1] !== '\\') inStr = !inStr;
    }
    if (!inStr) return undefined;

    const isSecurityAnn = /@(PreAuthorize|PostAuthorize|PreFilter|PostFilter)\s*\(/.test(beforeCursor);
    const isSpelAnnotation =
      isSecurityAnn ||
      /@(?:Cacheable|CacheEvict|CachePut|EventListener|TransactionalEventListener|ApplicationModuleListener|ConditionalOnExpression)\s*\(/.test(
        beforeCursor
      ) ||
      /#\{/.test(beforeCursor);
    if (!isSpelAnnotation) return undefined;

    const items: vscode.CompletionItem[] = [];
    const tailWordLen = (afterCursor.match(/^[A-Za-z0-9_.]*/) ?? [''])[0].length;

    // 1. Bean references: `@beanName` inside SpEL
    const beanRefMatch = beforeCursor.match(/@([A-Za-z0-9_]*)$/);
    if (beanRefMatch) {
      const typed = beanRefMatch[1];
      const replaceRange = new vscode.Range(
        position.line,
        beforeCursor.length - typed.length,
        position.line,
        beforeCursor.length + tailWordLen
      );
      for (const b of this.index.getBeans()) {
        const item = new vscode.CompletionItem(b.beanName, vscode.CompletionItemKind.Variable);
        item.range = replaceRange;
        item.insertText = b.beanName;
        item.sortText = `0_${b.beanName}`;
        item.detail = `Spring Bean (@${b.stereotype} ${b.typeName})`;
        item.documentation = new vscode.MarkdownString(`Invoke bean \`@${b.beanName}\` (\`${b.fqn}\`) in SpEL.`);
        items.push(item);
      }
      return items;
    }

    // 2. Method parameter references: `#paramName` inside SpEL
    const paramRefMatch = beforeCursor.match(/#([A-Za-z0-9_]*)$/);
    if (paramRefMatch) {
      const typed = paramRefMatch[1];
      const replaceRange = new vscode.Range(
        position.line,
        beforeCursor.length - typed.length,
        position.line,
        beforeCursor.length + tailWordLen
      );
      const lines = document.getText().split(/\r?\n/);
      const params = extractMethodParamsBelow(lines, position.line);
      for (const p of params) {
        const item = new vscode.CompletionItem(p, vscode.CompletionItemKind.Variable);
        item.range = replaceRange;
        item.insertText = p;
        item.sortText = `0_${p}`;
        item.detail = 'Method parameter (SpEL #param)';
        item.documentation = new vscode.MarkdownString(`References method parameter \`${p}\` via \`#${p}\`.`);
        items.push(item);
      }
      if (items.length > 0) return items;
    }

    // 3. Spring Security SpEL built-ins + method params + @beans
    if (isSecurityAnn) {
      const wordMatch = beforeCursor.match(/([A-Za-z_][A-Za-z0-9_.]*)$/);
      const typed = wordMatch?.[1] ?? '';
      const replaceRange = new vscode.Range(
        position.line,
        beforeCursor.length - typed.length,
        position.line,
        beforeCursor.length + tailWordLen
      );
      const isPostOrFilter = /@(?:PostAuthorize|PreFilter|PostFilter)\b/.test(beforeCursor);

      for (const entry of SECURITY_SPEL_CATALOG) {
        if (entry.postOnly && !isPostOrFilter) continue;
        const item = new vscode.CompletionItem(entry.label, vscode.CompletionItemKind.Function);
        item.range = replaceRange;
        item.insertText = new vscode.SnippetString(entry.insertText);
        item.filterText = entry.label;
        item.sortText = `0_${entry.label}`;
        item.detail = entry.detail;
        item.documentation = new vscode.MarkdownString(entry.doc);
        items.push(item);
      }

      const lines = document.getText().split(/\r?\n/);
      for (const p of extractMethodParamsBelow(lines, position.line)) {
        const item = new vscode.CompletionItem(`#${p}`, vscode.CompletionItemKind.Variable);
        item.range = replaceRange;
        item.insertText = `#${p}`;
        item.sortText = `1_${p}`;
        item.detail = 'Method parameter (SpEL)';
        items.push(item);
      }
      return items;
    }

    return undefined;
  }

  private providePointcutCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    if (!/@(?:Before|After|Around|AfterReturning|AfterThrowing)\s*\(/.test(beforeCursor)) {
      return undefined;
    }
    let inStr = false;
    for (let i = 0; i < beforeCursor.length; i++) {
      if (beforeCursor[i] === '"' && beforeCursor[i - 1] !== '\\') inStr = !inStr;
    }
    if (!inStr) return undefined;

    const currentFileText = document.getText();
    const currentClassMatch = currentFileText.match(/\b(?:class|object)\s+([A-Za-z_]\w*)/);
    const currentClass = currentClassMatch?.[1] ?? '';

    const pointcuts = this.index.getAllJavaFiles().flatMap((f) => {
      try {
        const content =
          f.uri.toString() === document.uri.toString()
            ? currentFileText
            : fs.readFileSync(f.uri.fsPath, 'utf8');
        return extractPointcutMethodsFromContent(f.uri, content);
      } catch {
        return [];
      }
    });
    if (pointcuts.length === 0) return undefined;

    const tokenMatch = beforeCursor.match(/([A-Za-z0-9_.]*)$/);
    const typed = tokenMatch?.[1] ?? '';
    const replaceRange = new vscode.Range(
      position.line,
      beforeCursor.length - typed.length,
      position.line,
      position.character
    );

    return pointcuts.map((pc) => {
      const sameClass = pc.className === currentClass;
      const insertRef = sameClass ? `${pc.methodName}()` : `${pc.fqn}.${pc.methodName}()`;
      const item = new vscode.CompletionItem(
        sameClass ? `${pc.methodName}()` : `${pc.className}.${pc.methodName}()`,
        vscode.CompletionItemKind.Method
      );
      item.range = replaceRange;
      item.insertText = insertRef;
      item.sortText = `${sameClass ? '0' : '1'}_${pc.methodName}`;
      item.detail = `@Pointcut("${pc.expression}")`;
      item.documentation = new vscode.MarkdownString(
        `**Spring AOP \`@Pointcut\`** in \`${pc.fqn}\`\n\n\`\`\`java\n@Pointcut("${pc.expression}")\n\`\`\``
      );
      return item;
    });
  }

  private provideClassAnnotationCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    const annMatch = beforeCursor.match(/^\s*@([A-Za-z0-9_]*)$/);
    if (!annMatch) return undefined;

    // Look ahead up to 6 lines for a class/interface/record declaration
    let className: string | undefined;
    for (let l = position.line + 1; l <= Math.min(document.lineCount - 1, position.line + 6); l++) {
      const t = document.lineAt(l).text.trim();
      if (!t || t.startsWith('@') || t.startsWith('//') || t.startsWith('*')) continue;
      const clsM = t.match(/\b(?:class|interface|record|object)\s+([A-Za-z_]\w*)/);
      if (clsM) {
        className = clsM[1];
      }
      break;
    }
    if (!className) return undefined;

    const typed = annMatch[1];
    const replaceRange = new vscode.Range(
      position.line,
      beforeCursor.length - typed.length,
      position.line,
      position.character
    );

    const suggestions = suggestClassAnnotationsForName(className);
    return suggestions.map((s) => {
      const item = new vscode.CompletionItem(s.annotation, vscode.CompletionItemKind.Class);
      item.range = replaceRange;
      item.insertText = new vscode.SnippetString(s.insertText);
      item.sortText = `${String(s.priority).padStart(2, '0')}_${s.annotation}`;
      item.detail = s.priority <= 2 ? `★ Recommended for ${className} • ${s.detail}` : s.detail;
      item.documentation = new vscode.MarkdownString(`**\`@${s.annotation}\`**\n\n${s.documentation}`);
      return item;
    });
  }

  private provideJvmPropertyCompletions(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const lineText = document.lineAt(position.line).text;
    const beforeCursor = lineText.slice(0, position.character);
    const afterCursor = lineText.slice(position.character);

    const ctx = this.detectJvmPropertyContext(beforeCursor, afterCursor, position.line);
    if (!ctx) return undefined;

    const typedLower = ctx.typed.toLowerCase();
    const fullPrefix = ctx.condPrefix ? `${ctx.condPrefix.replace(/\.+$/, '')}.` : '';
    const items: vscode.CompletionItem[] = [];
    const seen = new Set<string>();

    const makeItem = (
      fullKey: string,
      opts: {
        isWorkspace: boolean;
        resolvedVal?: string;
        profile?: string;
        fileName?: string;
        type?: string;
        description?: string;
        defaultValue?: unknown;
        deprecation?: { reason?: string; replacement?: string };
      }
    ): void => {
      if (fullPrefix && !fullKey.startsWith(fullPrefix)) return;
      const insertKey = fullPrefix ? fullKey.slice(fullPrefix.length) : fullKey;
      if (!insertKey || seen.has(insertKey)) return;
      if (typedLower && !insertKey.toLowerCase().includes(typedLower) && !fullKey.toLowerCase().includes(typedLower)) {
        return;
      }
      seen.add(insertKey);

      const item = new vscode.CompletionItem(insertKey, vscode.CompletionItemKind.Property);
      item.range = ctx.replaceRange;
      item.insertText = insertKey;
      item.filterText = insertKey;
      item.sortText = `${opts.isWorkspace ? '0' : '1'}_${insertKey}`;
      if (opts.isWorkspace) {
        const valPreview = opts.resolvedVal !== undefined ? `= ${opts.resolvedVal}` : '';
        item.detail = `${valPreview}${opts.fileName ? ` (${opts.fileName})` : ''}`.trim() || 'Workspace Property';
      } else {
        item.detail = opts.type ?? 'Spring Property';
      }
      const md = new vscode.MarkdownString();
      md.appendMarkdown(`**\`${fullKey}\`**\n\n`);
      if (opts.resolvedVal !== undefined) {
        md.appendMarkdown(`- **Resolved Value:** \`${opts.resolvedVal}\`\n`);
      }
      if (opts.fileName) {
        md.appendMarkdown(`- **Source:** \`${opts.fileName}\`${opts.profile ? ` _(profile: ${opts.profile})_` : ''}\n`);
      }
      if (opts.description) {
        md.appendMarkdown(`\n${opts.description}\n`);
      }
      if (opts.defaultValue !== undefined) {
        md.appendMarkdown(`\nDefault: \`${String(opts.defaultValue)}\`\n`);
      }
      if (opts.deprecation) {
        md.appendMarkdown(
          `\n⚠️ **Deprecated**${opts.deprecation.reason ? `: ${opts.deprecation.reason}` : ''}${
            opts.deprecation.replacement ? ` — use \`${opts.deprecation.replacement}\`` : ''
          }`
        );
        item.tags = [vscode.CompletionItemTag.Deprecated];
      }
      item.documentation = md;
      items.push(item);
    };

    // 1. Workspace-defined properties first (highest relevance)
    for (const p of this.index.getLeafProperties()) {
      const meta = this.index.findPropertyMetadata(p.key);
      makeItem(p.key, {
        isWorkspace: true,
        resolvedVal: this.index.resolveProperty(p.key) ?? p.rawValue,
        profile: p.profile,
        fileName: p.fileName,
        type: meta?.type,
        description: meta?.description,
        defaultValue: meta?.defaultValue,
        deprecation: meta?.deprecation,
      });
    }

    // 2. Built-in, @ConfigurationProperties, and spring-configuration-metadata.json properties
    for (const m of this.index.getAllPropertyMetadata()) {
      makeItem(m.name, {
        isWorkspace: false,
        type: m.type,
        description: m.description,
        defaultValue: m.defaultValue,
        deprecation: m.deprecation,
      });
    }

    return items;
  }

  private detectJvmPropertyContext(
    beforeCursor: string,
    afterCursor: string,
    line: number
  ): { typed: string; replaceRange: vscode.Range; condPrefix?: string } | undefined {
    const isInsideDoubleQuotedString = (text: string): boolean => {
      let inStr = false;
      for (let i = 0; i < text.length; i++) {
        if (text[i] === '"' && text[i - 1] !== '\\') {
          inStr = !inStr;
        }
      }
      return inStr;
    };

    if (!isInsideDoubleQuotedString(beforeCursor)) {
      return undefined;
    }

    const tailKeyMatch = afterCursor.match(/^[A-Za-z0-9_.\-\[\]]*/);
    const tailLen = tailKeyMatch ? tailKeyMatch[0].length : 0;

    // 1. Inside ${...} placeholder (covers @Value("${...}"), SpEL "#{${...}}", Kotlin "\${...}", @Scheduled, @KafkaListener, etc.)
    const placeholderMatch = beforeCursor.match(/\\?\$\{([A-Za-z0-9_.\-\[\]]*)$/);
    if (placeholderMatch) {
      const typed = placeholderMatch[1];
      const startCol = beforeCursor.length - typed.length;
      const endCol = beforeCursor.length + tailLen;
      return {
        typed,
        replaceRange: new vscode.Range(line, startCol, line, endCol),
      };
    }

    // 2. Environment.getProperty("...") / getRequiredProperty("...") / containsProperty("...")
    const envPropMatch = beforeCursor.match(
      /\b(?:getProperty|getRequiredProperty|containsProperty)\s*\(\s*"([A-Za-z0-9_.\-\[\]]*)$/
    );
    if (envPropMatch) {
      const typed = envPropMatch[1];
      const startCol = beforeCursor.length - typed.length;
      const endCol = beforeCursor.length + tailLen;
      return {
        typed,
        replaceRange: new vscode.Range(line, startCol, line, endCol),
      };
    }

    // 3. @ConditionalOnProperty(... name = "..." / value = "..." / {"..."})
    if (/@ConditionalOnProperty\b/.test(beforeCursor)) {
      const condNameMatch = beforeCursor.match(
        /(?:@ConditionalOnProperty\s*\(\s*|\b(?:name|value)\s*=\s*(?:\{\s*(?:"[^"]*"\s*,\s*)*)?)"([A-Za-z0-9_.\-\[\]]*)$/
      );
      if (condNameMatch) {
        const prefixMatch = beforeCursor.match(/\bprefix\s*=\s*"([^"]*)"/);
        const typed = condNameMatch[1];
        const startCol = beforeCursor.length - typed.length;
        const endCol = beforeCursor.length + tailLen;
        return {
          typed,
          condPrefix: prefixMatch?.[1],
          replaceRange: new vscode.Range(line, startCol, line, endCol),
        };
      }
    }

    return undefined;
  }

  private resolveYamlParentPath(
    document: vscode.TextDocument,
    lineIdx: number,
    includeCurrentKey: boolean
  ): string {
    const currentRaw = document.lineAt(lineIdx).text;
    const currentIndent = currentRaw.search(/\S/);
    const effectiveIndent = currentIndent === -1 ? currentRaw.length : currentIndent;
    const segments: string[] = [];

    if (includeCurrentKey) {
      const m = currentRaw.match(/^\s*([^:#\s][^:#]*?)\s*:/);
      if (m) segments.unshift(m[1].trim().replace(/^["']|["']$/g, ''));
    }

    let targetIndent = effectiveIndent;
    for (let l = lineIdx - 1; l >= 0; l--) {
      const line = document.lineAt(l).text;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed === '---') break;
      const indent = line.search(/\S/);
      if (indent < targetIndent) {
        const keyMatch = line.match(/^\s*([^:#\s][^:#]*?)\s*:/);
        if (keyMatch) {
          segments.unshift(keyMatch[1].trim().replace(/^["']|["']$/g, ''));
          targetIndent = indent;
          if (targetIndent === 0) break;
        }
      }
    }

    return segments.join('.');
  }

  private formatDoc(m: { name: string; description?: string; defaultValue?: unknown; deprecation?: { reason?: string; replacement?: string } }): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**\`${m.name}\`**\n\n`);
    if (m.description) md.appendMarkdown(`${m.description}\n\n`);
    if (m.defaultValue !== undefined) md.appendMarkdown(`Default: \`${String(m.defaultValue)}\`\n`);
    if (m.deprecation) {
      md.appendMarkdown(
        `\n⚠️ **Deprecated**${m.deprecation.reason ? `: ${m.deprecation.reason}` : ''}${
          m.deprecation.replacement ? ` — use \`${m.deprecation.replacement}\`` : ''
        }`
      );
    }
    return md;
  }
}
