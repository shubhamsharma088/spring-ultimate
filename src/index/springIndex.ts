import * as vscode from 'vscode';
import * as path from 'path';
import { logger } from '../utils/logger';
import {
  buildExcludeGlob,
  buildIgnoreSegments,
  DEFAULT_INDEX_EXCLUDES,
  DEFAULT_MAX_INDEX_FILES,
  hashContent,
  IndexTimings,
  normalizeExcludePatterns,
  processInChunks,
  shouldIgnorePath,
} from './fileScanner';
import { buildBeanDependencyGraph } from './graphBuilder';
import {
  parsePropertiesConfig,
  parseYamlConfig,
  PropertyPlaceholderRef,
  resolvePlaceholders,
  SpringPropertyDef,
  toCanonicalSpringPropertyKey,
} from './yamlParser';
import {
  ContextBoundaryDef,
  ExecutorDef,
  FileConcurrencyFacts,
  LockUsageDef,
  ThreadHopDef,
} from './concurrencyParser';
import {
  ApplicationModuleDef,
  BeanConditionDef,
  CacheOpDef,
  DeepTxWarning,
  DerivedQueryDef,
  JpaEntityDef,
  JpaQueryDef,
  SecurityRuleDef,
} from './springMagicParser';
import {
  ExceptionHandlerDef,
  ReactiveBlockingCallDef,
  WebMiddlewareDef,
  WebSocketEndpointDef,
} from './webPipelineParser';
import {
  ClientNoTimeoutWarning,
  GatewayRouteDef,
  HttpServiceGroupDef,
  OutboundClientDef,
  parseGatewayRoutesFromProperties,
  RefreshScopeBeanDef,
} from './outboundClientParser';
import {
  MessageConsumerDef,
  MessageProducerDef,
  MessagingBroker,
  TxEventPhaseWarning,
} from './messagingParser';
import {
  parseFlywayMigration,
  parseLiquibaseChangelog,
  SchemaMigrationDef,
} from './migrationParser';
import { BatchJobDef, BatchStepDef, FileBatchFacts } from './batchParser';
import {
  GraphQlOperationDef,
  GraphQlSchemaTypeDef,
  parseGraphQlSchemaFile,
} from './graphqlParser';
import { GrpcRpcDef, GrpcServiceImplDef, parseProtoFile } from './grpcParser';
import {
  detectSpringAiModelFromProperty,
  SpringAiBlockingWarning,
  SpringAiComponentDef,
  SpringAiConfiguredModel,
} from './springAiParser';
import { computeTestContextAudit, SpringTestSuiteDef, TestContextAudit } from './testParser';
import {
  FEATURE_CATALOG,
  FeatureFlagConfig,
  FeatureFlagMode,
  isFeatureEnabledByConfig,
  readFeatureFlagsFromVscode,
  shouldRunParser,
  SpringFeatureKey,
} from '../config/featureFlags';
import {
  AutoCreatedBeanDef,
  classifyLiveBeanCategory,
  inferAutoCreatedBeans,
} from './autoBeansCatalog';
import {
  AopSelfCall,
  JavaTypeSchema,
  ParsedJavaFile,
  parseJavaFile,
  SpringAsyncTrigger,
  SpringBeanDef,
  SpringBeanInjection,
  SpringBootAppDef,
  SpringEndpoint,
  SpringPropertyUsage,
} from './javaParser';
import { parseKotlinFile } from './kotlinParser';
import {
  BUILTIN_SPRING_METADATA,
  camelToKebab,
  parseConfigurationMetadataJson,
  SpringPropertyMetadata,
} from './metadataLoader';
import { ComposeFileDef, parseDockerCompose } from './composeParser';
import { normalizeServerRoute, parseUiFlows, UiApiCall } from './uiFlowParser';
import { ParsedBuildFile, parseGradleBuild, parseMavenPom } from './dependencyParser';
import { JAVA_SPRING_LIB_CATALOG, matchCatalogForDependency } from './javaLibCatalog';
import { enrichBeansWithMetaAndInherited, readSourceContentsForUris } from './metaAnnotationResolver';
import {
  buildAvailableProjectModules,
  isPathInModule,
  selectModuleScopedBuildFiles,
  WorkspaceProjectModule,
} from './moduleScopeHelper';

export class SpringIndex implements vscode.Disposable {
  private readonly javaFiles = new Map<string, ParsedJavaFile>();
  private readonly configFiles = new Map<
    string,
    { properties: SpringPropertyDef[]; placeholders: PropertyPlaceholderRef[] }
  >();
  private readonly metadataFiles = new Map<string, SpringPropertyMetadata[]>();
  private readonly composeFiles = new Map<string, ComposeFileDef>();
  private readonly uiFiles = new Map<string, UiApiCall[]>();
  private readonly buildFiles = new Map<string, ParsedBuildFile>();
  private readonly migrationFiles = new Map<string, SchemaMigrationDef[]>();
  private readonly graphqlSchemaFiles = new Map<string, GraphQlSchemaTypeDef[]>();
  private readonly protoFiles = new Map<string, GrpcRpcDef[]>();
  private readonly fileHashes = new Map<string, string>();
  private excludePatterns: string[] = [...DEFAULT_INDEX_EXCLUDES];
  private excludeGlob: string = buildExcludeGlob(DEFAULT_INDEX_EXCLUDES);
  private ignoreSegments: string[] = buildIgnoreSegments(DEFAULT_INDEX_EXCLUDES);
  private maxFilesPerCategory: number = DEFAULT_MAX_INDEX_FILES;
  private lastTimings: IndexTimings | undefined;
  private uiScanGeneration = 0;

  private readonly _onDidChange = new vscode.EventEmitter<void>();
  public readonly onDidChange = this._onDidChange.event;

  private readonly _onDidChangeEndpointConfig = new vscode.EventEmitter<void>();
  public readonly onDidChangeEndpointConfig = this._onDidChangeEndpointConfig.event;

  private readonly disposables: vscode.Disposable[] = [this._onDidChange, this._onDidChangeEndpointConfig];
  private customBaseUrl: string | undefined;
  private detectedBaseUrl: string | undefined;
  private runtimeActuatorAuth: string | undefined;
  private activeProfile = 'default';
  private activeModuleDir: string | undefined;
  private featureFlags: FeatureFlagConfig = readFeatureFlagsFromVscode();
  private liveRuntimeBeans: Array<{ name: string; type: string; scope?: string; context: string }> | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private readonly docEditTimers = new Map<string, NodeJS.Timeout>();
  private lastKnownActuatorUrl = '';

  // Lazy per-revision caches — invalidated in O(1) whenever any indexed map or profile changes
  private cachedBeans: SpringBeanDef[] | undefined;
  private cachedAutoBeans: AutoCreatedBeanDef[] | undefined;
  private cachedEndpoints: SpringEndpoint[] | undefined;
  private cachedAllInjections: SpringBeanInjection[] | undefined;
  private cachedGraph:
    | {
        nodes: SpringBeanDef[];
        edges: Array<{ from: string; to: string; field: string }>;
        cycles: string[][];
      }
    | undefined;
  private cachedAllProperties: SpringPropertyDef[] | undefined;
  private cachedPropsByKey: Map<string, SpringPropertyDef[]> | undefined;
  private cachedPropsByCanonicalKey: Map<string, SpringPropertyDef[]> | undefined;
  private cachedMetadata: SpringPropertyMetadata[] | undefined;
  private cachedMetadataMap: Map<string, SpringPropertyMetadata> | undefined;
  private cachedUiFlows: Array<{ call: UiApiCall; matchedEndpoint?: SpringEndpoint }> | undefined;
  private cachedConcurrency: ReturnType<SpringIndex['computeConcurrencyModel']> | undefined;
  private cachedMagic: ReturnType<SpringIndex['computeSpringMagicModel']> | undefined;
  private cachedWebPipeline: ReturnType<SpringIndex['computeWebPipelineModel']> | undefined;
  private cachedOutbound: ReturnType<SpringIndex['computeOutboundModel']> | undefined;
  private cachedMessaging: ReturnType<SpringIndex['computeMessagingModel']> | undefined;
  private cachedMigrations: SchemaMigrationDef[] | undefined;
  private cachedBatch: ReturnType<SpringIndex['computeBatchModel']> | undefined;
  private cachedGraphQl: ReturnType<SpringIndex['computeGraphQlModel']> | undefined;
  private cachedGrpc: ReturnType<SpringIndex['computeGrpcModel']> | undefined;
  private cachedSpringAi: ReturnType<SpringIndex['computeSpringAiModel']> | undefined;
  private cachedTestAudit: TestContextAudit | undefined;
  private cachedModulith: ReturnType<SpringIndex['computeModulithAudit']> | undefined;
  private cachedFeatureStatus:
    | Array<{
        key: SpringFeatureKey;
        label: string;
        description: string;
        mode: FeatureFlagMode;
        detected: boolean;
        active: boolean;
      }>
    | undefined;

  private invalidateCache(): void {
    this.cachedBeans = undefined;
    this.cachedAutoBeans = undefined;
    this.cachedEndpoints = undefined;
    this.cachedAllInjections = undefined;
    this.cachedGraph = undefined;
    this.cachedAllProperties = undefined;
    this.cachedPropsByKey = undefined;
    this.cachedPropsByCanonicalKey = undefined;
    this.cachedMetadata = undefined;
    this.cachedMetadataMap = undefined;
    this.cachedUiFlows = undefined;
    this.cachedConcurrency = undefined;
    this.cachedMagic = undefined;
    this.cachedWebPipeline = undefined;
    this.cachedOutbound = undefined;
    this.cachedMessaging = undefined;
    this.cachedMigrations = undefined;
    this.cachedBatch = undefined;
    this.cachedGraphQl = undefined;
    this.cachedGrpc = undefined;
    this.cachedSpringAi = undefined;
    this.cachedTestAudit = undefined;
    this.cachedModulith = undefined;
    this.cachedFeatureStatus = undefined;
  }

  public getFeatureFlags(): FeatureFlagConfig {
    return { ...this.featureFlags };
  }

  public reloadFeatureFlags(): void {
    this.featureFlags = readFeatureFlagsFromVscode();
    this.invalidateCache();
  }

  public getFeatureStatus() {
    if (this.cachedFeatureStatus) return this.cachedFeatureStatus;
    const depHay = this.getBuildFiles()
      .flatMap((b) => b.dependencies.map((d) => `${d.groupId}:${d.artifactId}`.toLowerCase()))
      .join(' ');
    const files = this.getScopedJavaFiles();

    const detectedMap: Record<SpringFeatureKey, boolean> = {
      lombok:
        depHay.includes('lombok') ||
        files.some(
          (f) =>
            f.lombokEntityWarnings.length > 0 ||
            f.injections.some((i) => i.injectionKind === 'lombokConstructor')
        ),
      webFlux:
        depHay.includes('webflux') ||
        depHay.includes('reactor-netty') ||
        files.some((f) => f.webPipeline.isReactiveFile || f.endpoints.some((e) => e.isReactive)),
      webPipeline: files.some(
        (f) =>
          f.webPipeline.exceptionHandlers.length > 0 ||
          f.webPipeline.middlewares.length > 0 ||
          f.webPipeline.webSockets.length > 0
      ),
      outboundClients:
        depHay.includes('openfeign') ||
        depHay.includes('cloud-starter-gateway') ||
        this.getLeafProperties().some((p) => p.key.startsWith('spring.cloud.gateway.')) ||
        files.some(
          (f) =>
            f.outbound.clients.length > 0 ||
            f.outbound.gatewayRoutes.length > 0 ||
            f.outbound.refreshScopeBeans.length > 0
        ),
      messaging:
        /(?:spring-kafka|spring-amqp|spring-rabbit|spring-jms|spring-cloud-stream|spring-cloud-aws-sqs)/.test(depHay) ||
        files.some((f) => f.messaging.producers.length > 0 || f.messaging.consumers.length > 0),
      dataAndCaching:
        /(?:spring-boot-starter-data-|spring-boot-starter-cache|caffeine|ehcache|spring-jdbc)/.test(depHay) ||
        files.some(
          (f) =>
            f.magic.entities.length > 0 ||
            f.magic.derivedQueries.length > 0 ||
            f.magic.cacheOps.length > 0 ||
            f.magic.deepTxWarnings.length > 0
        ),
      migrations:
        /(?:flyway|liquibase)/.test(depHay) || this.migrationFiles.size > 0,
      batch:
        depHay.includes('spring-boot-starter-batch') ||
        depHay.includes('spring-batch') ||
        files.some(
          (f) => f.batch.jobs.length > 0 || f.batch.steps.length > 0 || f.batch.components.length > 0
        ),
      graphql:
        depHay.includes('graphql') ||
        this.graphqlSchemaFiles.size > 0 ||
        files.some((f) => f.graphql.operations.length > 0),
      grpc:
        depHay.includes('grpc') ||
        this.protoFiles.size > 0 ||
        files.some((f) => f.grpc.services.length > 0),
      springAi:
        depHay.includes('spring-ai') ||
        this.getLeafProperties().some((p) => p.key.toLowerCase().startsWith('spring.ai.')) ||
        files.some(
          (f) =>
            f.springAi.components.length > 0 ||
            f.springAi.blockingWarnings.length > 0 ||
            f.springAi.inlineModels.length > 0
        ),
      testIntelligence: files.some((f) => Boolean(f.testSuite)),
      modulith:
        depHay.includes('spring-modulith') ||
        files.some((f) => f.magic.applicationModules.length > 0),
      resilience4j:
        depHay.includes('resilience4j') ||
        this.getLeafProperties().some((p) => p.key.toLowerCase().startsWith('resilience4j.')),
      security:
        /(?:spring-security|spring-boot-starter-security|spring-boot-starter-oauth2)/.test(depHay) ||
        this.getLeafProperties().some((p) => p.key.toLowerCase().startsWith('spring.security.')) ||
        files.some((f) => f.magic.securityRules.length > 0),
      extendedActuator:
        depHay.includes('spring-boot-starter-actuator') ||
        this.getLeafProperties().some((p) => p.key.startsWith('management.endpoints')),
    };

    this.cachedFeatureStatus = FEATURE_CATALOG.map((meta) => {
      const mode = this.featureFlags[meta.key] ?? 'auto';
      const detected = detectedMap[meta.key];
      return {
        key: meta.key,
        label: meta.label,
        description: meta.description,
        mode,
        detected,
        active: isFeatureEnabledByConfig(this.featureFlags, meta.key, detected),
      };
    });
    return this.cachedFeatureStatus;
  }

