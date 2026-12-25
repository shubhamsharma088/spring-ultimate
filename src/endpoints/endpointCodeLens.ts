import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringEndpoint } from '../index/javaParser';

export class EndpointCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
  private readonly indexSub: vscode.Disposable;

  constructor(private readonly index: SpringIndex) {
    this.indexSub = index.onDidChange(() => this._onDidChangeCodeLenses.fire());
  }

  public dispose(): void {
    this.indexSub.dispose();
    this._onDidChangeCodeLenses.dispose();
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showCodeLens', true);
    if (!enabled) {
      return [];
    }

    const endpoints = this.index.getEndpointsForFile(document.uri);
    const lenses: vscode.CodeLens[] = [];

    for (const ep of endpoints) {
      const range = new vscode.Range(ep.line, 0, ep.line, 0);

      const verSuffix = ep.apiVersion ? ` [v${ep.apiVersion}]` : '';
      lenses.push(
        new vscode.CodeLens(range, {
          title: `$(play) Run ${ep.httpMethod} ${ep.path}${verSuffix}`,
          tooltip: `Open Spring Ultimate HTTP Runner for ${ep.httpMethod} ${this.index.getBaseUrl()}${ep.path}${verSuffix}`,
          command: 'springUltimate.openHttpRunner',
          arguments: [ep],
        }),
        new vscode.CodeLens(range, {
          title: '$(zap) Burst Test',
          tooltip: `Run concurrent load/chaos burst test against ${ep.httpMethod} ${ep.path}`,
          command: 'springUltimate.openBurstRunner',
          arguments: [ep],
        }),
        new vscode.CodeLens(range, {
          title: '$(copy) cURL',
          tooltip: 'Copy ready-to-run cURL command to clipboard',
          command: 'springUltimate.copyCurl',
          arguments: [ep],
        })
      );
    }

    // GraphQL @QueryMapping / @MutationMapping & Test Run/Debug CodeLens (only when feature is active)
    const allowGraphQl = this.index.isFeatureActive('graphql');
    const allowTests = this.index.isFeatureActive('testIntelligence');
    if (allowGraphQl || allowTests) {
      const parsedFile = this.index.getAllJavaFiles().find((f) => f.uri.toString() === document.uri.toString());
      if (parsedFile) {
        if (allowGraphQl) {
          for (const op of parsedFile.graphql.operations) {
            if (op.kind === 'Query' || op.kind === 'Mutation') {
              const range = new vscode.Range(op.line, 0, op.line, 0);
              lenses.push(
                new vscode.CodeLens(range, {
                  title: `$(play) Run GraphQL ${op.kind} ${op.operationName}`,
                  tooltip: `Execute GraphQL ${op.kind} against POST ${this.index.getBaseUrl()}/graphql`,
                  command: 'springUltimate.openGraphQlRunner',
                  arguments: [op],
                })
              );
            }
          }
        }

        // Spring Test Run / Debug CodeLens
        const suite = allowTests ? parsedFile.testSuite : undefined;
        if (suite) {
          const clsRange = new vscode.Range(suite.line, 0, suite.line, 0);
          lenses.push(
            new vscode.CodeLens(clsRange, {
              title: `$(play) Run ${suite.className} (${suite.sliceKind})`,
              tooltip: `Run ${suite.className} via Maven/Gradle`,
              command: 'springUltimate.runTest',
              arguments: [suite.className, undefined, false],
            }),
            new vscode.CodeLens(clsRange, {
              title: '$(debug-alt) Debug Test',
              tooltip: `Debug ${suite.className} via Maven/Gradle`,
              command: 'springUltimate.runTest',
              arguments: [suite.className, undefined, true],
            })
          );
          for (const tm of suite.testMethods) {
            const mRange = new vscode.Range(tm.line, 0, tm.line, 0);
            lenses.push(
              new vscode.CodeLens(mRange, {
                title: `$(play) Run ${tm.name}()`,
                tooltip: `Run ${suite.className}#${tm.name}`,
                command: 'springUltimate.runTest',
                arguments: [suite.className, tm.name, false],
              })
            );
          }
        }
      }
    }

    return lenses;
  }
}

export function buildCurlCommand(index: SpringIndex, endpoint: SpringEndpoint): string {
  const baseUrl = index.getBaseUrl().replace(/\/+$/, '');
  let resolvedPath = endpoint.path.startsWith('/') ? endpoint.path : `/${endpoint.path}`;
  const cleanApiVersion = endpoint.apiVersion ? endpoint.apiVersion.replace(/\+$/, '').trim() : undefined;

  if (cleanApiVersion && resolvedPath.includes('{version}')) {
    resolvedPath = resolvedPath.replace(/\{version\}/g, cleanApiVersion);
  }

  for (const p of endpoint.params.filter((x) => x.kind === 'path')) {
    if (p.name === 'version' && cleanApiVersion) {
      resolvedPath = resolvedPath.replace(`{${p.name}}`, cleanApiVersion);
    } else {
      resolvedPath = resolvedPath.replace(`{${p.name}}`, p.defaultValue || `sample-${p.name}`);
    }
  }

  const queryParams = endpoint.params
    .filter((x) => x.kind === 'query')
    .map((x) => `${encodeURIComponent(x.name)}=${encodeURIComponent(x.defaultValue || 'sample')}`);

  const versionQueryParam =
    index.resolveProperty('spring.mvc.apiversion.use.query-parameter') ||
    index.resolveProperty('spring.webflux.apiversion.use.query-parameter');
  const versionHeaderName =
    index.resolveProperty('spring.mvc.apiversion.use.header') ||
    index.resolveProperty('spring.webflux.apiversion.use.header');
  const versionMediaParam =
    index.resolveProperty('spring.mvc.apiversion.use.media-type-parameter') ||
    index.resolveProperty('spring.webflux.apiversion.use.media-type-parameter');

  const pathEmbeddedVersion = Boolean(endpoint.apiVersion && endpoint.path.includes('{version}'));
  if (cleanApiVersion && !pathEmbeddedVersion && versionQueryParam) {
    queryParams.push(`${encodeURIComponent(versionQueryParam)}=${encodeURIComponent(cleanApiVersion)}`);
  }

  const fullUrl = `${baseUrl}${resolvedPath}${queryParams.length > 0 ? '?' + queryParams.join('&') : ''}`;
  const parts = [`curl -i -X ${endpoint.httpMethod} '${fullUrl}'`];

  if (cleanApiVersion && !pathEmbeddedVersion && !versionQueryParam) {
    if (versionMediaParam) {
      parts.push(`-H 'Accept: application/json;${versionMediaParam}=${cleanApiVersion}'`);
    } else {
      parts.push(`-H '${versionHeaderName || 'API-Version'}: ${cleanApiVersion}'`);
    }
  }

  for (const h of endpoint.params.filter((x) => x.kind === 'header')) {
    parts.push(`-H '${h.name}: ${h.defaultValue || 'value'}'`);
  }

  if (endpoint.requestBodyType) {
    const sample = index.generateSampleJsonForType(endpoint.requestBodyType);
    parts.push(`-H 'Content-Type: application/json'`);
    parts.push(`-d '${JSON.stringify(sample)}'`);
  }

  return parts.join(' \\\n  ');
}
