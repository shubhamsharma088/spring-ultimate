import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';
import { findInvalidSpelParamRefs } from '../navigation/springCodeHelpers';
import {
  detectDeclaredBeanScopes,
  findBeanScopeMismatches,
  findEqualsHashCodeImbalances,
  findJpaEagerRelationTraps,
  findLiteConfigInterBeanCalls,
  ScopeBeanMeta,
} from '../navigation/springInternalsHelper';
import { findScheduledCronSites } from '../navigation/springCronHelper';
import { analyzeJpaQueries } from '../navigation/jpaQueryValidator';
import {
  addRollbackForToTransactional,
  buildMissingJavaImportEdit,
  convertSynchronizedBlockToReentrantLock,
  detectPersistenceNamespace,
  disableOpenInViewOnLine,
  fixFiveFieldSpringCron,
  rewriteAnnotationToLazyFetch,
  wrapInjectionWithObjectProvider,
} from '../navigation/springQuickFixHelper';

export const CODE_UNRESOLVED_PROP = 'spring-unresolved-property';
export const CODE_DUPLICATE_ROUTE = 'spring-duplicate-route';
export const CODE_AOP_SELF_CALL = 'spring-aop-self-invocation';
export const CODE_AUTOWIRED_FIELD = 'spring-autowired-field';
export const CODE_LOMBOK_ENTITY_DATA = 'spring-lombok-entity-data';
export const CODE_REACTIVE_BLOCKING = 'spring-reactive-blocking-call';
export const CODE_CLIENT_NO_TIMEOUT = 'spring-client-no-timeout';
export const CODE_TX_EVENT_PHASE = 'spring-tx-event-phase';
export const CODE_KAFKA_NO_ERROR_HANDLER = 'spring-kafka-no-error-handler';
export const CODE_CACHE_UNBOUNDED = 'spring-cache-unbounded-default';
export const CODE_TX_PRIVATE_FINAL = 'spring-tx-private-final';
export const CODE_TX_CHECKED_EXCEPTION = 'spring-tx-checked-exception';
export const CODE_TX_IO_INSIDE = 'spring-tx-io-inside';
export const CODE_GRAPHQL_N_PLUS_ONE = 'spring-graphql-n-plus-one';
export const CODE_MODULITH_INTERNAL = 'spring-modulith-internal-import';
export const CODE_AI_BLOCKING = 'spring-ai-blocking-call';
export const CODE_AI_DEPRECATED_MODEL = 'spring-ai-deprecated-model';
export const CODE_SPEL_UNKNOWN_PARAM = 'spring-spel-unknown-param';
export const CODE_BEAN_SCOPE_MISMATCH = 'spring-bean-scope-mismatch';
export const CODE_EQUALS_HASHCODE = 'java-equals-hashcode-contract';
export const CODE_JPA_EAGER_FETCH = 'jpa-eager-fetch-trap';
export const CODE_CONFIG_LITE_INTERBEAN = 'spring-config-lite-interbean';
export const CODE_JPA_OSIV = 'jpa-osiv-enabled';
export const CODE_INVALID_CRON = 'spring-invalid-cron';
export const CODE_JPA_QUERY_PARAM = 'jpa-query-unknown-param';
export const CODE_JPA_QUERY_JOIN_FETCH_PAGEABLE = 'jpa-query-join-fetch-pageable';
export const CODE_JPA_QUERY_MISSING_MODIFYING = 'jpa-query-missing-modifying';

function normalizeRoutePath(routePath: string): string {
  return routePath.replace(/\{[^}]+\}/g, '{*}').replace(/\/+$/, '') || '/';
}