  public isFeatureActive(key: SpringFeatureKey): boolean {
    const entry = this.getFeatureStatus().find((f) => f.key === key);
    return entry ? entry.active : false;
  }

  constructor() {
    this.reloadIndexSettings();
    this.setupWatchers();
  }

  public getLastIndexTimings(): IndexTimings | undefined {
    return this.lastTimings ? { ...this.lastTimings } : undefined;
  }

  private reloadIndexSettings(): void {
    const cfg = vscode.workspace.getConfiguration('springUltimate');
    const configuredExcludes = cfg.get<string[]>('index.exclude', DEFAULT_INDEX_EXCLUDES);
    this.excludePatterns = normalizeExcludePatterns(configuredExcludes);
    this.excludeGlob = buildExcludeGlob(this.excludePatterns);
    this.ignoreSegments = buildIgnoreSegments(this.excludePatterns);
    const maxFiles = cfg.get<number>('index.maxFiles', DEFAULT_MAX_INDEX_FILES);
    this.maxFilesPerCategory = Number.isFinite(maxFiles) && maxFiles >= 100 ? Math.floor(maxFiles) : DEFAULT_MAX_INDEX_FILES;
  }

  private setupWatchers(): void {
    // Single unified workspace watcher routed by extension/filename (avoids 5 separate OS watchers)
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');

    const handleCreateOrChange = (uri: vscode.Uri) => {
      if (this.shouldIgnore(uri)) return;
      const lower = uri.fsPath.toLowerCase();
      if (lower.endsWith('.java') || lower.endsWith('.kt')) {
        void this.indexJavaUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (this.isSpringConfigFile(uri)) {
        void this.indexConfigUri(uri).then((changed) => {
          if (changed) {
            this.checkEndpointConfigChanged();
            this.emitDebounced();
          }
        });
      } else if (this.isComposeFile(uri)) {
        void this.indexComposeUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (
        lower.endsWith('spring-configuration-metadata.json') &&
        lower.replace(/\\/g, '/').includes('/meta-inf/')
      ) {
        void this.indexMetadataUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (/(?:^|[/\\])(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(lower)) {
        void this.indexBuildUri(uri).then(() => this.emitDebounced());
      } else if (lower.endsWith('.graphqls') && shouldRunParser(this.featureFlags, 'graphql')) {
        void this.indexGraphQlSchemaUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (lower.endsWith('.proto') && shouldRunParser(this.featureFlags, 'grpc')) {
        void this.indexProtoUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (this.isMigrationFile(uri) && shouldRunParser(this.featureFlags, 'migrations')) {
        void this.indexMigrationUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      } else if (/\.(?:html|jsx?|tsx?|vue|svelte)$/.test(lower)) {
        void this.indexUiUri(uri).then((changed) => {
          if (changed) this.emitDebounced();
        });
      }
    };

    const handleDelete = (uri: vscode.Uri) => {
      const k = uri.toString();
      this.fileHashes.delete(k);
      const deleted =
        this.javaFiles.delete(k) ||
        this.configFiles.delete(k) ||
        this.composeFiles.delete(k) ||
        this.metadataFiles.delete(k) ||
        this.buildFiles.delete(k) ||
        this.migrationFiles.delete(k) ||
        this.graphqlSchemaFiles.delete(k) ||
        this.protoFiles.delete(k) ||
        this.uiFiles.delete(k);
      if (deleted) {
        this.invalidateCache();
        this.emitDebounced();
      }
    };

    this.disposables.push(
      watcher,
      watcher.onDidCreate(handleCreateOrChange),
      watcher.onDidChange(handleCreateOrChange),
      watcher.onDidDelete(handleDelete),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.shouldIgnore(e.document.uri)) return;
        const doc = e.document;
        const isJava = doc.languageId === 'java';
        const isKotlin = doc.languageId === 'kotlin' || doc.uri.fsPath.endsWith('.kt');
        const isCfg = this.isSpringConfigFile(doc.uri);
        const isCompose = this.isComposeFile(doc.uri);
        if (!isJava && !isKotlin && !isCfg && !isCompose) return;

        // Debounce per-document parsing so rapid typing never stalls the extension host
        const key = doc.uri.toString();
        const prev = this.docEditTimers.get(key);
        if (prev) clearTimeout(prev);
        this.docEditTimers.set(
          key,
          setTimeout(() => {
            this.docEditTimers.delete(key);
            const text = doc.getText();
            const digest = hashContent(text);
            if (this.fileHashes.get(key) === digest) return;
            this.fileHashes.set(key, digest);

            if (isJava || isKotlin) {
              const parsed = isKotlin
                ? parseKotlinFile(doc.uri, text, this.featureFlags)
                : parseJavaFile(doc.uri, text, this.featureFlags);
              this.enrichModuleMetadata(parsed);
              this.javaFiles.set(key, parsed);
              this.invalidateCache();
              this.emitDebounced();
            } else if (isCfg) {
              this.indexConfigContent(doc.uri, text);
              this.checkEndpointConfigChanged();
              this.emitDebounced();
            } else if (isCompose) {
              this.composeFiles.set(key, parseDockerCompose(doc.uri, text));
              this.emitDebounced();
            }
          }, 300)
        );
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('springUltimate.features')) {
          this.reloadFeatureFlags();
          void this.rebuild({ force: true });
        } else if (
          e.affectsConfiguration('springUltimate.index.exclude') ||
          e.affectsConfiguration('springUltimate.index.maxFiles')
        ) {
          this.reloadIndexSettings();
          void this.rebuild({ force: true });
        }
      })
    );
  }

  private emitDebounced(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this._onDidChange.fire();
    }, 200);
  }

  private checkEndpointConfigChanged(): void {
    const nextUrl = this.getActuatorBaseUrl();
    if (nextUrl !== this.lastKnownActuatorUrl) {
      this.lastKnownActuatorUrl = nextUrl;
      this._onDidChangeEndpointConfig.fire();
    }
  }

  private shouldIgnore(uri: vscode.Uri): boolean {
    return shouldIgnorePath(uri.fsPath, this.ignoreSegments);
  }

  public isSpringConfigFile(uri: vscode.Uri): boolean {
    const lower = uri.fsPath.toLowerCase();
    return /(?:^|[/\\])(?:application|bootstrap)(?:-[^/\\]+)?\.(?:ya?ml|properties)$/.test(lower);
  }

  public isComposeFile(uri: vscode.Uri): boolean {
    const lower = uri.fsPath.toLowerCase();
    return /(?:^|[/\\])(?:docker-)?compose(?:-[^/\\]+)?\.ya?ml$/.test(lower);
  }

  public isMigrationFile(uri: vscode.Uri): boolean {
    const norm = uri.fsPath.replace(/\\/g, '/').toLowerCase();
    return (
      (norm.includes('/db/migration/') && norm.endsWith('.sql')) ||
      (norm.includes('/db/changelog/') && /\.(xml|ya?ml|sql)$/.test(norm))
    );
  }

  private pruneMissingKeys<V>(map: Map<string, V>, activeKeys: Set<string>): void {
    for (const k of map.keys()) {
      if (!activeKeys.has(k)) {
        map.delete(k);
        this.fileHashes.delete(k);
      }
    }
  }

