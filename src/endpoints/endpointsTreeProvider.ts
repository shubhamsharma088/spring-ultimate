import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { AsyncTriggerKind, HttpMethod, SpringAsyncTrigger, SpringEndpoint } from '../index/javaParser';
import type { WebSocketEndpointDef } from '../index/webPipelineParser';
import type { GraphQlOperationDef } from '../index/graphqlParser';
import type { GrpcRpcDef, GrpcServiceImplDef } from '../index/grpcParser';
import { TreeExpandState } from '../navigation/treeExpandHelper';

class WebSocketGroupNode extends vscode.TreeItem {
  constructor(public readonly endpoints: WebSocketEndpointDef[]) {
    super('WS / STOMP', vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'}`;
    this.iconPath = new vscode.ThemeIcon('plug', new vscode.ThemeColor('charts.blue'));
    this.contextValue = 'wsGroup';
  }
}

class WebSocketTreeItem extends vscode.TreeItem {
  constructor(ws: WebSocketEndpointDef) {
    super(`${ws.kind}  ${ws.destination}`, vscode.TreeItemCollapsibleState.None);
    this.description = ws.sendTo ? `→ ${ws.sendTo} • ${ws.enclosingClass}` : `${ws.enclosingClass}.${ws.methodName}()`;
    this.iconPath = new vscode.ThemeIcon('plug', new vscode.ThemeColor('charts.green'));
    this.command = {
      command: 'springUltimate.jumpToLocation',
      title: 'Jump to WebSocket Endpoint',
      arguments: [ws.uri, ws.line, 0],
    };
  }
}

class GraphQlGroupNode extends vscode.TreeItem {
  constructor(public readonly operations: GraphQlOperationDef[]) {
    super('GraphQL', vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${operations.length} op${operations.length === 1 ? '' : 's'}`;
    this.iconPath = new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor('charts.purple'));
    this.contextValue = 'graphqlGroup';
  }
}

class GraphQlTreeItem extends vscode.TreeItem {
  constructor(op: GraphQlOperationDef) {
    super(`${op.kind}  ${op.parentType}.${op.operationName}`, vscode.TreeItemCollapsibleState.None);
    this.description = `${op.enclosingClass}.${op.methodName}()`;
    this.tooltip = `Click to open in GraphQL HTTP Workbench (POST /graphql)`;
    this.iconPath = new vscode.ThemeIcon(
      op.kind === 'Mutation' ? 'edit' : op.kind === 'Subscription' ? 'radio-tower' : 'search',
      new vscode.ThemeColor(op.hasNPlusOneRisk ? 'charts.orange' : 'charts.purple')
    );
    this.command = {
      command: 'springUltimate.openGraphQlRunner',
      title: 'Open GraphQL Query in HTTP Workbench',
      arguments: [op],
    };
  }
}

class GrpcGroupNode extends vscode.TreeItem {
  constructor(
    public readonly services: GrpcServiceImplDef[],
    public readonly rpcs: GrpcRpcDef[]
  ) {
    super('gRPC Services', vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${services.length} svc • ${rpcs.length} rpc`;
    this.iconPath = new vscode.ThemeIcon('circuit-board', new vscode.ThemeColor('charts.green'));
    this.contextValue = 'grpcGroup';
  }
}

class GrpcTreeItem extends vscode.TreeItem {
  constructor(label: string, description: string, uri: vscode.Uri, line: number) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.iconPath = new vscode.ThemeIcon('symbol-interface', new vscode.ThemeColor('charts.green'));
    this.command = {
      command: 'springUltimate.jumpToLocation',
      title: 'Jump to gRPC Definition',
      arguments: [uri, line, 0],
    };
  }
}

class AsyncTriggersGroupNode extends vscode.TreeItem {
  constructor(public readonly triggers: SpringAsyncTrigger[]) {
    super('Async / Events / Scheduled', vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${triggers.length} trigger${triggers.length === 1 ? '' : 's'}`;
    this.iconPath = new vscode.ThemeIcon('radio-tower', new vscode.ThemeColor('charts.purple'));
    this.contextValue = 'asyncGroup';
  }
}

class AsyncTriggerTreeItem extends vscode.TreeItem {
  constructor(trigger: SpringAsyncTrigger) {
    super(`@${trigger.annotation}  ${trigger.detail}`, vscode.TreeItemCollapsibleState.None);
    this.description = `${trigger.enclosingClass}.${trigger.methodName}()`;
    this.iconPath = AsyncTriggerTreeItem.iconForKind(trigger.kind);
    this.command = {
      command: 'springUltimate.jumpToLocation',
      title: 'Jump to Async Trigger',
      arguments: [trigger.uri, trigger.line, 0],
    };
  }

  private static iconForKind(kind: AsyncTriggerKind): vscode.ThemeIcon {
    switch (kind) {
      case 'scheduled':
        return new vscode.ThemeIcon('watch', new vscode.ThemeColor('charts.orange'));
      case 'event':
        return new vscode.ThemeIcon('bell', new vscode.ThemeColor('charts.yellow'));
      default:
        return new vscode.ThemeIcon('radio-tower', new vscode.ThemeColor('charts.purple'));
    }
  }
}

class ControllerNode extends vscode.TreeItem {
  constructor(
    public readonly controllerName: string,
    public readonly endpoints: SpringEndpoint[]
  ) {
    super(controllerName, vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'}`;
    this.iconPath = new vscode.ThemeIcon('globe', new vscode.ThemeColor('charts.blue'));
    this.contextValue = 'controller';
  }
}

export class EndpointTreeItem extends vscode.TreeItem {
  constructor(
    public readonly endpoint: SpringEndpoint,
    baseUrl: string
  ) {
    super(`${endpoint.httpMethod}  ${endpoint.path}`, vscode.TreeItemCollapsibleState.None);
    this.description = endpoint.methodName;
    this.tooltip = new vscode.MarkdownString(
      `**${endpoint.httpMethod}** \`${baseUrl}${endpoint.path}\`\n\nController: \`${endpoint.controllerClass}.${endpoint.methodName}()\``
    );
    this.iconPath = EndpointTreeItem.iconForMethod(endpoint.httpMethod);
    this.contextValue = 'endpoint';
    this.command = {
      command: 'springUltimate.jumpToLocation',
      title: 'Jump to Endpoint',
      arguments: [endpoint.uri, endpoint.line, 0],
    };
  }