export class SpringDiagnosticsManager implements vscode.Disposable {
  private readonly collection: vscode.DiagnosticCollection;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly index: SpringIndex) {
    this.collection = vscode.languages.createDiagnosticCollection('spring-ultimate');
    this.disposables.push(
      this.collection,
      index.onDidChange(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('springUltimate.enableDiagnostics') ||
          e.affectsConfiguration('springUltimate.features')
        ) {
          this.refresh();
        }
      })
    );
  }

  public refresh(): void {
    this.collection.clear();
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('enableDiagnostics', true);
    if (!enabled) {
      return;
    }

    const perFile = new Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>();
    const pushDiag = (uri: vscode.Uri, diag: vscode.Diagnostic) => {
      const key = uri.toString();
      const entry = perFile.get(key) ?? { uri, list: [] };
      entry.list.push(diag);
      perFile.set(key, entry);
    };

    // 1. Duplicate HTTP route conflicts across the workspace
    const routeGroups = new Map<string, ReturnType<SpringIndex['getEndpoints']>>();
    const seenEndpointLoc = new Set<string>();
    for (const ep of this.index.getEndpoints()) {
      const locKey = `${ep.uri.fsPath}:${ep.line}:${ep.httpMethod}:${ep.path}`;
      if (seenEndpointLoc.has(locKey)) continue;
      seenEndpointLoc.add(locKey);
      const sig = `${ep.httpMethod} ${normalizeRoutePath(ep.path)}`;
      const list = routeGroups.get(sig) ?? [];
      list.push(ep);
      routeGroups.set(sig, list);
    }

    for (const [sig, eps] of routeGroups.entries()) {
      if (eps.length < 2) continue;
      for (const ep of eps) {
        const others = eps.filter((o) => o !== ep);
        const range = new vscode.Range(ep.line, 0, ep.line, 120);
        const diag = new vscode.Diagnostic(
          range,
          `Duplicate Spring HTTP mapping '${sig}' conflicts with ${others.map((o) => `${o.controllerClass}.${o.methodName}()`).join(', ')}.`,
          vscode.DiagnosticSeverity.Error
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_DUPLICATE_ROUTE;
        diag.relatedInformation = others.map(
          (o) =>
            new vscode.DiagnosticRelatedInformation(
              new vscode.Location(o.uri, new vscode.Range(o.line, 0, o.line, 80)),
              `Conflicting mapping in ${o.controllerClass}.${o.methodName}()`
            )
        );
        pushDiag(ep.uri, diag);
      }
    }

    // 2. Per-Java-file checks
    for (const parsed of this.index.getAllJavaFiles()) {
      // 2a. Unresolved @Value("${key}") without default fallback
      for (const u of parsed.propertyUsages) {
        if (u.kind !== 'value') continue;
        if (u.defaultValue !== undefined) continue;
        const resolved = this.index.resolveProperty(u.key);
        if (resolved !== undefined || process.env[u.key] !== undefined) continue;

        const range = new vscode.Range(u.line, u.startCol, u.line, u.endCol);
        const diag = new vscode.Diagnostic(
          range,
          `Unresolved Spring property '${u.key}' (not defined in workspace config and no default value ':...' specified).`,
          vscode.DiagnosticSeverity.Warning
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_UNRESOLVED_PROP;
        pushDiag(u.uri, diag);
      }

      // 2b. Spring AOP self-invocation trap
      for (const sc of parsed.aopSelfCalls) {
        const range = new vscode.Range(sc.line, sc.startCol, sc.line, sc.endCol);
        const diag = new vscode.Diagnostic(
          range,
          `Spring AOP self-invocation: calling @${sc.aopAnnotation} method '${sc.calleeMethod}()' directly from '${sc.callerMethod}()' inside '${sc.enclosingClass}' bypasses the Spring proxy.`,
          vscode.DiagnosticSeverity.Warning
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_AOP_SELF_CALL;
        diag.relatedInformation = [
          new vscode.DiagnosticRelatedInformation(
            new vscode.Location(sc.uri, new vscode.Range(sc.targetLine, 0, sc.targetLine, 80)),
            `@${sc.aopAnnotation} method declared here`
          ),
        ];
        pushDiag(sc.uri, diag);
      }

      // 2c. @Autowired field injection hint -> Quick Fix to constructor injection
      for (const inj of parsed.injections) {
        if (!inj.isAutowiredField) continue;
        const range = new vscode.Range(inj.line, inj.startCol, inj.line, inj.endCol);
        const diag = new vscode.Diagnostic(
          range,
          `Field injection (@Autowired) on '${inj.fieldOrParamName}' makes testing harder; prefer constructor injection.`,
          vscode.DiagnosticSeverity.Information
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_AUTOWIRED_FIELD;
        pushDiag(inj.uri, diag);
      }

      // 2d. Lombok @Data / @EqualsAndHashCode on JPA @Entity
      if (this.index.isFeatureActive('lombok')) {
        for (const lw of parsed.lombokEntityWarnings) {
          const range = new vscode.Range(lw.line, 0, lw.line, 80);
          const diag = new vscode.Diagnostic(
            range,
            `Lombok @${lw.annotation} on JPA @Entity '${lw.className}' breaks lazy-loading proxies & Set equality. Prefer @Getter/@Setter + explicit id-based equals/hashCode.`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_LOMBOK_ENTITY_DATA;
          pushDiag(lw.uri, diag);
        }
      }

      // 2e. Reactive WebFlux blocking call inside Mono/Flux/suspend handler
      if (this.index.isFeatureActive('webFlux')) {
        for (const rb of parsed.webPipeline.reactiveBlockingCalls) {
          const range = new vscode.Range(rb.line, 0, rb.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `Blocking call '${rb.expression}' inside reactive method '${rb.enclosingClass}.${rb.enclosingMethod}()' can starve Netty EventLoop threads. Offload to Schedulers.boundedElastic().`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_REACTIVE_BLOCKING;
          pushDiag(rb.uri, diag);
        }
      }

      // 2f. Outbound HTTP client created without explicit connect/read timeout
      if (this.index.isFeatureActive('outboundClients')) {
        for (const nt of parsed.outbound.noTimeoutWarnings) {
          const range = new vscode.Range(nt.line, 0, nt.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `${nt.clientKind} created via '${nt.expression}' without configured connect/read timeouts — slow upstreams can hang threads indefinitely.`,
            vscode.DiagnosticSeverity.Information
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_CLIENT_NO_TIMEOUT;
          pushDiag(nt.uri, diag);
        }
      }

      // 2g. @TransactionalEventListener DB write without Propagation.REQUIRES_NEW
      if (this.index.isFeatureActive('messaging')) {
        for (const te of parsed.messaging.txEventPhaseWarnings) {
          const range = new vscode.Range(te.line, 0, te.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `@TransactionalEventListener(phase = ${te.phase}) on '${te.enclosingClass}.${te.methodName}()' writes to a repository without @Transactional(propagation = Propagation.REQUIRES_NEW) — changes will silently not commit!`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_TX_EVENT_PHASE;
          pushDiag(te.uri, diag);
        }
      }

      // 2h. Deep @Transactional & private/final AOP method checks
      if (this.index.isFeatureActive('dataAndCaching')) {
        for (const txw of parsed.magic.deepTxWarnings) {
          const range = new vscode.Range(txw.line, 0, txw.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            txw.detail,
            txw.kind === 'checkedException'
              ? vscode.DiagnosticSeverity.Information
              : vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code =
            txw.kind === 'privateOrFinalAop'
              ? CODE_TX_PRIVATE_FINAL
              : txw.kind === 'checkedException'
                ? CODE_TX_CHECKED_EXCEPTION
                : CODE_TX_IO_INSIDE;
          pushDiag(txw.uri, diag);
        }
      }

      // 2i. GraphQL N+1 @SchemaMapping without @BatchMapping / DataLoader
      if (this.index.isFeatureActive('graphql')) {
        for (const op of parsed.graphql.operations) {
          if (!op.hasNPlusOneRisk) continue;
          const range = new vscode.Range(op.line, 0, op.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `GraphQL @SchemaMapping '${op.parentType}.${op.operationName}' resolves a nested type/list without @BatchMapping or DataLoader (N+1 resolver risk).`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_GRAPHQL_N_PLUS_ONE;
          pushDiag(op.uri, diag);
        }
      }

      // 2j. Spring AI blocking ChatClient.call() inside @Transactional or reactive event loop
      if (this.index.isFeatureActive('springAi')) {
        for (const aiw of parsed.springAi.blockingWarnings) {
          const range = new vscode.Range(aiw.line, 0, aiw.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            aiw.context === 'transactional'
              ? `Spring AI '${aiw.expression}' inside @Transactional '${aiw.enclosingClass}.${aiw.methodName}()' holds a DB connection open during multi-second LLM latency.`
              : `Blocking Spring AI '${aiw.expression}' inside reactive method '${aiw.enclosingClass}.${aiw.methodName}()' blocks Netty EventLoop — use .stream() or Schedulers.boundedElastic().`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_AI_BLOCKING;
          pushDiag(aiw.uri, diag);
        }
      }
    }

    // 3. Workspace-wide checks (gated by detected/enabled capabilities)
    if (this.index.isFeatureActive('messaging')) {
      const msgModel = this.index.getMessagingModel();
      if (!msgModel.hasKafkaErrorHandler) {
        const firstKafkaConsumer = msgModel.consumers.find((c) => c.broker === 'kafka');
        if (firstKafkaConsumer) {
          const range = new vscode.Range(firstKafkaConsumer.line, 0, firstKafkaConsumer.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `@KafkaListener detected with no DefaultErrorHandler, DeadLetterPublishingRecoverer, or @RetryableTopic in workspace — poison-pill messages may loop or be dropped.`,
            vscode.DiagnosticSeverity.Information
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_KAFKA_NO_ERROR_HANDLER;
          pushDiag(firstKafkaConsumer.uri, diag);
        }
      }
    }

    if (this.index.isFeatureActive('dataAndCaching')) {
      const magicModel = this.index.getSpringMagicModel();
      if (magicModel.cacheInsights.length > 0) {
        const firstCacheable = magicModel.cacheOps.find((c) => c.kind === 'Cacheable' || c.kind === 'CachePut');
        if (firstCacheable) {
          const range = new vscode.Range(firstCacheable.line, 0, firstCacheable.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            `${magicModel.cacheInsights[0].title}: ${magicModel.cacheInsights[0].detail}`,
            vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_CACHE_UNBOUNDED;
          pushDiag(firstCacheable.uri, diag);
        }
      }
    }

    if (this.index.isFeatureActive('modulith')) {
      const modulith = this.index.getModulithAudit();
      for (const v of modulith.violations) {
        const range = new vscode.Range(v.line, 0, v.line, 120);
        const msg =
          v.kind === 'disallowed_dependency'
            ? `Spring Modulith boundary violation: '${v.sourceFile}' imports '${v.importedType}' from module '${v.targetModule}', which is not in allowedDependencies.`
            : `Spring Modulith boundary violation: '${v.sourceFile}' imports internal type '${v.importedType}' from module '${v.targetModule}'.`;
        const diag = new vscode.Diagnostic(range, msg, vscode.DiagnosticSeverity.Error);
        diag.source = 'Spring Ultimate';
        diag.code = CODE_MODULITH_INTERNAL;
        pushDiag(v.uri, diag);
      }
    }

    if (this.index.isFeatureActive('springAi')) {
      for (const m of this.index.getSpringAiModel().configuredModels) {
        if (!m.deprecatedReason) continue;
        const range = new vscode.Range(m.line, 0, m.line, 120);
        const diag = new vscode.Diagnostic(
          range,
          `Spring AI (${m.provider}): model '${m.modelId}' is deprecated/retired. ${m.deprecatedReason}`,
          vscode.DiagnosticSeverity.Warning
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_AI_DEPRECATED_MODEL;
        pushDiag(m.uri, diag);
      }
    }

    // SpEL #paramName mismatch + interview-grade static trap checks across Java files (prefer open unsaved buffers)
    const openDocsByPath = new Map(
      vscode.workspace.textDocuments.map((d) => [d.uri.fsPath, d.getText()])
    );
    const allScopesByType = new Map<string, ScopeBeanMeta>();
    for (const jf of this.index.getAllJavaFiles()) {
      let content: string;
      try {
        content = openDocsByPath.get(jf.uri.fsPath) ?? fs.readFileSync(jf.uri.fsPath, 'utf8');
      } catch {
        continue;
      }
      for (const [k, v] of detectDeclaredBeanScopes(content).entries()) {
        allScopesByType.set(k, v);
      }
      for (const w of findInvalidSpelParamRefs(content)) {
        const range = new vscode.Range(w.line, w.startCol, w.line, w.endCol);
        const diag = new vscode.Diagnostic(
          range,
          `Unknown SpEL parameter '#${w.paramName}' in @${w.annotation} — declared method parameters are: ${w.availableParams.join(', ')}.`,
          vscode.DiagnosticSeverity.Warning
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_SPEL_UNKNOWN_PARAM;
        pushDiag(jf.uri, diag);
      }
      const staticWarnings = [
        ...findEqualsHashCodeImbalances(content),
        ...findJpaEagerRelationTraps(content),
        ...findLiteConfigInterBeanCalls(content),
      ];
      for (const sw of staticWarnings) {
        const range = new vscode.Range(sw.line, 0, sw.line, 120);
        const diag = new vscode.Diagnostic(
          range,
          sw.message,
          sw.severity === 'warning'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information
        );
        diag.source = 'Spring Ultimate';
        diag.code = sw.code;
        pushDiag(jf.uri, diag);
      }

      // @Scheduled(cron = "...") 5-field Unix cron & invalid cron syntax validation
      for (const cronSite of findScheduledCronSites(content)) {
        if (!cronSite.analysis.valid && cronSite.analysis.error) {
          const range = new vscode.Range(cronSite.line, cronSite.startCol, cronSite.line, cronSite.endCol);
          const diag = new vscode.Diagnostic(
            range,
            cronSite.analysis.error,
            vscode.DiagnosticSeverity.Error
          );
          diag.source = 'Spring Ultimate';
          diag.code = CODE_INVALID_CRON;
          pushDiag(jf.uri, diag);
        }
      }

      // @Query JPQL/SQL param validation, JOIN FETCH + Pageable, and missing @Modifying
      for (const qSum of analyzeJpaQueries(content)) {
        for (const qf of qSum.findings) {
          const range = new vscode.Range(qf.line, 0, qf.line, 120);
          const diag = new vscode.Diagnostic(
            range,
            qf.message,
            qf.severity === 'error'
              ? vscode.DiagnosticSeverity.Error
              : vscode.DiagnosticSeverity.Warning
          );
          diag.source = 'Spring Ultimate';
          diag.code = qf.code;
          pushDiag(jf.uri, diag);
        }
      }
    }

    // Bean scope mismatch detection (singleton injecting prototype/request/session bean directly)
    if (allScopesByType.size > 0) {
      for (const jf of this.index.getAllJavaFiles()) {
        const mismatches = findBeanScopeMismatches(allScopesByType, jf.injections);
        for (const sw of mismatches) {
          const range = new vscode.Range(sw.line, 0, sw.line, 120);
          const diag = new vscode.Diagnostic(range, sw.message, vscode.DiagnosticSeverity.Warning);
          diag.source = 'Spring Ultimate';
          diag.code = CODE_BEAN_SCOPE_MISMATCH;
          pushDiag(jf.uri, diag);
        }
      }
    }

    // Warn on explicit spring.jpa.open-in-view=true in config files (OSIV connection-pool trap)
    for (const propDef of this.index.getPropertyDefinitions('spring.jpa.open-in-view')) {
      if (propDef.rawValue.trim().toLowerCase() === 'true') {
        const range = new vscode.Range(propDef.line, propDef.startCol, propDef.line, propDef.endCol);
        const diag = new vscode.Diagnostic(
          range,
          'spring.jpa.open-in-view is enabled (OSIV): JDBC connections remain open during controller & JSON serialization, risking HikariCP exhaustion and hidden N+1 lazy queries. Prefer setting it to false.',
          vscode.DiagnosticSeverity.Information
        );
        diag.source = 'Spring Ultimate';
        diag.code = CODE_JPA_OSIV;
        pushDiag(propDef.uri, diag);
      }
    }

    for (const { uri, list } of perFile.values()) {
      this.collection.set(uri, list);
    }
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

export class SpringCodeActionProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
    vscode.CodeActionKind.RefactorRewrite,
  ];

  constructor(private readonly index: SpringIndex) {}

  public provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diag of context.diagnostics) {
      if (diag.source !== 'Spring Ultimate') continue;

      if (diag.code === CODE_UNRESOLVED_PROP) {
        const propKey = document.getText(diag.range);
        const cfgUri = this.index.getPrimaryConfigFileUri();
        if (propKey && cfgUri) {
          const action = new vscode.CodeAction(
            `Spring Ultimate: Add '${propKey}' to ${cfgUri.path.split('/').pop()}`,
            vscode.CodeActionKind.QuickFix
          );
          action.diagnostics = [diag];
          action.isPreferred = true;
          action.command = {
            command: 'springUltimate.addMissingProperty',
            title: 'Add Property to Config',
            arguments: [propKey, cfgUri],
          };
          actions.push(action);
        }
      }

      if (diag.code === CODE_AUTOWIRED_FIELD) {
        const lineText = document.lineAt(diag.range.start.line).text;
        const fieldMatch = lineText.match(/^\s*(?:@Autowired\s+)?(private|protected|public)?\s*([\w.<>?,\s\[\]]+?)\s+(\w+)\s*;/);
        if (fieldMatch) {
          const visibility = fieldMatch[1] || 'private';
          const fieldType = fieldMatch[2].trim();
          const fieldName = fieldMatch[3];
          const action = this.buildConstructorInjectionFix(
            document,
            diag,
            visibility,
            fieldType,
            fieldName
          );
          if (action) actions.push(action);
        }
      }

      if (diag.code === CODE_JPA_EAGER_FETCH) {
        const lineObj = document.lineAt(diag.range.start.line);
        const rewritten = rewriteAnnotationToLazyFetch(lineObj.text);
        if (rewritten && rewritten !== lineObj.text) {
          const act = new vscode.CodeAction(
            'Spring Ultimate: Switch JPA relation to fetch = FetchType.LAZY',
            vscode.CodeActionKind.QuickFix
          );
          act.diagnostics = [diag];
          act.isPreferred = true;
          act.edit = new vscode.WorkspaceEdit();
          act.edit.replace(document.uri, lineObj.range, rewritten);
          const src = document.getText();
          const impEdit = buildMissingJavaImportEdit(
            src,
            `${detectPersistenceNamespace(src)}.FetchType`,
            document.languageId === 'kotlin'
          );
          if (impEdit) {
            act.edit.insert(document.uri, new vscode.Position(impEdit.line, 0), impEdit.text);
          }
          actions.push(act);
        }
      }

      if (diag.code === CODE_TX_CHECKED_EXCEPTION) {
        const isKotlin = document.languageId === 'kotlin';
        for (let ln = Math.max(0, diag.range.start.line - 3); ln <= diag.range.start.line; ln++) {
          const lineObj = document.lineAt(ln);
          const rewritten = addRollbackForToTransactional(lineObj.text, isKotlin);
          if (rewritten) {
            const act = new vscode.CodeAction(
              isKotlin
                ? 'Spring Ultimate: Add rollbackFor = [Exception::class] to @Transactional'
                : 'Spring Ultimate: Add rollbackFor = Exception.class to @Transactional',
              vscode.CodeActionKind.QuickFix
            );
            act.diagnostics = [diag];
            act.isPreferred = true;
            act.edit = new vscode.WorkspaceEdit();
            act.edit.replace(document.uri, lineObj.range, rewritten);
            actions.push(act);
            break;
          }
        }
      }

      if (diag.code === CODE_BEAN_SCOPE_MISMATCH) {
        const lineObj = document.lineAt(diag.range.start.line);
        const targetM = diag.message.match(/bean '([A-Za-z0-9_]+)' \(/);
        if (targetM) {
          const rewritten = wrapInjectionWithObjectProvider(lineObj.text, targetM[1]);
          if (rewritten) {
            const act = new vscode.CodeAction(
              `Spring Ultimate: Wrap '${targetM[1]}' in ObjectProvider<${targetM[1]}>`,
              vscode.CodeActionKind.QuickFix
            );
            act.diagnostics = [diag];
            act.isPreferred = true;
            act.edit = new vscode.WorkspaceEdit();
            act.edit.replace(document.uri, lineObj.range, rewritten);
            const impEdit = buildMissingJavaImportEdit(
              document.getText(),
              'org.springframework.beans.factory.ObjectProvider',
              document.languageId === 'kotlin'
            );
            if (impEdit) {
              act.edit.insert(document.uri, new vscode.Position(impEdit.line, 0), impEdit.text);
            }
            actions.push(act);
          }
        }
      }

      if (diag.code === CODE_JPA_OSIV) {
        const lineObj = document.lineAt(diag.range.start.line);
        const rewritten = disableOpenInViewOnLine(lineObj.text);
        if (rewritten) {
          const act = new vscode.CodeAction(
            'Spring Ultimate: Disable OSIV (set open-in-view to false)',
            vscode.CodeActionKind.QuickFix
          );
          act.diagnostics = [diag];
          act.isPreferred = true;
          act.edit = new vscode.WorkspaceEdit();
          act.edit.replace(document.uri, lineObj.range, rewritten);
          actions.push(act);
        }
      }

      if (diag.code === CODE_INVALID_CRON) {
        const lineObj = document.lineAt(diag.range.start.line);
        const rewritten = fixFiveFieldSpringCron(lineObj.text);
        if (rewritten) {
          const act = new vscode.CodeAction(
            "Spring Ultimate: Prepend '0 ' to convert 5-field Unix cron to 6-field Spring cron",
            vscode.CodeActionKind.QuickFix
          );
          act.diagnostics = [diag];
          act.isPreferred = true;
          act.edit = new vscode.WorkspaceEdit();
          act.edit.replace(document.uri, lineObj.range, rewritten);
          actions.push(act);
        }
      }
    }

    // Refactor Code Action: convert `synchronized (lock) { ... }` block to `ReentrantLock` try/finally
    if (document.languageId === 'java') {
      const syncLine = document.lineAt(range.start.line);
      if (/\bsynchronized\s*\([^)]+\)\s*\{/.test(syncLine.text)) {
        const endLine = this.findMatchingBraceLine(document, range.start.line);
        if (endLine !== undefined && endLine - range.start.line <= 60) {
          const blockRange = new vscode.Range(
            range.start.line,
            0,
            endLine,
            document.lineAt(endLine).text.length
          );
          const converted = convertSynchronizedBlockToReentrantLock(document.getText(blockRange));
          if (converted) {
            const act = new vscode.CodeAction(
              'Spring Ultimate: Refactor synchronized block to ReentrantLock (Virtual Thread safe)',
              vscode.CodeActionKind.RefactorRewrite
            );
            act.edit = new vscode.WorkspaceEdit();
            act.edit.replace(document.uri, blockRange, converted);
            const impEdit = buildMissingJavaImportEdit(
              document.getText(),
              'java.util.concurrent.locks.ReentrantLock',
              false
            );
            if (impEdit) {
              act.edit.insert(document.uri, new vscode.Position(impEdit.line, 0), impEdit.text);
            }
            actions.push(act);
          }
        }
      }
    }

    return actions;
  }

  private findMatchingBraceLine(
    document: vscode.TextDocument,
    startLine: number
  ): number | undefined {
    let depth = 0;
    let sawOpen = false;
    for (let ln = startLine; ln < Math.min(document.lineCount, startLine + 80); ln++) {
      const txt = document.lineAt(ln).text;
      for (const ch of txt) {
        if (ch === '{') {
          depth++;
          sawOpen = true;
        } else if (ch === '}' && sawOpen) {
          depth--;
          if (depth === 0) return ln;
        }
      }
    }
    return undefined;
  }

  private buildConstructorInjectionFix(
    document: vscode.TextDocument,
    diag: vscode.Diagnostic,
    visibility: string,
    fieldType: string,
    fieldName: string
  ): vscode.CodeAction | undefined {
    const fieldLineIdx = diag.range.start.line;
    const text = document.getText();
    const classMatch = text.match(/\bclass\s+(\w+)/);
    if (!classMatch) return undefined;
    const className = classMatch[1];

    const edit = new vscode.WorkspaceEdit();

    // 1. Remove standalone @Autowired line right above if present
    if (fieldLineIdx > 0 && /^\s*@Autowired(?:\([^)]*\))?\s*$/.test(document.lineAt(fieldLineIdx - 1).text)) {
      edit.delete(document.uri, new vscode.Range(fieldLineIdx - 1, 0, fieldLineIdx, 0));
    }

    // 2. Make the field `private final ...` and strip inline `@Autowired`
    const originalLine = document.lineAt(fieldLineIdx).text;
    const indent = originalLine.match(/^(\s*)/)?.[1] ?? '    ';
    const updatedField = `${indent}${visibility} final ${fieldType} ${fieldName};`;
    edit.replace(
      document.uri,
      new vscode.Range(fieldLineIdx, 0, fieldLineIdx, originalLine.length),
      updatedField
    );

    // 3. Insert constructor right below field if no constructor exists yet, or append param to existing constructor
    const ctorRegex = new RegExp(`(public|protected|private)?\\s*${className}\\s*\\(([^)]*)\\)\\s*\\{`);
    const ctorMatch = ctorRegex.exec(text);
    if (ctorMatch) {
      const openParenPos = text.indexOf('(', ctorMatch.index);
      const closeParenPos = text.indexOf(')', openParenPos);
      const bracePos = text.indexOf('{', closeParenPos);
      const existingParams = ctorMatch[2].trim();
      const paramInsert = existingParams ? `, ${fieldType} ${fieldName}` : `${fieldType} ${fieldName}`;
      edit.insert(document.uri, document.positionAt(closeParenPos), paramInsert);
      edit.insert(document.uri, document.positionAt(bracePos + 1), `\n${indent}    this.${fieldName} = ${fieldName};`);
    } else {
      const insertPos = new vscode.Position(fieldLineIdx + 1, 0);
      const ctorSnippet = `\n${indent}public ${className}(${fieldType} ${fieldName}) {\n${indent}    this.${fieldName} = ${fieldName};\n${indent}}\n`;
      edit.insert(document.uri, insertPos, ctorSnippet);
    }

    const action = new vscode.CodeAction(
      `Spring Ultimate: Convert '${fieldName}' to constructor injection`,
      vscode.CodeActionKind.QuickFix
    );
    action.diagnostics = [diag];
    action.edit = edit;
    action.isPreferred = true;
    return action;
  }
}

export async function addPropertyToConfigFile(propKey: string, cfgUri: vscode.Uri): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(cfgUri);
  const edit = new vscode.WorkspaceEdit();
  const isProperties = cfgUri.fsPath.toLowerCase().endsWith('.properties');

  let snippet: string;
  if (isProperties) {
    snippet = `\n${propKey}=TODO_VALUE\n`;
  } else {
    const parts = propKey.split('.');
    const lines = parts.map((seg, idx) => `${'  '.repeat(idx)}${seg}:${idx === parts.length - 1 ? ' "TODO_VALUE"' : ''}`);
    snippet = `\n${lines.join('\n')}\n`;
  }

  const endLine = Math.max(0, doc.lineCount - 1);
  const endPos = new vscode.Position(endLine, doc.lineAt(endLine).text.length);
  edit.insert(cfgUri, endPos, snippet);
  await vscode.workspace.applyEdit(edit);
  const editor = await vscode.window.showTextDocument(doc);
  const lastLine = Math.max(0, doc.lineCount - 2);
  editor.revealRange(new vscode.Range(lastLine, 0, lastLine, 0));
}