  public async rebuild(opts?: { force?: boolean }): Promise<void> {
    const force = Boolean(opts?.force);
    const t0 = Date.now();
    this.featureFlags = readFeatureFlagsFromVscode();
    this.reloadIndexSettings();

    if (force) {
      this.javaFiles.clear();
      this.configFiles.clear();
      this.metadataFiles.clear();
      this.composeFiles.clear();
      this.uiFiles.clear();
      this.buildFiles.clear();
      this.migrationFiles.clear();
      this.graphqlSchemaFiles.clear();
      this.protoFiles.clear();
      this.fileHashes.clear();
      this.invalidateCache();
    }

    const excl = this.excludeGlob;
    const maxFiles = this.maxFilesPerCategory;
    let filesIndexed = 0;
    let filesSkippedUnchanged = 0;
    let cancelled = false;
    let buildFilesMs = 0;
    let discoverMs = 0;
    let coreParseMs = 0;

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: 'Spring Ultimate: Indexing workspace',
        cancellable: true,
      },
      async (progress, token) => {
        // 1. Index build files first so module dirs and optional file globs can be gated
        const tBuild = Date.now();
        const buildUris = await vscode.workspace.findFiles(
          '**/{pom.xml,build.gradle,build.gradle.kts}',
          excl,
          maxFiles,
          token
        );
        if (token.isCancellationRequested) {
          cancelled = true;
          return;
        }
        this.pruneMissingKeys(this.buildFiles, new Set(buildUris.map((u) => u.toString())));
        await processInChunks(buildUris, 20, (u) => this.indexBuildUri(u), token);
        buildFilesMs = Date.now() - tBuild;

        // 2. Discover core Spring files (UI files are deferred to a background pass)
        const tDisc = Date.now();
        const emptyUris = Promise.resolve<vscode.Uri[]>([]);
        const scanMigrations = shouldRunParser(this.featureFlags, 'migrations');
        const scanGraphQl = shouldRunParser(this.featureFlags, 'graphql');
        const scanGrpc = shouldRunParser(this.featureFlags, 'grpc');

        const [
          javaUris,
          ymlUris,
          propUris,
          metaUris,
          composeUris,
          flywayUris,
          liquibaseUris,
          graphqlUris,
          protoUris,
        ] = await Promise.all([
          vscode.workspace.findFiles('**/*.{java,kt}', excl, maxFiles, token),
          vscode.workspace.findFiles('**/{application,bootstrap}*.{yml,yaml}', excl, maxFiles, token),
          vscode.workspace.findFiles('**/{application,bootstrap}*.properties', excl, maxFiles, token),
          vscode.workspace.findFiles('**/META-INF/*spring-configuration-metadata.json', excl, maxFiles, token),
          vscode.workspace.findFiles('**/{docker-compose,compose}*.{yml,yaml}', excl, maxFiles, token),
          scanMigrations ? vscode.workspace.findFiles('**/db/migration/*.sql', excl, maxFiles, token) : emptyUris,
          scanMigrations
            ? vscode.workspace.findFiles('**/db/changelog/**/*.{xml,yml,yaml,sql}', excl, maxFiles, token)
            : emptyUris,
          scanGraphQl ? vscode.workspace.findFiles('**/*.graphqls', excl, maxFiles, token) : emptyUris,
          scanGrpc ? vscode.workspace.findFiles('**/*.proto', excl, maxFiles, token) : emptyUris,
        ]);
        discoverMs = Date.now() - tDisc;

        if (token.isCancellationRequested) {
          cancelled = true;
          return;
        }

        // Prune removed files when doing incremental rebuilds
        const javaKeySet = new Set(javaUris.map((u) => u.toString()));
        this.pruneMissingKeys(this.javaFiles, javaKeySet);
        this.pruneMissingKeys(
          this.configFiles,
          new Set([...ymlUris, ...propUris].map((u) => u.toString()))
        );
        this.pruneMissingKeys(this.metadataFiles, new Set(metaUris.map((u) => u.toString())));
        this.pruneMissingKeys(this.composeFiles, new Set(composeUris.map((u) => u.toString())));
        this.pruneMissingKeys(
          this.migrationFiles,
          new Set([...flywayUris, ...liquibaseUris].map((u) => u.toString()))
        );
        this.pruneMissingKeys(this.graphqlSchemaFiles, new Set(graphqlUris.map((u) => u.toString())));
        this.pruneMissingKeys(this.protoFiles, new Set(protoUris.map((u) => u.toString())));

        // 3. Parse in chunks yielding to the event loop with progress reporting
        const tParse = Date.now();
        type IndexTask = () => Promise<boolean>;
        const tasks: IndexTask[] = [
          ...javaUris.map((u) => () => this.indexJavaUri(u, force)),
          ...ymlUris.map((u) => () => this.indexConfigUri(u, force)),
          ...propUris.map((u) => () => this.indexConfigUri(u, force)),
          ...metaUris.map((u) => () => this.indexMetadataUri(u, force)),
          ...composeUris.map((u) => () => this.indexComposeUri(u, force)),
          ...flywayUris.map((u) => () => this.indexMigrationUri(u, force)),
          ...liquibaseUris.map((u) => () => this.indexMigrationUri(u, force)),
          ...graphqlUris.map((u) => () => this.indexGraphQlSchemaUri(u, force)),
          ...protoUris.map((u) => () => this.indexProtoUri(u, force)),
        ];

        const ok = await processInChunks(
          tasks,
          40,
          async (fn) => {
            const changed = await fn();
            if (changed) filesIndexed++;
            else filesSkippedUnchanged++;
          },
          token,
          (done, total) => {
            progress.report({ message: `${done}/${total} files` });
          }
        );
        if (!ok) cancelled = true;
        coreParseMs = Date.now() - tParse;
      }
    );

    this.invalidateCache();
    this.checkEndpointConfigChanged();
    this._onDidChange.fire();

    // 4. Defer frontend UI flow scanning into a non-blocking background pass
    const gen = ++this.uiScanGeneration;
    const tUi = Date.now();
    const uiTimingsBase: IndexTimings = {
      startedAt: t0,
      buildFilesMs,
      discoverMs,
      coreParseMs,
      uiScanMs: 0,
      totalMs: Date.now() - t0,
      filesIndexed,
      filesSkippedUnchanged,
      cancelled,
    };
    this.lastTimings = uiTimingsBase;
    logger.info(
      'springIndex',
      `Core index ${cancelled ? 'cancelled' : 'completed'} in ${uiTimingsBase.totalMs}ms (build=${buildFilesMs}ms, discover=${discoverMs}ms, parse=${coreParseMs}ms, parsed=${filesIndexed}, cached=${filesSkippedUnchanged})`
    );

    if (!cancelled) {
      void this.scanUiFilesBackground(gen, excl, Math.min(maxFiles, 1500), force, tUi);
    }
  }

  private async scanUiFilesBackground(
    generation: number,
    excl: string,
    maxUiFiles: number,
    force: boolean,
    startedAt: number
  ): Promise<void> {
    try {
      const uiUris = await vscode.workspace.findFiles(
        '**/*.{html,js,jsx,ts,tsx,vue,svelte}',
        excl,
        maxUiFiles
      );
      if (generation !== this.uiScanGeneration) return;
      this.pruneMissingKeys(this.uiFiles, new Set(uiUris.map((u) => u.toString())));
      let anyChanged = false;
      await processInChunks(uiUris, 50, async (u) => {
        if (generation !== this.uiScanGeneration) return;
        const changed = await this.indexUiUri(u, force);
        if (changed) anyChanged = true;
      });
      if (generation !== this.uiScanGeneration) return;
      const uiScanMs = Date.now() - startedAt;
      if (this.lastTimings) {
        this.lastTimings.uiScanMs = uiScanMs;
        this.lastTimings.totalMs = Date.now() - this.lastTimings.startedAt;
      }
      logger.debug('springIndex', `Background UI scan finished in ${uiScanMs}ms (${uiUris.length} files)`);
      if (anyChanged) {
        this.invalidateCache();
        this._onDidChange.fire();
      }
    } catch (err) {
      logger.debug('springIndex', 'Background UI scan failed', err);
    }
  }

  private async readUriText(uri: vscode.Uri): Promise<string> {
    const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    return openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
  }

  private enrichModuleMetadata(parsed: ParsedJavaFile): void {
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const buildDirs = new Set<string>();
    for (const b of this.buildFiles.values()) {
      buildDirs.add(path.dirname(b.uri.fsPath));
    }
    for (const app of parsed.springBootApps) {
      let dir = path.dirname(app.uri.fsPath);
      while (dir && (!wsRoot || dir.startsWith(wsRoot))) {
        if (buildDirs.has(dir)) {
          app.moduleDir = dir;
          app.moduleName = wsRoot && dir !== wsRoot ? path.relative(wsRoot, dir) : path.basename(dir);
          break;
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
  }

  private async indexJavaUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.javaFiles.has(key)) {
        return false;
      }
      this.fileHashes.set(key, digest);
      const isKt = uri.fsPath.endsWith('.kt');
      const parsed = isKt
        ? parseKotlinFile(uri, content, this.featureFlags)
        : parseJavaFile(uri, content, this.featureFlags);
      this.enrichModuleMetadata(parsed);
      this.javaFiles.set(key, parsed);
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped Java/Kotlin file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexConfigUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.configFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      this.indexConfigContent(uri, content);
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped config file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexMetadataUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.metadataFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      this.metadataFiles.set(key, parseConfigurationMetadataJson(content));
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped metadata file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexComposeUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.composeFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      this.composeFiles.set(key, parseDockerCompose(uri, content));
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped compose file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexMigrationUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.migrationFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      const norm = uri.fsPath.replace(/\\/g, '/').toLowerCase();
      if (norm.includes('/db/migration/')) {
        const fw = parseFlywayMigration(uri, content);
        if (fw) this.migrationFiles.set(key, [fw]);
        else this.migrationFiles.delete(key);
      } else {
        const lb = parseLiquibaseChangelog(uri, content);
        if (lb.length > 0) this.migrationFiles.set(key, lb);
        else this.migrationFiles.delete(key);
      }
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped migration file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexGraphQlSchemaUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.graphqlSchemaFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      const parsed = parseGraphQlSchemaFile(uri, content);
      if (parsed.length > 0) this.graphqlSchemaFiles.set(key, parsed);
      else this.graphqlSchemaFiles.delete(key);
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped GraphQL schema ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexProtoUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest && this.protoFiles.has(key)) return false;
      this.fileHashes.set(key, digest);
      const parsed = parseProtoFile(uri, content);
      if (parsed.length > 0) this.protoFiles.set(key, parsed);
      else this.protoFiles.delete(key);
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped proto file ${uri.fsPath}`, err);
      return false;
    }
  }

  private async indexUiUri(uri: vscode.Uri, force = false): Promise<boolean> {
    try {
      const key = uri.toString();
      const content = await this.readUriText(uri);
      const digest = hashContent(content);
      if (!force && this.fileHashes.get(key) === digest) return false;
      this.fileHashes.set(key, digest);
      const calls = parseUiFlows(uri, content);
      if (calls.length > 0) {
        this.uiFiles.set(key, calls);
      } else {
        this.uiFiles.delete(key);
      }
      this.invalidateCache();
      return true;
    } catch (err) {
      logger.debug('springIndex', `Skipped UI file ${uri.fsPath}`, err);
      return false;
    }
  }

  public getUiFlows(): Array<{
    call: UiApiCall;
    matchedEndpoint?: SpringEndpoint;
  }> {
    if (this.cachedUiFlows) return this.cachedUiFlows;
    const endpoints = this.getEndpoints();
    const normalizedEps = endpoints.map((ep) => ({ ep, norm: normalizeServerRoute(ep.path) }));
    const out: Array<{ call: UiApiCall; matchedEndpoint?: SpringEndpoint }> = [];
    for (const calls of this.uiFiles.values()) {
      for (const call of calls) {
        const matchedEndpoint =
          normalizedEps.find(
            (e) => e.norm === call.normalizedPath && (call.httpMethod === 'ANY' || e.ep.httpMethod === call.httpMethod)
          )?.ep ?? normalizedEps.find((e) => e.norm === call.normalizedPath)?.ep;
        out.push({ call, matchedEndpoint });
      }
    }
    this.cachedUiFlows = out;
    return out;
  }

  private indexConfigContent(uri: vscode.Uri, content: string): void {
    const parsed = uri.fsPath.toLowerCase().endsWith('.properties')
      ? parsePropertiesConfig(uri, content)
      : parseYamlConfig(uri, content);
    this.configFiles.set(uri.toString(), parsed);
    this.invalidateCache();
  }

  public getActiveProfile(): string {
    return this.activeProfile;
  }

  public setActiveProfile(profile: string): void {
    this.activeProfile = profile.trim() || 'default';
    this.invalidateCache();
    this._onDidChange.fire();
  }

  private getScopedJavaFiles(): ParsedJavaFile[] {
    if (!this.activeModuleDir) return [...this.javaFiles.values()];
    return [...this.javaFiles.values()].filter((f) => isPathInModule(f.uri.fsPath, this.activeModuleDir));
  }

  public getActiveModuleDir(): string | undefined {
    return this.activeModuleDir;
  }

  public setActiveModuleDir(moduleDir: string | undefined): void {
    const next = moduleDir || undefined;
    if (this.activeModuleDir === next) return;
    this.activeModuleDir = next;
    // Clear stale runtime state from the previously selected project/app
    this.liveRuntimeBeans = undefined;
    this.detectedBaseUrl = undefined;
    this.invalidateCache();
    this.checkEndpointConfigChanged();
    this._onDidChange.fire();
  }

  public getAvailableModules(): WorkspaceProjectModule[] {
    // Always read unscoped raw maps so the user can see and switch between every project in the workspace
    const rawApps: Array<{ moduleDir?: string; moduleName?: string; className: string }> = [];
    for (const parsed of this.javaFiles.values()) {
      for (const app of parsed.springBootApps) {
        rawApps.push(app);
      }
    }
    const rawBuilds = [...this.buildFiles.values()].map((b) => ({
      dir: path.dirname(b.uri.fsPath),
      moduleName: b.moduleName,
    }));

    const resolveModuleMeta = (dir: string): { appName?: string; port?: string } => {
      let appName: string | undefined;
      let port: string | undefined;
      for (const cfg of this.configFiles.values()) {
        for (const p of cfg.properties) {
          if (!p.rawValue || !isPathInModule(p.uri.fsPath, dir)) continue;
          if (p.key === 'spring.application.name' && (!appName || p.profile === this.activeProfile)) {
            appName = p.rawValue;
          } else if (p.key === 'server.port' && (!port || p.profile === this.activeProfile)) {
            port = p.rawValue;
          }
        }
      }
      return { appName, port };
    };

    return buildAvailableProjectModules(rawApps, rawBuilds, resolveModuleMeta);
  }

  public getActiveModuleLabel(): string | undefined {
    if (!this.activeModuleDir) return undefined;
    const found = this.getAvailableModules().find((m) => m.dir === this.activeModuleDir);
    return found?.name || path.basename(this.activeModuleDir);
  }

  public getAvailableProfiles(): string[] {
    const set = new Set<string>(['default']);
    for (const cfg of this.configFiles.values()) {
      for (const p of cfg.properties) {
        if (p.profile) set.add(p.profile);
      }
    }
    return [...set].sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)));
  }

  public setRuntimeBaseUrl(url: string | undefined): void {
    this.customBaseUrl = url?.trim().replace(/\/+$/, '') || undefined;
    this.checkEndpointConfigChanged();
    this._onDidChange.fire();
  }

  public setDetectedBaseUrl(url: string | undefined): void {
    const normalized = url?.trim().replace(/\/+$/, '') || undefined;
    if (this.detectedBaseUrl === normalized) return;
    this.detectedBaseUrl = normalized;
    this.checkEndpointConfigChanged();
    this._onDidChange.fire();
  }

  public getDetectedBaseUrl(): string | undefined {
    return this.detectedBaseUrl;
  }

  public setRuntimeActuatorAuthHeader(header: string | undefined): void {
    this.runtimeActuatorAuth = header?.trim() || undefined;
    this._onDidChangeEndpointConfig.fire();
  }

  public getActuatorAuthHeader(): string | undefined {
    if (this.runtimeActuatorAuth) return this.runtimeActuatorAuth;
    const cfg = vscode.workspace
      .getConfiguration('springUltimate')
      .get<string>('actuatorAuthHeader', '')
      .trim();
    return cfg || undefined;
  }

  public getAsyncTriggers(): SpringAsyncTrigger[] {
    const all: SpringAsyncTrigger[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      all.push(...parsed.asyncTriggers);
    }
    return all.sort((a, b) => a.kind.localeCompare(b.kind) || a.enclosingClass.localeCompare(b.enclosingClass));
  }

  public getAsyncTriggersForFile(uri: vscode.Uri): SpringAsyncTrigger[] {
    return this.javaFiles.get(uri.toString())?.asyncTriggers ?? [];
  }

  public getConcurrencyForFile(uri: vscode.Uri): FileConcurrencyFacts {
    return (
      this.javaFiles.get(uri.toString())?.concurrency ?? {
        executors: [],
        threadHops: [],
        locks: [],
        contextBoundaries: [],
      }
    );
  }

  public getSpringMagicModel(): ReturnType<SpringIndex['computeSpringMagicModel']> {
    if (!this.cachedMagic) {
      this.cachedMagic = this.computeSpringMagicModel();
    }
    return this.cachedMagic;
  }

  private computeSpringMagicModel(): {
    activeProfile: string;
    conditions: Array<BeanConditionDef & { status: 'ACTIVE' | 'SKIPPED' | 'RUNTIME'; reason: string }>;
    securityRules: SecurityRuleDef[];
    entities: JpaEntityDef[];
    jpaQueries: JpaQueryDef[];
    derivedQueries: DerivedQueryDef[];
    cacheOps: CacheOpDef[];
    deepTxWarnings: DeepTxWarning[];
    applicationModules: ApplicationModuleDef[];
    cacheInsights: Array<{ severity: 'info' | 'warn'; title: string; detail: string }>;
    jpaInsights: Array<{ severity: 'info' | 'warn'; title: string; detail: string }>;
  } {
    const activeProfile = this.activeProfile;
    const rawConditions: BeanConditionDef[] = [];
    const securityRules: SecurityRuleDef[] = [];
    const entities: JpaEntityDef[] = [];
    const jpaQueries: JpaQueryDef[] = [];
    const derivedQueries: DerivedQueryDef[] = [];
    const cacheOps: CacheOpDef[] = [];
    const deepTxWarnings: DeepTxWarning[] = [];
    const applicationModules: ApplicationModuleDef[] = [];

    for (const parsed of this.getScopedJavaFiles()) {
      rawConditions.push(...parsed.magic.conditions);
      securityRules.push(...parsed.magic.securityRules);
      entities.push(...parsed.magic.entities);
      jpaQueries.push(...parsed.magic.jpaQueries);
      derivedQueries.push(...parsed.magic.derivedQueries);
      cacheOps.push(...parsed.magic.cacheOps);
      deepTxWarnings.push(...parsed.magic.deepTxWarnings);
      applicationModules.push(...parsed.magic.applicationModules);
    }

    const conditions = rawConditions.map((c) => {
      if (c.kind === 'Profile' && c.profiles && c.profiles.length > 0) {
        const matches = c.profiles.some((p) =>
          p.startsWith('!') ? p.slice(1) !== activeProfile : p === activeProfile
        );
        return {
          ...c,
          status: (matches ? 'ACTIVE' : 'SKIPPED') as 'ACTIVE' | 'SKIPPED' | 'RUNTIME',
          reason: matches
            ? `Matches active profile '${activeProfile}'`
            : `Skipped under active profile '${activeProfile}' (requires ${c.profiles.join(' | ')})`,
        };
      }
      if (c.kind === 'ConditionalOnProperty' && c.propertyName) {
        const val = this.resolveProperty(c.propertyName);
        if (val === undefined) {
          const active = Boolean(c.matchIfMissing);
          return {
            ...c,
            status: (active ? 'ACTIVE' : 'SKIPPED') as 'ACTIVE' | 'SKIPPED' | 'RUNTIME',
            reason: active
              ? `Property '${c.propertyName}' unset, matchIfMissing=true`
              : `Property '${c.propertyName}' not set in profile '${activeProfile}'`,
          };
        }
        const expected = c.havingValue;
        const active = expected ? val === expected : val.toLowerCase() !== 'false';
        return {
          ...c,
          status: (active ? 'ACTIVE' : 'SKIPPED') as 'ACTIVE' | 'SKIPPED' | 'RUNTIME',
          reason: `Resolved '${c.propertyName}' = '${val}'${expected ? ` (expected '${expected}')` : ''}`,
        };
      }
      return {
        ...c,
        status: 'RUNTIME' as 'ACTIVE' | 'SKIPPED' | 'RUNTIME',
        reason: `Evaluated by Spring auto-configuration at startup (@${c.kind})`,
      };
    });

    const jpaInsights: Array<{ severity: 'info' | 'warn'; title: string; detail: string }> = [];
    const eagerDefaultRels: string[] = [];
    const lazyCollections: string[] = [];
    for (const ent of entities) {
      for (const r of ent.relations) {
        if (r.fetchType === 'EAGER') {
          eagerDefaultRels.push(`${ent.entityName}.${r.fieldName} (@${r.relation}${r.isDefaultFetch ? ' default EAGER' : ''})`);
        } else if (r.relation === 'OneToMany' || r.relation === 'ManyToMany') {
          lazyCollections.push(`${ent.entityName}.${r.fieldName} (@${r.relation})`);
        }
      }
    }
    if (eagerDefaultRels.length > 0) {
      jpaInsights.push({
        severity: 'warn',
        title: `${eagerDefaultRels.length} EAGER JPA association(s) — hidden JOIN / N+1 fetch risk`,
        detail: `${eagerDefaultRels.slice(0, 4).join(', ')}: @ManyToOne and @OneToOne default to FetchType.EAGER in JPA, firing extra queries on every findAll().`,
      });
    }
    if (lazyCollections.length > 0 && !jpaQueries.some((q) => q.kind === 'EntityGraph' || /join\s+fetch/i.test(q.detail))) {
      jpaInsights.push({
        severity: 'info',
        title: `${lazyCollections.length} LAZY collection(s) with no @EntityGraph / JOIN FETCH detected`,
        detail: `Accessing ${lazyCollections.slice(0, 3).join(', ')} in a loop triggers N+1 SQL queries. Consider @EntityGraph or JOIN FETCH for list endpoints.`,
      });
    }
    const osiv = this.resolveProperty('spring.jpa.open-in-view');
    if (entities.some((e) => e.storeKind === 'jpa') && osiv !== 'false') {
      jpaInsights.push({
        severity: 'warn',
        title: 'spring.jpa.open-in-view defaults to true (OSIV)',
        detail:
          'Open Session in View keeps JDBC connections open through controller JSON serialization — especially risky alongside Virtual Threads & small HikariCP pools.',
      });
    }

    const cacheInsights: Array<{ severity: 'info' | 'warn'; title: string; detail: string }> = [];
    const hasCacheable = cacheOps.some((c) => c.kind === 'Cacheable' || c.kind === 'CachePut');
    const hasCustomCacheManager = cacheOps.some((c) => c.kind === 'CacheManager');
    const depNames = this.getBuildFiles().flatMap((b) =>
      b.dependencies.map((d) => `${d.groupId}:${d.artifactId}`.toLowerCase())
    );
    const hasBoundedCacheProvider =
      hasCustomCacheManager ||
      depNames.some((d) => /(?:caffeine|redis|ehcache|hazelcast|infinispan|jcache)/.test(d)) ||
      Boolean(this.resolveProperty('spring.cache.type') && this.resolveProperty('spring.cache.type') !== 'simple');
    if (hasCacheable && !hasBoundedCacheProvider) {
      cacheInsights.push({
        severity: 'warn',
        title: 'Spring Cache defaults to unbounded ConcurrentMapCacheManager',
        detail:
          '@Cacheable is used without Caffeine, Redis, Ehcache, or a custom CacheManager bean — entries live in heap forever without TTL or max-size eviction.',
      });
    }

    return {
      activeProfile,
      conditions,
      securityRules,
      entities,
      jpaQueries,
      derivedQueries,
      cacheOps,
      deepTxWarnings,
      applicationModules,
      cacheInsights,
      jpaInsights,
    };
  }

  public isWebFluxActive(): boolean {
    if (this.featureFlags.webFlux === 'off') return false;
    if (this.featureFlags.webFlux === 'on') return true;
    const depNames = this.getBuildFiles().flatMap((b) =>
      b.dependencies.map((d) => `${d.groupId}:${d.artifactId}`.toLowerCase())
    );
    if (depNames.some((d) => d.includes('webflux') || d.includes('reactor-netty'))) return true;
    for (const jf of this.getScopedJavaFiles()) {
      if (jf.webPipeline.isReactiveFile || jf.endpoints.some((e) => e.isReactive)) return true;
    }
    return false;
  }

  public getWebPipelineModel(): ReturnType<SpringIndex['computeWebPipelineModel']> {
    if (!this.cachedWebPipeline) this.cachedWebPipeline = this.computeWebPipelineModel();
    return this.cachedWebPipeline;
  }

  private computeWebPipelineModel(): {
    isWebFlux: boolean;
    exceptionHandlers: ExceptionHandlerDef[];
    middlewares: WebMiddlewareDef[];
    webSockets: WebSocketEndpointDef[];
    reactiveBlockingCalls: ReactiveBlockingCallDef[];
  } {
    const allowPipe = shouldRunParser(this.featureFlags, 'webPipeline');
    const allowWebFlux = shouldRunParser(this.featureFlags, 'webFlux');
    const exceptionHandlers: ExceptionHandlerDef[] = [];
    const middlewares: WebMiddlewareDef[] = [];
    const webSockets: WebSocketEndpointDef[] = [];
    const reactiveBlockingCalls: ReactiveBlockingCallDef[] = [];
    for (const jf of this.getScopedJavaFiles()) {
      if (allowPipe) {
        exceptionHandlers.push(...jf.webPipeline.exceptionHandlers);
        middlewares.push(...jf.webPipeline.middlewares);
        webSockets.push(...jf.webPipeline.webSockets);
      }
      if (allowWebFlux) {
        reactiveBlockingCalls.push(...jf.webPipeline.reactiveBlockingCalls);
      }
    }
    middlewares.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.className.localeCompare(b.className));
    return {
      isWebFlux: this.isWebFluxActive(),
      exceptionHandlers,
      middlewares,
      webSockets,
      reactiveBlockingCalls,
    };
  }

  public getOutboundModel(): ReturnType<SpringIndex['computeOutboundModel']> {
    if (!this.cachedOutbound) this.cachedOutbound = this.computeOutboundModel();
    return this.cachedOutbound;
  }

  private computeOutboundModel(): {
    clients: OutboundClientDef[];
    httpServiceGroups: HttpServiceGroupDef[];
    gatewayRoutes: GatewayRouteDef[];
    refreshScopeBeans: RefreshScopeBeanDef[];
    configImports: Array<{ value: string; uri: vscode.Uri; line: number }>;
    noTimeoutWarnings: ClientNoTimeoutWarning[];
  } {
    if (!shouldRunParser(this.featureFlags, 'outboundClients')) {
      return {
        clients: [],
        httpServiceGroups: [],
        gatewayRoutes: [],
        refreshScopeBeans: [],
        configImports: [],
        noTimeoutWarnings: [],
      };
    }
    const clients: OutboundClientDef[] = [];
    const httpServiceGroups: HttpServiceGroupDef[] = [];
    const gatewayRoutes: GatewayRouteDef[] = [];
    const refreshScopeBeans: RefreshScopeBeanDef[] = [];
    const noTimeoutWarnings: ClientNoTimeoutWarning[] = [];
    const pkgByClientUri = new Map<string, string>();
    for (const jf of this.getScopedJavaFiles()) {
      pkgByClientUri.set(jf.uri.toString(), jf.packageName);
      clients.push(...jf.outbound.clients);
      httpServiceGroups.push(...jf.outbound.httpServiceGroups);
      gatewayRoutes.push(...jf.outbound.gatewayRoutes);
      refreshScopeBeans.push(...jf.outbound.refreshScopeBeans);
      noTimeoutWarnings.push(...jf.outbound.noTimeoutWarnings);
    }

    // Associate @HttpExchange clients with Spring Framework 7 @ImportHttpServices groups
    const enrichedClients = clients.map((c) => {
      if (c.kind !== 'HttpExchange' || httpServiceGroups.length === 0) return c;
      const clientPkg = pkgByClientUri.get(c.uri.toString()) ?? '';
      const matchedGrp = httpServiceGroups.find(
        (g) =>
          g.types.includes(c.name) ||
          g.basePackages.some((bp) => clientPkg === bp || clientPkg.startsWith(`${bp}.`))
      );
      if (!matchedGrp) return c;
      return {
        ...c,
        httpServiceGroup: matchedGrp.group,
        targetServiceOrUrl:
          c.targetServiceOrUrl === c.name ? `group:${matchedGrp.group}` : `${c.targetServiceOrUrl} [group:${matchedGrp.group}]`,
      };
    });

    const yamlRoutes = parseGatewayRoutesFromProperties(this.getLeafProperties());
    gatewayRoutes.push(...yamlRoutes);

    const configImports = this.getLeafProperties()
      .filter((p) => p.key === 'spring.config.import' || p.key.startsWith('spring.config.import['))
      .map((p) => ({ value: p.rawValue, uri: p.uri, line: p.line }));

    return {
      clients: enrichedClients,
      httpServiceGroups,
      gatewayRoutes,
      refreshScopeBeans,
      configImports,
      noTimeoutWarnings,
    };
  }

  public getMessagingModel(): ReturnType<SpringIndex['computeMessagingModel']> {
    if (!this.cachedMessaging) this.cachedMessaging = this.computeMessagingModel();
    return this.cachedMessaging;
  }

  private computeMessagingModel(): {
    producers: MessageProducerDef[];
    consumers: MessageConsumerDef[];
    channels: Array<{
      broker: MessagingBroker;
      channel: string;
      producers: MessageProducerDef[];
      consumers: MessageConsumerDef[];
    }>;
    txEventPhaseWarnings: TxEventPhaseWarning[];
    hasKafkaErrorHandler: boolean;
  } {
    if (!shouldRunParser(this.featureFlags, 'messaging')) {
      return { producers: [], consumers: [], channels: [], txEventPhaseWarnings: [], hasKafkaErrorHandler: false };
    }
    const producers: MessageProducerDef[] = [];
    const consumers: MessageConsumerDef[] = [];
    const txEventPhaseWarnings: TxEventPhaseWarning[] = [];
    let hasKafkaErrorHandler = false;
    for (const jf of this.getScopedJavaFiles()) {
      producers.push(...jf.messaging.producers);
      consumers.push(...jf.messaging.consumers);
      txEventPhaseWarnings.push(...jf.messaging.txEventPhaseWarnings);
      if (jf.messaging.hasKafkaErrorHandler) hasKafkaErrorHandler = true;
    }

    const chanMap = new Map<
      string,
      { broker: MessagingBroker; channel: string; producers: MessageProducerDef[]; consumers: MessageConsumerDef[] }
    >();
    const ensure = (broker: MessagingBroker, channel: string) => {
      const k = `${broker}:${channel}`;
      let e = chanMap.get(k);
      if (!e) {
        e = { broker, channel, producers: [], consumers: [] };
        chanMap.set(k, e);
      }
      return e;
    };
    for (const p of producers) ensure(p.broker, p.channel).producers.push(p);
    for (const c of consumers) ensure(c.broker, c.channel).consumers.push(c);

    const channels = [...chanMap.values()].sort(
      (a, b) => a.broker.localeCompare(b.broker) || a.channel.localeCompare(b.channel)
    );
    return { producers, consumers, channels, txEventPhaseWarnings, hasKafkaErrorHandler };
  }

  public getMigrations(): SchemaMigrationDef[] {
    if (!shouldRunParser(this.featureFlags, 'migrations')) return [];
    if (this.cachedMigrations) return this.cachedMigrations;
    const all: SchemaMigrationDef[] = [];
    for (const list of this.migrationFiles.values()) {
      for (const m of list) {
        if (isPathInModule(m.uri.fsPath, this.activeModuleDir)) all.push(m);
      }
    }
    all.sort((a, b) => {
      if (a.tool !== b.tool) return a.tool.localeCompare(b.tool);
      if (a.repeatable !== b.repeatable) return a.repeatable ? 1 : -1;
      return a.version.localeCompare(b.version, undefined, { numeric: true });
    });
    this.cachedMigrations = all;
    return all;
  }

  public getBatchModel(): ReturnType<SpringIndex['computeBatchModel']> {
    if (!this.cachedBatch) this.cachedBatch = this.computeBatchModel();
    return this.cachedBatch;
  }

  private computeBatchModel(): {
    jobs: BatchJobDef[];
    steps: BatchStepDef[];
    components: FileBatchFacts['components'];
  } {
    if (!shouldRunParser(this.featureFlags, 'batch')) return { jobs: [], steps: [], components: [] };
    const jobs: BatchJobDef[] = [];
    const steps: BatchStepDef[] = [];
    const components: FileBatchFacts['components'] = [];
    for (const jf of this.getScopedJavaFiles()) {
      jobs.push(...jf.batch.jobs);
      steps.push(...jf.batch.steps);
      components.push(...jf.batch.components);
    }
    return { jobs, steps, components };
  }

  public getGraphQlModel(): ReturnType<SpringIndex['computeGraphQlModel']> {
    if (!this.cachedGraphQl) this.cachedGraphQl = this.computeGraphQlModel();
    return this.cachedGraphQl;
  }

  private computeGraphQlModel(): {
    operations: GraphQlOperationDef[];
    schemaTypes: GraphQlSchemaTypeDef[];
  } {
    if (!shouldRunParser(this.featureFlags, 'graphql')) return { operations: [], schemaTypes: [] };
    const operations: GraphQlOperationDef[] = [];
    for (const jf of this.getScopedJavaFiles()) {
      operations.push(...jf.graphql.operations);
    }
    const schemaTypes: GraphQlSchemaTypeDef[] = [];
    for (const list of this.graphqlSchemaFiles.values()) {
      for (const t of list) {
        if (isPathInModule(t.uri.fsPath, this.activeModuleDir)) schemaTypes.push(t);
      }
    }
    return { operations, schemaTypes };
  }

  public getGrpcModel(): ReturnType<SpringIndex['computeGrpcModel']> {
    if (!this.cachedGrpc) this.cachedGrpc = this.computeGrpcModel();
    return this.cachedGrpc;
  }

  private computeGrpcModel(): {
    services: GrpcServiceImplDef[];
    rpcs: GrpcRpcDef[];
  } {
    if (!shouldRunParser(this.featureFlags, 'grpc')) return { services: [], rpcs: [] };
    const services: GrpcServiceImplDef[] = [];
    for (const jf of this.getScopedJavaFiles()) {
      services.push(...jf.grpc.services);
    }
    const rpcs: GrpcRpcDef[] = [];
    for (const list of this.protoFiles.values()) {
      for (const r of list) {
        if (isPathInModule(r.uri.fsPath, this.activeModuleDir)) rpcs.push(r);
      }
    }
    return { services, rpcs };
  }

  public getSpringAiModel(): ReturnType<SpringIndex['computeSpringAiModel']> {
    if (!this.cachedSpringAi) this.cachedSpringAi = this.computeSpringAiModel();
    return this.cachedSpringAi;
  }

  private computeSpringAiModel(): {
    components: SpringAiComponentDef[];
    blockingWarnings: SpringAiBlockingWarning[];
    configuredModels: SpringAiConfiguredModel[];
  } {
    if (!shouldRunParser(this.featureFlags, 'springAi')) {
      return { components: [], blockingWarnings: [], configuredModels: [] };
    }
    const components: SpringAiComponentDef[] = [];
    const blockingWarnings: SpringAiBlockingWarning[] = [];
    const configuredModels: SpringAiConfiguredModel[] = [];
    const seenModels = new Set<string>();

    for (const prop of this.getLeafProperties()) {
      const m = detectSpringAiModelFromProperty(prop, this.resolveProperty(prop.key));
      if (m) {
        const sig = `${m.propertyKey}:${m.modelId}:${m.uri.toString()}:${m.line}`;
        if (!seenModels.has(sig)) {
          seenModels.add(sig);
          configuredModels.push(m);
        }
      }
    }

    for (const jf of this.getScopedJavaFiles()) {
      components.push(...jf.springAi.components);
      blockingWarnings.push(...jf.springAi.blockingWarnings);
      for (const m of jf.springAi.inlineModels) {
        const sig = `code:${m.modelId}:${m.uri.toString()}:${m.line}`;
        if (!seenModels.has(sig)) {
          seenModels.add(sig);
          configuredModels.push(m);
        }
      }
    }
    return { components, blockingWarnings, configuredModels };
  }

  public getTestContextAudit(): TestContextAudit {
    if (!shouldRunParser(this.featureFlags, 'testIntelligence')) {
      return computeTestContextAudit([]);
    }
    if (!this.cachedTestAudit) {
      const suites: SpringTestSuiteDef[] = [];
      for (const jf of this.getScopedJavaFiles()) {
        if (jf.testSuite) suites.push(jf.testSuite);
      }
      this.cachedTestAudit = computeTestContextAudit(suites);
    }
    return this.cachedTestAudit;
  }

  public getModulithAudit(): ReturnType<SpringIndex['computeModulithAudit']> {
    if (!this.cachedModulith) this.cachedModulith = this.computeModulithAudit();
    return this.cachedModulith;
  }

  private computeModulithAudit(): {
    modules: Array<
      ApplicationModuleDef & {
        declarationKind: 'explicit' | 'implicit';
        exposedCount: number;
        internalCount: number;
      }
    >;
    edges: Array<{
      from: string;
      to: string;
      count: number;
      violation?: 'internal_access' | 'disallowed_dependency';
    }>;
    violations: Array<{
      kind: 'internal_access' | 'disallowed_dependency';
      sourceFile: string;
      sourcePackage: string;
      targetModule: string;
      importedType: string;
      uri: vscode.Uri;
      line: number;
    }>;
  } {
    if (!shouldRunParser(this.featureFlags, 'modulith')) return { modules: [], edges: [], violations: [] };
    const explicitModules = this.getSpringMagicModel().applicationModules;
    const hasModulithDep = this.getBuildFiles().some((b) =>
      b.dependencies.some((d) => `${d.groupId}:${d.artifactId}`.toLowerCase().includes('spring-modulith'))
    );

    const modByPkg = new Map<
      string,
      ApplicationModuleDef & {
        declarationKind: 'explicit' | 'implicit';
        exposedCount: number;
        internalCount: number;
      }
    >();

    for (const m of explicitModules) {
      if (!m.basePackage) continue;
      modByPkg.set(m.basePackage, {
        ...m,
        declarationKind: 'explicit',
        exposedCount: 0,
        internalCount: 0,
      });
    }

    // Discover implicit top-level modules directly under @SpringBootApplication root package when Modulith is active
    const scopedFiles = this.getScopedJavaFiles();
    const bootAppFile = scopedFiles.find((f) => f.springBootApps.length > 0);
    const bootAppFqn = bootAppFile?.springBootApps[0]?.fqn ?? '';
    const rootPkg =
      bootAppFile?.packageName ||
      (bootAppFqn.includes('.') ? bootAppFqn.slice(0, bootAppFqn.lastIndexOf('.')) : '');

    if ((hasModulithDep || modByPkg.size > 0) && rootPkg) {
      const rootPrefix = `${rootPkg}.`;
      for (const jf of scopedFiles) {
        if (/[/\\]src[/\\]test[/\\]/i.test(jf.uri.fsPath)) continue;
        if (!jf.packageName.startsWith(rootPrefix)) continue;
        const topSeg = jf.packageName.slice(rootPrefix.length).split('.')[0];
        if (!topSeg) continue;
        const modPkg = `${rootPkg}.${topSeg}`;
        if (!modByPkg.has(modPkg)) {
          modByPkg.set(modPkg, {
            moduleName: topSeg,
            basePackage: modPkg,
            allowedDependencies: [],
            declarationKind: 'implicit',
            exposedCount: 0,
            internalCount: 0,
            uri: jf.uri,
            line: 0,
          });
        }
      }
    }

    const modules = [...modByPkg.values()].sort((a, b) => a.moduleName.localeCompare(b.moduleName));
    const violations: Array<{
      kind: 'internal_access' | 'disallowed_dependency';
      sourceFile: string;
      sourcePackage: string;
      targetModule: string;
      importedType: string;
      uri: vscode.Uri;
      line: number;
    }> = [];
    const edgeMap = new Map<
      string,
      { from: string; to: string; count: number; violation?: 'internal_access' | 'disallowed_dependency' }
    >();

    if (modules.length === 0) return { modules, edges: [], violations };

    const findOwner = (pkg: string) => {
      let best: (typeof modules)[number] | undefined;
      for (const m of modules) {
        if (pkg === m.basePackage || pkg.startsWith(`${m.basePackage}.`)) {
          if (!best || m.basePackage.length > best.basePackage.length) best = m;
        }
      }
      return best;
    };

    for (const jf of scopedFiles) {
      if (/[/\\]src[/\\]test[/\\]/i.test(jf.uri.fsPath)) continue;
      const srcMod = findOwner(jf.packageName);
      if (srcMod) {
        const baseName = path.basename(jf.uri.fsPath).replace(/\.(java|kt)$/, '');
        if (baseName !== 'package-info') {
          const isInternal =
            jf.packageName === `${srcMod.basePackage}.internal` ||
            jf.packageName.startsWith(`${srcMod.basePackage}.internal.`);
          if (isInternal) srcMod.internalCount++;
          else srcMod.exposedCount++;
        }
      }

      for (const imp of jf.imports) {
        const impPkg = imp.includes('.') ? imp.slice(0, imp.lastIndexOf('.')) : '';
        const targetMod = findOwner(impPkg);
        if (!targetMod) continue;
        if (srcMod && srcMod.basePackage === targetMod.basePackage) continue;

        const isInternalImport =
          imp.startsWith(`${targetMod.basePackage}.internal.`) ||
          impPkg === `${targetMod.basePackage}.internal`;
        const isDisallowed =
          Boolean(srcMod) &&
          srcMod!.allowedDependencies.length > 0 &&
          !srcMod!.allowedDependencies.some(
            (a) =>
              a === targetMod.moduleName ||
              a.startsWith(`${targetMod.moduleName} ::`) ||
              a === targetMod.basePackage
          );

        const violationKind: 'internal_access' | 'disallowed_dependency' | undefined = isInternalImport
          ? 'internal_access'
          : isDisallowed
            ? 'disallowed_dependency'
            : undefined;

        if (srcMod) {
          const edgeKey = `${srcMod.moduleName}->${targetMod.moduleName}`;
          const existing = edgeMap.get(edgeKey);
          if (existing) {
            existing.count++;
            if (violationKind === 'internal_access' || (!existing.violation && violationKind)) {
              existing.violation = violationKind;
            }
          } else {
            edgeMap.set(edgeKey, {
              from: srcMod.moduleName,
              to: targetMod.moduleName,
              count: 1,
              violation: violationKind,
            });
          }
        }

        if (violationKind) {
          violations.push({
            kind: violationKind,
            sourceFile: path.basename(jf.uri.fsPath),
            sourcePackage: jf.packageName,
            targetModule: targetMod.moduleName,
            importedType: imp,
            uri: jf.uri,
            line: 0,
          });
        }
      }
    }

    return { modules, edges: [...edgeMap.values()], violations };
  }

  public getConcurrencyModel(): ReturnType<SpringIndex['computeConcurrencyModel']> {
    if (!this.cachedConcurrency) {
      this.cachedConcurrency = this.computeConcurrencyModel();
    }
    return this.cachedConcurrency;
  }

  private computeConcurrencyModel(): {
    virtualThreadsEnabled: boolean;
    configPools: Array<{
      id: string;
      name: string;
      kind: 'http' | 'task' | 'scheduled' | 'database' | 'bulkhead';
      mode: 'virtual' | 'platform' | 'semaphore';
      capacity: string;
      source: string;
      note: string;
    }>;
    codeExecutors: ExecutorDef[];
    threadHops: ThreadHopDef[];
    locks: LockUsageDef[];
    contextBoundaries: ContextBoundaryDef[];
    scheduledTriggers: SpringAsyncTrigger[];
    funnels: Array<{ title: string; severity: 'info' | 'warn'; detail: string }>;
  } {
    const vtEnabled = this.resolveProperty('spring.threads.virtual.enabled') === 'true';
    const isWebFlux = this.isWebFluxActive();

    const tomcatMax = this.resolveProperty('server.tomcat.threads.max') || '200';
    const tomcatMin = this.resolveProperty('server.tomcat.threads.min-spare') || '10';
    const tomcatAccept = this.resolveProperty('server.tomcat.accept-count') || '100';
    const taskCore = this.resolveProperty('spring.task.execution.pool.core-size') || '8';
    const taskMax = this.resolveProperty('spring.task.execution.pool.max-size') || '∞';
    const taskQueue = this.resolveProperty('spring.task.execution.pool.queue-capacity') || '∞';
    const schedSize = this.resolveProperty('spring.task.scheduling.pool.size') || '1';
    const hikariMax = this.resolveProperty('spring.datasource.hikari.maximum-pool-size');
    const hasDatasource = Boolean(
      this.resolveProperty('spring.datasource.url') || hikariMax
    );

    const configPools: Array<{
      id: string;
      name: string;
      kind: 'http' | 'task' | 'scheduled' | 'database' | 'bulkhead';
      mode: 'virtual' | 'platform' | 'semaphore';
      capacity: string;
      source: string;
      note: string;
    }> = [
      ...(isWebFlux
        ? [
            {
              id: 'pool:netty',
              name: 'Reactor Netty EventLoop Group',
              kind: 'http' as const,
              mode: 'platform' as const,
              capacity: 'CPU cores (non-blocking event loops, default max(4, cores))',
              source: 'spring-boot-starter-webflux / reactor-netty',
              note: 'Non-blocking reactive event loop — NEVER call .block(), Thread.sleep(), or blocking JDBC here; offload to Schedulers.boundedElastic().',
            },
          ]
        : [
            {
              id: 'pool:http',
              name: vtEnabled ? 'Tomcat Virtual Threads' : 'Tomcat HTTP Platform Pool',
              kind: 'http' as const,
              mode: (vtEnabled ? 'virtual' : 'platform') as 'virtual' | 'platform',
              capacity: vtEnabled
                ? 'Unbounded Virtual Threads (ForkJoin carriers)'
                : `min=${tomcatMin}, max=${tomcatMax}, acceptQueue=${tomcatAccept}`,
              source: vtEnabled ? 'spring.threads.virtual.enabled=true' : 'server.tomcat.threads.*',
              note: vtEnabled
                ? 'Every HTTP request gets a lightweight virtual thread; blocking I/O unmounts cleanly from carrier OS threads.'
                : 'Each concurrent HTTP request occupies an OS platform thread until the response finishes.',
            },
          ]),
      {
        id: 'pool:task',
        name: vtEnabled ? 'Spring Task Executor (Virtual)' : 'Spring applicationTaskExecutor',
        kind: 'task',
        mode: vtEnabled ? 'virtual' : 'platform',
        capacity: vtEnabled
          ? 'SimpleAsyncTaskExecutor (virtual threads per @Async)'
          : `core=${taskCore}, max=${taskMax}, queue=${taskQueue}`,
        source: vtEnabled ? 'spring.threads.virtual.enabled=true' : 'spring.task.execution.pool.*',
        note: vtEnabled
          ? 'Spring Boot auto-switches @Async default executor to virtual threads (ignoring spring.task.execution.pool.* unless overridden).'
          : 'Default thread pool for @Async methods without an explicit executor qualifier.',
      },
      {
        id: 'pool:scheduled',
        name: vtEnabled ? 'Spring Task Scheduler (Virtual)' : 'Spring Task Scheduler',
        kind: 'scheduled',
        mode: vtEnabled ? 'virtual' : 'platform',
        capacity: vtEnabled ? 'Virtual-thread scheduler' : `pool-size=${schedSize}`,
        source: 'spring.task.scheduling.pool.size',
        note:
          !vtEnabled && schedSize === '1'
            ? 'Default scheduler has only 1 thread — slow @Scheduled tasks delay other @Scheduled jobs.'
            : 'Runs @Scheduled cron/fixedDelay/fixedRate tasks.',
      },
    ];

    if (hasDatasource) {
      configPools.push({
        id: 'pool:hikari',
        name: 'HikariCP JDBC Connection Pool',
        kind: 'database',
        mode: 'semaphore',
        capacity: `max=${hikariMax || '10'} connections`,
        source: 'spring.datasource.hikari.maximum-pool-size',
        note: 'Hard concurrency ceiling for synchronous JDBC calls regardless of thread count.',
      });
    }

    // Detect Resilience4j bulkhead instances from config
    const bulkheadNames = new Set<string>();
    for (const p of this.getLeafProperties()) {
      const m = p.key.match(/^resilience4j\.(?:thread-pool-)?bulkhead\.instances\.([^.]+)\./);
      if (m) bulkheadNames.add(m[1]);
    }
    for (const bName of bulkheadNames) {
      const maxCalls =
        this.resolveProperty(`resilience4j.bulkhead.instances.${bName}.max-concurrent-calls`) ||
        this.resolveProperty(`resilience4j.thread-pool-bulkhead.instances.${bName}.max-thread-pool-size`) ||
        '25';
      const isTp = Boolean(
        this.resolveProperty(`resilience4j.thread-pool-bulkhead.instances.${bName}.max-thread-pool-size`)
      );
      configPools.push({
        id: `pool:bulkhead:${bName}`,
        name: `Resilience4j Bulkhead (${bName})`,
        kind: 'bulkhead',
        mode: isTp ? 'platform' : 'semaphore',
        capacity: `max=${maxCalls} concurrent`,
        source: `resilience4j.${isTp ? 'thread-pool-' : ''}bulkhead.instances.${bName}`,
        note: isTp
          ? 'Dedicated fixed thread pool isolating calls from caller threads.'
          : 'Semaphore permit gate — works cleanly with virtual threads without extra OS threads.',
      });
    }

    const codeExecutors: ExecutorDef[] = [];
    const threadHops: ThreadHopDef[] = [];
    const locks: LockUsageDef[] = [];
    const contextBoundaries: ContextBoundaryDef[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      codeExecutors.push(...parsed.concurrency.executors);
      threadHops.push(...parsed.concurrency.threadHops);
      locks.push(...parsed.concurrency.locks);
      contextBoundaries.push(...parsed.concurrency.contextBoundaries);
    }

    const scheduledTriggers = this.getAsyncTriggers().filter((t) => t.kind === 'scheduled');
    const funnels: Array<{ title: string; severity: 'info' | 'warn'; detail: string }> = [];

    if (vtEnabled && this.resolveProperty('spring.task.execution.pool.core-size')) {
      funnels.push({
        title: 'Virtual Threads override spring.task.execution.pool.*',
        severity: 'info',
        detail:
          'spring.threads.virtual.enabled=true is active: Spring Boot uses SimpleAsyncTaskExecutor(virtual) instead of the platform pool sizes configured under spring.task.execution.pool.*.',
      });
    }
    if (vtEnabled && hasDatasource) {
      funnels.push({
        title: `Unbounded Virtual Threads → HikariCP (${hikariMax || '10'} conns)`,
        severity: 'warn',
        detail:
          'Virtual threads scale HTTP/I/O concurrency to thousands, so HikariCP becomes the real concurrency bottleneck. Monitor hikaricp.connections.pending.',
      });
    }
    if (vtEnabled && codeExecutors.some((e) => !e.isVirtual)) {
      const bounded = codeExecutors.filter((e) => !e.isVirtual).map((e) => e.name).slice(0, 3).join(', ');
      funnels.push({
        title: `Virtual Threads → Bounded Platform Pool (${bounded})`,
        severity: 'info',
        detail:
          'Requests enter on virtual threads but fan out into explicit platform ThreadPoolExecutor(s). This acts as a hard bulkhead/funnel.',
      });
    }

    const singletonBeans = new Set(this.getBeans().map((b) => b.typeName));
    const syncOnSingletons = locks.filter(
      (l) =>
        (l.kind === 'synchronizedMethod' || l.kind === 'synchronizedBlock') &&
        singletonBeans.has(l.enclosingClass)
    );
    if (syncOnSingletons.length > 0) {
      const classes = [...new Set(syncOnSingletons.map((l) => l.enclosingClass))];
      const withBlocking = syncOnSingletons.filter((l) => l.hasBlockingNearby);
      funnels.push({
        title: `${syncOnSingletons.length} synchronized lock(s) on singleton Spring bean(s)`,
        severity: withBlocking.length > 0 ? 'warn' : 'info',
        detail:
          `Singleton beans (${classes.slice(0, 4).join(', ')}) share one monitor across all concurrent threads.` +
          (withBlocking.length > 0 && vtEnabled
            ? ' Blocking inside synchronized pins Virtual Thread carriers on JDK 21–23 (fixed by JEP 491 in JDK 24+, though lock serialization still applies).'
            : ''),
      });
    }

    const commonPoolHops = threadHops.filter((h) => h.usesCommonPool);
    if (commonPoolHops.length > 0) {
      funnels.push({
        title: `${commonPoolHops.length} CompletableFuture call(s) using ForkJoinPool.commonPool()`,
        severity: 'warn',
        detail:
          'No explicit Executor passed — blocking work inside commonPool() can starve parallel streams and other async tasks across the JVM.',
      });
    }

    if (!vtEnabled && schedSize === '1' && scheduledTriggers.length > 1) {
      funnels.push({
        title: `${scheduledTriggers.length} @Scheduled jobs sharing 1 scheduler thread`,
        severity: 'warn',
        detail:
          'spring.task.scheduling.pool.size defaults to 1. If one scheduled job blocks, all other scheduled jobs wait.',
      });
    }

    const txThreadHops = contextBoundaries.filter((c) => c.kind === 'transactionalThreadHop');
    if (txThreadHops.length > 0) {
      funnels.push({
        title: `${txThreadHops.length} thread hop(s) inside @Transactional scope`,
        severity: 'warn',
        detail:
          `Classes (${[...new Set(txThreadHops.map((t) => t.enclosingClass))].slice(0, 4).join(', ')}) spawn async/executor tasks inside @Transactional — ThreadLocal DB transactions & SecurityContext do not propagate across threads.`,
      });
    }

    const threadLocals = contextBoundaries.filter((c) => c.kind === 'threadLocal');
    if (vtEnabled && threadLocals.length > 0) {
      funnels.push({
        title: `${threadLocals.length} ThreadLocal field(s) with Virtual Threads enabled`,
        severity: 'info',
        detail:
          'Virtual threads are not pooled, so heavy ThreadLocal caches allocate per request. Prefer JDK ScopedValue for immutable request context.',
      });
    }

    return {
      virtualThreadsEnabled: vtEnabled,
      configPools,
      codeExecutors,
      threadHops,
      locks,
      contextBoundaries,
      scheduledTriggers,
      funnels,
    };
  }

  public getBaseUrl(): string {
    if (this.customBaseUrl) {
      return this.customBaseUrl;
    }
    const configured = vscode.workspace
      .getConfiguration('springUltimate')
      .get<string>('baseUrl', '')
      .trim()
      .replace(/\/+$/, '');
    if (configured) {
      return configured;
    }
    if (this.detectedBaseUrl) {
      return this.detectedBaseUrl;
    }
    const port = this.resolveProperty('server.port') || '8080';
    const contextPath = (this.resolveProperty('server.servlet.context-path') || '').replace(/\/+$/, '');
    const normalizedCtx = contextPath && !contextPath.startsWith('/') ? '/' + contextPath : contextPath;
    return `http://localhost:${port}${normalizedCtx}`;
  }

  public getActuatorBaseUrl(): string {
    const cfgPath = vscode.workspace
      .getConfiguration('springUltimate')
      .get<string>('actuatorBasePath', '')
      .trim();
    const rawPath = cfgPath || this.resolveProperty('management.endpoints.web.base-path') || '/actuator';
    const basePath = rawPath.startsWith('/') ? rawPath.replace(/\/+$/, '') : '/' + rawPath.replace(/\/+$/, '');

    const mgmtPort = this.resolveProperty('management.server.port');
    if (mgmtPort && !this.customBaseUrl) {
      return `http://localhost:${mgmtPort}${basePath}`;
    }
    return `${this.getBaseUrl()}${basePath}`;
  }

  public getEndpoints(): SpringEndpoint[] {
    if (this.cachedEndpoints) return this.cachedEndpoints;
    const all: SpringEndpoint[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      all.push(...parsed.endpoints);
    }
    this.cachedEndpoints = all.sort(
      (a, b) => a.path.localeCompare(b.path) || a.httpMethod.localeCompare(b.httpMethod)
    );
    return this.cachedEndpoints;
  }

  public getEndpointsForFile(uri: vscode.Uri): SpringEndpoint[] {
    return this.javaFiles.get(uri.toString())?.endpoints ?? [];
  }

  public getBeans(): SpringBeanDef[] {
    if (this.cachedBeans) return this.cachedBeans;
    const raw: SpringBeanDef[] = [];
    const uris: vscode.Uri[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      raw.push(...parsed.beans);
      uris.push(parsed.uri);
    }
    const enriched = enrichBeansWithMetaAndInherited(raw, readSourceContentsForUris(uris));
    this.cachedBeans = enriched.sort((a, b) => a.typeName.localeCompare(b.typeName));
    return this.cachedBeans;
  }

  public getBeansForFile(uri: vscode.Uri): SpringBeanDef[] {
    return this.javaFiles.get(uri.toString())?.beans ?? [];
  }

  public setLiveRuntimeBeans(
    beans: Array<{ name: string; type: string; scope?: string; context: string }> | undefined
  ): void {
    const prevCount = this.liveRuntimeBeans?.length ?? -1;
    const nextCount = beans?.length ?? -1;
    if (prevCount === nextCount && nextCount <= 0) return;
    this.liveRuntimeBeans = beans && beans.length > 0 ? beans : undefined;
    this.cachedAutoBeans = undefined;
    this._onDidChange.fire();
  }

  public hasLiveRuntimeBeans(): boolean {
    return Boolean(this.liveRuntimeBeans && this.liveRuntimeBeans.length > 0);
  }

  /**
   * Returns Spring Boot auto-created / framework beans:
   * - Uses live `/actuator/beans` (excluding workspace user-created beans) when the app is running
   * - Falls back to statically inferred auto-configured beans from `pom.xml`/`build.gradle` when offline
   */
  public getAutoCreatedBeans(): AutoCreatedBeanDef[] {
    if (this.cachedAutoBeans) return this.cachedAutoBeans;
    const userBeans = this.getBeans();
    const userFqns = new Set(userBeans.map((b) => b.fqn));
    const userTypes = new Set(userBeans.map((b) => b.typeName));
    const userNames = new Set(userBeans.map((b) => b.beanName));

    if (this.liveRuntimeBeans && this.liveRuntimeBeans.length > 0) {
      const seen = new Set<string>();
      const out: AutoCreatedBeanDef[] = [];
      for (const lb of this.liveRuntimeBeans) {
        const cleanType = lb.type.replace(/\$\$SpringCGLIB\$\$.*$/, '');
        const simpleType = cleanType.split('.').pop() || cleanType || lb.name;
        if (userFqns.has(cleanType) || userTypes.has(simpleType) || userNames.has(lb.name)) {
          continue;
        }
        const dedupKey = `${lb.name}::${cleanType}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        const pkgParts = cleanType.split('.');
        const pkgShort = pkgParts.length > 1 ? pkgParts.slice(0, -1).join('.') : 'spring';
        out.push({
          beanName: lb.name,
          typeName: simpleType,
          fqn: cleanType || lb.name,
          origin: 'auto',
          source: 'actuator-live',
          autoConfigClass: pkgShort,
          starterHint: `Live Actuator (${lb.context})`,
          scope: lb.scope || 'singleton',
          description: `Live Spring-managed bean from ApplicationContext '${lb.context}'`,
          category: classifyLiveBeanCategory(cleanType || lb.name),
          matchTypes: [simpleType],
        });
      }
      this.cachedAutoBeans = out.sort((a, b) => a.typeName.localeCompare(b.typeName));
      return this.cachedAutoBeans;
    }

    const depCoords = this.getBuildFiles().flatMap((b) =>
      b.dependencies.map((d) => ({
        coord: `${d.groupId}:${d.artifactId}`,
        uri: d.uri.toString(),
        line: d.line,
      }))
    );
    this.cachedAutoBeans = inferAutoCreatedBeans(depCoords, userTypes).sort((a, b) =>
      a.typeName.localeCompare(b.typeName)
    );
    return this.cachedAutoBeans;
  }

  /** Finds workspace classes injecting a given auto-created Spring bean (e.g. MeterRegistry, ObjectMapper, JdbcTemplate). */
  public getConsumersOfAutoBean(autoBean: AutoCreatedBeanDef): SpringBeanInjection[] {
    const matchSet = new Set([autoBean.typeName, ...autoBean.matchTypes]);
    const seen = new Map<string, SpringBeanInjection>();
    for (const parsed of this.getScopedJavaFiles()) {
      for (const inj of parsed.injections) {
        if (!matchSet.has(inj.targetType)) continue;
        const key = `${inj.uri.toString()}::${inj.enclosingClass}::${inj.targetType}`;
        if (!seen.has(key)) seen.set(key, inj);
      }
    }
    return [...seen.values()];
  }

  public getBeanByTypeOrName(typeName: string, qualifier?: string): SpringBeanDef[] {
    const all = this.getBeans();
    if (qualifier) {
      const byQualifier = all.filter(
        (b) => b.beanName === qualifier || (b.qualifiers?.includes(qualifier) ?? false)
      );
      if (byQualifier.length > 0) return byQualifier;
    }
    return all.filter(
      (b) =>
        b.typeName === typeName ||
        b.fqn === typeName ||
        b.beanName === typeName ||
        b.superTypes.includes(typeName)
    );
  }

  public getInjectionsForFile(uri: vscode.Uri): SpringBeanInjection[] {
    const parsed = this.javaFiles.get(uri.toString());
    if (!parsed) return [];
    return parsed.injections.filter((inj) => this.getBeanByTypeOrName(inj.targetType, inj.qualifier).length > 0);
  }

  public getRawAutowiredFieldsForFile(uri: vscode.Uri): SpringBeanInjection[] {
    const parsed = this.javaFiles.get(uri.toString());
    if (!parsed) return [];
    return parsed.injections.filter((inj) => inj.isAutowiredField);
  }

  public getAllInjections(): SpringBeanInjection[] {
    if (this.cachedAllInjections) return this.cachedAllInjections;
    const all: SpringBeanInjection[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      for (const inj of parsed.injections) {
        if (this.getBeanByTypeOrName(inj.targetType, inj.qualifier).length > 0) {
          all.push(inj);
        }
      }
    }
    this.cachedAllInjections = all;
    return all;
  }

  public getInjectionsOfBean(bean: SpringBeanDef): SpringBeanInjection[] {
    const raw = this.getAllInjections().filter(
      (inj) =>
        inj.enclosingClass !== bean.typeName &&
        (inj.targetType === bean.typeName ||
          bean.superTypes.includes(inj.targetType) ||
          (inj.qualifier && inj.qualifier === bean.beanName))
    );
    // Deduplicate when a class has both a `private final` field and matching constructor param
    const seen = new Map<string, SpringBeanInjection>();
    for (const inj of raw) {
      const key = `${inj.uri.toString()}::${inj.enclosingClass}::${inj.targetType}`;
      const existing = seen.get(key);
      if (!existing || (existing.injectionKind !== 'field' && inj.injectionKind === 'field')) {
        seen.set(key, inj);
      }
    }
    return [...seen.values()];
  }

  public getDependenciesOfBean(bean: SpringBeanDef): Array<{ injection: SpringBeanInjection; targets: SpringBeanDef[] }> {
    const injs = this.getInjectionsForFile(bean.uri).filter(
      (inj) => inj.enclosingClass === bean.typeName
    );
    const seen = new Map<string, SpringBeanInjection>();
    for (const inj of injs) {
      const key = `${inj.targetType}::${inj.qualifier ?? ''}`;
      const existing = seen.get(key);
      if (!existing || (existing.injectionKind !== 'field' && inj.injectionKind === 'field')) {
        seen.set(key, inj);
      }
    }
    return [...seen.values()]
      .map((injection) => ({
        injection,
        targets: this.getBeanByTypeOrName(injection.targetType, injection.qualifier).filter(
          (t) => t.typeName !== bean.typeName
        ),
      }))
      .filter((entry) => entry.targets.length > 0);
  }

  public getBeanDependencyGraph(): {
    nodes: SpringBeanDef[];
    edges: Array<{ from: string; to: string; field: string }>;
    cycles: string[][];
  } {
    if (this.cachedGraph) return this.cachedGraph;
    this.cachedGraph = buildBeanDependencyGraph(
      this.getBeans(),
      this.getAllInjections(),
      (targetType, qualifier) => this.getBeanByTypeOrName(targetType, qualifier)
    );
    return this.cachedGraph;
  }

  public getSpringBootApps(): SpringBootAppDef[] {
    const all: SpringBootAppDef[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      all.push(...parsed.springBootApps);
    }
    return all;
  }

  private async indexBuildUri(uri: vscode.Uri): Promise<void> {
    if (this.shouldIgnore(uri)) return;
    try {
      const content = await this.readUriText(uri);
      const parsed = uri.fsPath.endsWith('pom.xml')
        ? parseMavenPom(uri, content)
        : parseGradleBuild(uri, content);
      this.buildFiles.set(uri.toString(), parsed);
      this.invalidateCache();
    } catch {
      // ignore transient delete
    }
  }

  public getBuildFiles(): ParsedBuildFile[] {
    return selectModuleScopedBuildFiles([...this.buildFiles.values()], this.activeModuleDir);
  }

  public getDependenciesExplorerModel() {
    const builds = this.getBuildFiles();
    const leafProps = this.getLeafProperties();
    const composeServices = this.getComposeFiles().flatMap((cf) => cf.services);
    const javaFiles = this.getAllJavaFiles();

    const springBootVersion = builds.find((b) => b.springBootVersion)?.springBootVersion;
    const javaVersion = builds.find((b) => b.javaVersion)?.javaVersion;

    const projectDeps = builds.flatMap((b) =>
      b.dependencies.map((dep) => {
        const profile = matchCatalogForDependency(dep.groupId, dep.artifactId);
        const matchedProps = profile?.configPrefixes
          ? leafProps
              .filter((p) => profile.configPrefixes!.some((pre) => p.key.startsWith(pre)))
              .slice(0, 8)
              .map((p) => ({
                key: p.key,
                value: this.resolveProperty(p.key) ?? p.rawValue,
                uri: p.uri.toString(),
                line: p.line,
              }))
          : [];

        const matchedDocker = profile?.dockerHints
          ? composeServices
              .filter((s) => {
                const hay = `${s.name} ${s.image ?? ''}`.toLowerCase();
                return profile.dockerHints!.some((h) => hay.includes(h));
              })
              .map((s) => ({ name: s.name, ports: s.hostPorts, image: s.image }))
          : [];

        const matchedBeans = profile?.packagePrefixes
          ? javaFiles
              .filter((jf) =>
                jf.imports.some((imp) => profile.packagePrefixes.some((pre) => imp.startsWith(pre)))
              )
              .slice(0, 6)
              .map((jf) => {
                const primaryBean = jf.beans[0];
                return {
                  name: primaryBean?.typeName || path.basename(jf.uri.fsPath).replace(/\.(java|kt)$/, ''),
                  uri: jf.uri.toString(),
                  line: primaryBean?.line ?? 0,
                };
              })
          : [];

        return {
          groupId: dep.groupId,
          artifactId: dep.artifactId,
          version: dep.version || '',
          scope: dep.scope,
          buildTool: dep.buildTool,
          moduleName: dep.moduleName,
          uri: dep.uri.toString(),
          line: dep.line,
          comment: dep.comment || '',
          catalogId: profile?.id || '',
          name: profile?.name || dep.artifactId,
          emoji: profile?.emoji || '📦',
          nickname: profile?.nickname || 'Workspace Dependency',
          category: profile?.category || 'serialization-util',
          categoryLabel: profile?.categoryLabel || 'Other Library',
          color: profile?.color || '#78909C',
          protocol: profile?.protocol || '',
          tagline: profile?.tagline || dep.comment || `${dep.groupId}:${dep.artifactId}`,
          underTheHood: profile?.underTheHood || '',
          pullsIn: profile?.pullsIn || [],
          springAutoConfig: profile?.springAutoConfig || [],
          gotchas: profile?.gotchas || [],
          commonExceptions: profile?.commonExceptions || [],
          packagePrefixes: profile?.packagePrefixes || [],
          matchedProps,
          matchedDocker,
          matchedBeans,
        };
      })
    );

    const installedCatalogIds = new Set(projectDeps.map((d) => d.catalogId).filter(Boolean));
    const catalog = JAVA_SPRING_LIB_CATALOG.map((lib) => ({
      ...lib,
      installed: installedCatalogIds.has(lib.id),
    }));

    return {
      springBootVersion: springBootVersion || '',
      javaVersion: javaVersion || '',
      buildTools: [...new Set(builds.map((b) => b.buildTool))],
      projectDeps,
      catalog,
    };
  }

  public getComposeFiles(): ComposeFileDef[] {
    return [...this.composeFiles.values()];
  }

  public getAopSelfCallsForFile(uri: vscode.Uri): AopSelfCall[] {
    return this.javaFiles.get(uri.toString())?.aopSelfCalls ?? [];
  }

  public getAllJavaFiles(): ParsedJavaFile[] {
    return this.getScopedJavaFiles();
  }

  /**
   * Traces HTTP endpoints that reach a given bean (directly or via 1-2 hops of bean injection).
   */
  public traceEntryPointsForBean(beanTypeName: string): SpringEndpoint[] {
    const graph = this.getBeanDependencyGraph();
    const visited = new Set<string>([beanTypeName]);
    const queue: string[] = [beanTypeName];

    // Reverse BFS up to 3 hops along cached consumer -> dependency edges
    for (let depth = 0; depth < 3 && queue.length > 0; depth++) {
      const batch = queue.splice(0, queue.length);
      for (const cur of batch) {
        for (const edge of graph.edges) {
          if (edge.to === cur && !visited.has(edge.from)) {
            visited.add(edge.from);
            queue.push(edge.from);
          }
        }
      }
    }

    return this.getEndpoints().filter((ep) => visited.has(ep.controllerClass));
  }

  public getPrimaryConfigFileUri(): vscode.Uri | undefined {
    const uris = [...this.configFiles.keys()].map((s) => vscode.Uri.parse(s));
    return (
      uris.find((u) => /application\.ya?ml$/i.test(u.fsPath)) ??
      uris.find((u) => /application\.properties$/i.test(u.fsPath)) ??
      uris[0]
    );
  }

  public getAllProperties(): SpringPropertyDef[] {
    if (this.cachedAllProperties) return this.cachedAllProperties;
    const all: SpringPropertyDef[] = [];
    const byKey = new Map<string, SpringPropertyDef[]>();
    const byCanonical = new Map<string, SpringPropertyDef[]>();
    for (const cfg of this.configFiles.values()) {
      for (const p of cfg.properties) {
        if (!isPathInModule(p.uri.fsPath, this.activeModuleDir)) continue;
        all.push(p);
        let list = byKey.get(p.key);
        if (!list) {
          list = [];
          byKey.set(p.key, list);
        }
        list.push(p);

        const canon = toCanonicalSpringPropertyKey(p.key);
        if (canon) {
          let cList = byCanonical.get(canon);
          if (!cList) {
            cList = [];
            byCanonical.set(canon, cList);
          }
          cList.push(p);
        }
      }
    }
    this.cachedAllProperties = all;
    this.cachedPropsByKey = byKey;
    this.cachedPropsByCanonicalKey = byCanonical;
    return all;
  }

  public getLeafProperties(): SpringPropertyDef[] {
    return this.getAllProperties().filter((p) => p.rawValue !== '');
  }

  public getPropertiesForFile(uri: vscode.Uri): SpringPropertyDef[] {
    return this.configFiles.get(uri.toString())?.properties ?? [];
  }

  public getPlaceholdersForFile(uri: vscode.Uri): PropertyPlaceholderRef[] {
    return this.configFiles.get(uri.toString())?.placeholders ?? [];
  }

  public getPropertyDefinitions(key: string): SpringPropertyDef[] {
    if (!this.cachedPropsByKey) this.getAllProperties();
    const exact = this.cachedPropsByKey?.get(key);
    if (exact && exact.length > 0) return exact;
    const canon = toCanonicalSpringPropertyKey(key);
    return (canon ? this.cachedPropsByCanonicalKey?.get(canon) : undefined) ?? [];
  }

  public getPropertiesByPrefix(prefix: string): SpringPropertyDef[] {
    const normalized = prefix.replace(/\.+$/, '');
    return this.getAllProperties().filter(
      (p) => p.key === normalized || p.key.startsWith(`${normalized}.`)
    );
  }

  public getPropertyUsagesForFile(uri: vscode.Uri): SpringPropertyUsage[] {
    return this.javaFiles.get(uri.toString())?.propertyUsages ?? [];
  }

  public getAllPropertyUsages(): SpringPropertyUsage[] {
    const all: SpringPropertyUsage[] = [];
    for (const parsed of this.getScopedJavaFiles()) {
      all.push(...parsed.propertyUsages);
    }
    return all;
  }

  public getPropertyUsages(key: string): SpringPropertyUsage[] {
    return this.getAllPropertyUsages().filter(
      (u) => u.key === key || (u.kind === 'configProperties' && key.startsWith(`${u.key}.`))
    );
  }

  public resolveProperty(key: string, profileOverride?: string): string | undefined {
    const targetProfile = profileOverride ?? this.activeProfile;
    const modDir = this.activeModuleDir;
    const pickBest = (k: string): string | undefined => {
      const defs = this.getPropertyDefinitions(k).filter((d) => d.rawValue !== '');
      if (defs.length === 0) return undefined;
      const scoped = modDir
        ? defs.filter((d) => d.uri.fsPath.startsWith(modDir + path.sep) || d.uri.fsPath === modDir)
        : [];
      const pool = scoped.length > 0 ? scoped : defs;
      const byProfile = pool.find((d) => d.profile === targetProfile);
      const byDefault = pool.find((d) => d.profile === 'default');
      return (byProfile ?? byDefault ?? pool[0]).rawValue;
    };

    const raw = pickBest(key);
    if (raw === undefined) return undefined;
    return resolvePlaceholders(raw, pickBest);
  }

  public getAllPropertyMetadata(): SpringPropertyMetadata[] {
    if (this.cachedMetadata) return this.cachedMetadata;
    const byName = new Map<string, SpringPropertyMetadata>();

    for (const b of BUILTIN_SPRING_METADATA) {
      byName.set(b.name, b);
    }

    // Synthesize from @ConfigurationProperties classes/records in workspace
    for (const parsed of this.javaFiles.values()) {
      for (const schema of parsed.schemas) {
        if (!schema.configPropertiesPrefix) continue;
        const prefix = schema.configPropertiesPrefix.replace(/\.+$/, '');
        for (const field of schema.fields) {
          const propName = `${prefix}.${camelToKebab(field.name)}`;
          byName.set(propName, {
            name: propName,
            type: field.javaType,
            defaultValue: field.defaultLiteral,
            description: `Bound to ${schema.typeName}.${field.name} (@ConfigurationProperties("${prefix}"))`,
            source: 'config-properties',
          });
        }
      }
    }

    // Workspace META-INF/*spring-configuration-metadata.json takes highest precedence
    for (const list of this.metadataFiles.values()) {
      for (const item of list) {
        byName.set(item.name, item);
      }
    }

    this.cachedMetadataMap = byName;
    this.cachedMetadata = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    return this.cachedMetadata;
  }

  public findPropertyMetadata(key: string): SpringPropertyMetadata | undefined {
    if (!this.cachedMetadataMap) this.getAllPropertyMetadata();
    return this.cachedMetadataMap?.get(key);
  }

  public getSchemaByType(typeName: string): JavaTypeSchema | undefined {
    for (const parsed of this.javaFiles.values()) {
      const found = parsed.schemas.find((s) => s.typeName === typeName || s.fqn === typeName);
      if (found) return found;
    }
    return undefined;
  }

  public generateSampleJsonForType(typeName: string, depth = 0): unknown {
    if (depth > 3) {
      return {};
    }
    const clean = typeName.trim();
    if (/^(String|CharSequence|UUID)$/.test(clean)) return 'sample';
    if (/^(int|Integer|long|Long|short|Short|byte|Byte)$/.test(clean)) return 1;
    if (/^(double|Double|float|Float|BigDecimal)$/.test(clean)) return 0.5;
    if (/^(boolean|Boolean)$/.test(clean)) return true;
    if (/^(Instant|LocalDateTime|OffsetDateTime|ZonedDateTime)$/.test(clean)) return new Date().toISOString();
    if (/^LocalDate$/.test(clean)) return new Date().toISOString().slice(0, 10);
    if (/^Duration$/.test(clean)) return 'PT1S';
    if (/^(List|Set|Collection)<(.+)>$/.test(clean)) {
      const inner = clean.match(/<(.+)>$/)?.[1] ?? 'String';
      return [this.generateSampleJsonForType(inner, depth + 1)];
    }
    if (/^Map</.test(clean)) {
      return { key: 'value' };
    }

    const schema = this.getSchemaByType(clean);
    if (!schema) {
      return {};
    }
    if (schema.kind === 'enum') {
      return schema.enumConstants?.[0] ?? 'VALUE';
    }

    const obj: Record<string, unknown> = {};
    for (const field of schema.fields) {
      obj[field.name] = this.inferFieldSample(field.name, field.javaType, field.defaultLiteral, depth + 1);
    }
    return obj;
  }

  private inferFieldSample(name: string, javaType: string, defaultLit: string | undefined, depth: number): unknown {
    if (defaultLit) {
      if (defaultLit === 'true') return true;
      if (defaultLit === 'false') return false;
      if (/^-?\d+(\.\d+)?[LlFfDd]?$/.test(defaultLit)) {
        return Number(defaultLit.replace(/[LlFfDd]$/, ''));
      }
      if (/^"[^"]*"$/.test(defaultLit)) {
        return defaultLit.slice(1, -1);
      }
    }
    const lower = name.toLowerCase();
    const baseType = javaType.replace(/<.*>/, '').trim();
    if (baseType === 'String') {
      if (lower.includes('id')) return 'id-001';
      if (lower.includes('name')) return 'sample-name';
      if (lower.includes('mode') || lower.includes('strategy')) return 'DEFAULT';
      if (lower.includes('url')) return 'http://localhost:8080';
      return 'sample';
    }
    if (/^(int|Integer|long|Long)$/.test(baseType)) {
      if (lower.includes('ms') || lower.includes('delay') || lower.includes('timeout')) return 200;
      if (lower.includes('attempt') || lower.includes('retry')) return 3;
      if (lower.includes('limit') || lower.includes('max') || lower.includes('size')) return 10;
      return 1;
    }
    if (/^(double|Double|float|Float)$/.test(baseType)) {
      if (lower.includes('rate') || lower.includes('ratio') || lower.includes('jitter')) return 0.5;
      if (lower.includes('multiplier')) return 2.0;
      return 1.0;
    }
    return this.generateSampleJsonForType(javaType, depth);
  }

  public dispose(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    for (const t of this.docEditTimers.values()) {
      clearTimeout(t);
    }
    this.docEditTimers.clear();
    this.disposables.forEach((d) => d.dispose());
  }
}