  private static iconForMethod(method: HttpMethod): vscode.ThemeIcon {
    switch (method) {
      case 'GET':
        return new vscode.ThemeIcon('arrow-down', new vscode.ThemeColor('charts.green'));
      case 'POST':
        return new vscode.ThemeIcon('add', new vscode.ThemeColor('charts.blue'));
      case 'PUT':
        return new vscode.ThemeIcon('edit', new vscode.ThemeColor('charts.orange'));
      case 'PATCH':
        return new vscode.ThemeIcon('diff-modified', new vscode.ThemeColor('charts.purple'));
      case 'DELETE':
        return new vscode.ThemeIcon('trash', new vscode.ThemeColor('charts.red'));
      default:
        return new vscode.ThemeIcon('globe');
    }
  }
}

type EndpointTreeNode =
  | ControllerNode
  | EndpointTreeItem
  | AsyncTriggersGroupNode
  | AsyncTriggerTreeItem
  | WebSocketGroupNode
  | WebSocketTreeItem
  | GraphQlGroupNode
  | GraphQlTreeItem
  | GrpcGroupNode
  | GrpcTreeItem;

export class EndpointsTreeProvider implements vscode.TreeDataProvider<EndpointTreeNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<EndpointTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly expandState = new TreeExpandState('springUltimate.endpoints.allExpanded', true);
  private readonly indexSub: vscode.Disposable;

  constructor(private readonly index: SpringIndex) {
    this.indexSub = index.onDidChange(() => this._onDidChangeTreeData.fire());
  }

  public dispose(): void {
    this.indexSub.dispose();
    this._onDidChangeTreeData.dispose();
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public expandAll(): void {
    this.expandState.expandAll();
    this._onDidChangeTreeData.fire();
  }

  public collapseAll(): void {
    this.expandState.collapseAll();
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: EndpointTreeNode): vscode.TreeItem {
    return this.expandState.apply(element);
  }

  public getChildren(element?: EndpointTreeNode): EndpointTreeNode[] {
    if (!element) {
      const endpoints = this.index.getEndpoints();
      const triggers = this.index.getAsyncTriggers();
      const grouped = new Map<string, SpringEndpoint[]>();
      for (const ep of endpoints) {
        const list = grouped.get(ep.controllerClass) ?? [];
        list.push(ep);
        grouped.set(ep.controllerClass, list);
      }
      const roots: EndpointTreeNode[] = [...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, eps], idx) => {
          const node = new ControllerNode(name, eps);
          node.id = `ctrl:${name}:${eps[0]?.uri.toString() ?? idx}:${idx}`;
          return node;
        });

      const wsEndpoints = this.index.isFeatureActive('webPipeline')
        ? this.index.getWebPipelineModel().webSockets
        : [];
      if (wsEndpoints.length > 0) {
        const wsNode = new WebSocketGroupNode(wsEndpoints);
        wsNode.id = 'epGroup:ws';
        roots.push(wsNode);
      }

      const gqlOps = this.index.isFeatureActive('graphql')
        ? this.index.getGraphQlModel().operations
        : [];
      if (gqlOps.length > 0) {
        const gqlNode = new GraphQlGroupNode(gqlOps);
        gqlNode.id = 'epGroup:graphql';
        roots.push(gqlNode);
      }

      const grpcModel = this.index.isFeatureActive('grpc')
        ? this.index.getGrpcModel()
        : { services: [], rpcs: [] };
      if (grpcModel.services.length > 0 || grpcModel.rpcs.length > 0) {
        const grpcNode = new GrpcGroupNode(grpcModel.services, grpcModel.rpcs);
        grpcNode.id = 'epGroup:grpc';
        roots.push(grpcNode);
      }

      if (triggers.length > 0) {
        const asyncNode = new AsyncTriggersGroupNode(triggers);
        asyncNode.id = 'epGroup:async';
        roots.push(asyncNode);
      }
      return roots;
    }

    if (element instanceof ControllerNode) {
      const baseUrl = this.index.getBaseUrl();
      return element.endpoints.map((ep) => new EndpointTreeItem(ep, baseUrl));
    }

    if (element instanceof WebSocketGroupNode) {
      return element.endpoints.map((ws) => new WebSocketTreeItem(ws));
    }

    if (element instanceof GraphQlGroupNode) {
      return element.operations.map((op) => new GraphQlTreeItem(op));
    }

    if (element instanceof GrpcGroupNode) {
      const items: GrpcTreeItem[] = [];
      for (const s of element.services) {
        items.push(new GrpcTreeItem(`@GrpcService ${s.className}`, s.baseService, s.uri, s.line));
      }
      for (const r of element.rpcs) {
        items.push(
          new GrpcTreeItem(
            `rpc ${r.serviceName}.${r.rpcName}`,
            `(${r.requestType}) → ${r.responseType}${r.streaming ? ` [${r.streaming}]` : ''}`,
            r.uri,
            r.line
          )
        );
      }
      return items;
    }

    if (element instanceof AsyncTriggersGroupNode) {
      return element.triggers.map((t) => new AsyncTriggerTreeItem(t));
    }

    return [];
  }
}
