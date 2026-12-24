import type * as vscode from 'vscode';

export interface GrpcRpcDef {
  serviceName: string;
  rpcName: string;
  requestType: string;
  responseType: string;
  streaming?: 'client' | 'server' | 'bidi';
  uri: vscode.Uri;
  line: number;
}

export interface GrpcServiceImplDef {
  className: string;
  baseService: string;
  methods: string[];
  uri: vscode.Uri;
  line: number;
}

export interface FileGrpcCodeFacts {
  services: GrpcServiceImplDef[];
}

export function parseGrpcCodeFacts(uri: vscode.Uri, content: string): FileGrpcCodeFacts {
  const services: GrpcServiceImplDef[] = [];
  if (!/(?:@GrpcService\b|Grpc\.\w+ImplBase|CoroutineImplBase)/.test(content)) {
    return { services };
  }

  const lines = content.split(/\r?\n/);
  let hasGrpcAnn = false;
  let activeService: GrpcServiceImplDef | undefined;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    if (!trimmed) continue;

    if (/@GrpcService\b/.test(trimmed)) {
      hasGrpcAnn = true;
      continue;
    }

    const clsM = trimmed.match(/\bclass\s+(\w+)[^{]*(?:extends|:)\s*([\w.<>]+)/);
    if (clsM && (hasGrpcAnn || /ImplBase\b/.test(clsM[2]))) {
      const baseRaw = clsM[2].replace(/<.*>/, '');
      const baseService = baseRaw
        .replace(/Grpc\.\w+ImplBase$/, '')
        .replace(/CoroutineImplBase$/, '')
        .replace(/ImplBase$/, '');
      activeService = {
        className: clsM[1],
        baseService: baseService || baseRaw,
        methods: [],
        uri,
        line: i,
      };
      services.push(activeService);
      hasGrpcAnn = false;
      continue;
    }

    if (activeService) {
      const rpcMethodM = trimmed.match(
        /\b(?:public\s+void|override\s+(?:suspend\s+)?fun)\s+(\w+)\s*\([^)]*(?:StreamObserver|Request)/
      );
      if (rpcMethodM) {
        activeService.methods.push(rpcMethodM[1]);
      }
    }
  }

  return { services };
}

export function parseProtoFile(uri: vscode.Uri, content: string): GrpcRpcDef[] {
  const rpcs: GrpcRpcDef[] = [];
  const lines = content.split(/\r?\n/);
  let currentService = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    if (!trimmed) continue;

    const svcM = trimmed.match(/^service\s+(\w+)\s*\{/);
    if (svcM) {
      currentService = svcM[1];
      continue;
    }

    if (currentService && trimmed.startsWith('}')) {
      currentService = '';
      continue;
    }

    if (currentService) {
      const rpcM = trimmed.match(
        /^rpc\s+(\w+)\s*\(\s*(stream\s+)?([\w.]+)\s*\)\s*returns\s*\(\s*(stream\s+)?([\w.]+)\s*\)/
      );
      if (rpcM) {
        const clientStream = Boolean(rpcM[2]);
        const serverStream = Boolean(rpcM[4]);
        rpcs.push({
          serviceName: currentService,
          rpcName: rpcM[1],
          requestType: rpcM[3],
          responseType: rpcM[5],
          streaming:
            clientStream && serverStream
              ? 'bidi'
              : clientStream
                ? 'client'
                : serverStream
                  ? 'server'
                  : undefined,
          uri,
          line: i,
        });
      }
    }
  }

  return rpcs;
}
