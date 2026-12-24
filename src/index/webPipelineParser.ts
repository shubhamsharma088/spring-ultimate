import type * as vscode from 'vscode';

export interface ExceptionHandlerDef {
  adviceClass: string;
  isRestAdvice: boolean;
  methodName: string;
  handledExceptions: string[];
  httpStatus?: string;
  returnsProblemDetail: boolean;
  uri: vscode.Uri;
  line: number;
}

export interface WebMiddlewareDef {
  kind: 'OncePerRequestFilter' | 'ServletFilter' | 'HandlerInterceptor' | 'WebFilter';
  className: string;
  order?: number;
  orderExpr?: string;
  urlPatterns: string[];
  uri: vscode.Uri;
  line: number;
}

export interface WebSocketEndpointDef {
  kind: 'MessageMapping' | 'SubscribeMapping' | 'StompEndpoint' | 'WebSocketHandler';
  destination: string;
  sendTo?: string;
  enclosingClass: string;
  methodName: string;
  uri: vscode.Uri;
  line: number;
}

export interface ReactiveBlockingCallDef {
  callKind: 'block' | 'sleep' | 'jdbcOrJpa';
  expression: string;
  enclosingClass: string;
  enclosingMethod: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileWebPipelineFacts {
  isReactiveFile: boolean;
  exceptionHandlers: ExceptionHandlerDef[];
  middlewares: WebMiddlewareDef[];
  webSockets: WebSocketEndpointDef[];
  reactiveBlockingCalls: ReactiveBlockingCallDef[];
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

function parseOrderValue(raw: string): { order?: number; expr?: string } {
  const trimmed = raw.trim();
  if (/HIGHEST_PRECEDENCE/.test(trimmed)) {
    const plusM = trimmed.match(/HIGHEST_PRECEDENCE\s*\+\s*(\d+)/);
    return {
      order: -2147483648 + (plusM ? Number(plusM[1]) : 0),
      expr: trimmed,
    };
  }
  if (/LOWEST_PRECEDENCE/.test(trimmed)) {
    const minusM = trimmed.match(/LOWEST_PRECEDENCE\s*-\s*(\d+)/);
    return {
      order: 2147483647 - (minusM ? Number(minusM[1]) : 0),
      expr: trimmed,
    };
  }
  const numM = trimmed.match(/-?\d+/);
  if (numM) {
    return { order: Number(numM[0]), expr: numM[0] };
  }
  return { expr: trimmed || undefined };
}

export function parseWebPipelineFacts(uri: vscode.Uri, content: string): FileWebPipelineFacts {
  const exceptionHandlers: ExceptionHandlerDef[] = [];
  const middlewares: WebMiddlewareDef[] = [];
  const webSockets: WebSocketEndpointDef[] = [];
  const reactiveBlockingCalls: ReactiveBlockingCallDef[] = [];

  // O(1) fast-path exit: skip scanning files that have no WebFlux, middleware, advice, or WebSocket constructs
  if (
    !/(?:Mono\s*<|Flux\s*<|Flow\s*<|\bsuspend\s+fun\b|RouterFunction|HandlerFunction|ServerWebExchange|SecurityWebFilterChain|ServerHttpSecurity|R2dbcRepository|ReactiveMongoRepository|ReactiveCrudRepository|RestControllerAdvice|ControllerAdvice|ExceptionHandler|OncePerRequestFilter|HandlerInterceptor|WebFilter|MessageMapping|SubscribeMapping|WebSocketHandler|addEndpoint|\bimplements\b[^{]*\bFilter\b)/.test(
      content
    )
  ) {
    return {
      isReactiveFile: false,
      exceptionHandlers,
      middlewares,
      webSockets,
      reactiveBlockingCalls,
    };
  }

  const isReactiveFile =
    /\b(?:Mono|Flux)\s*</.test(content) ||
    /\b(?:RouterFunction|HandlerFunction|ServerRequest|ServerResponse|WebFilter|ServerWebExchange|SecurityWebFilterChain|ServerHttpSecurity|R2dbcRepository|ReactiveMongoRepository|ReactiveCrudRepository)\b/.test(
      content
    ) ||
    /\bsuspend\s+fun\b/.test(content) ||
    /\bFlow\s*</.test(content);

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let currentClassIsAdvice = false;
  let currentClassIsRestAdvice = false;
  let currentMethod = '';
  let currentMethodReactive = false;
  let currentMethodHasBoundedElastic = false;
  let braceDepth = 0;
  let inBlockComment = false;

  let pendingOrder: { order?: number; expr?: string } | undefined;
  let pendingWebFilterPatterns: string[] = [];
  let pendingAdvice: { isRest: boolean } | undefined;
  let pendingExceptionHandler: { exceptions: string[]; line: number } | undefined;
  let pendingResponseStatus: string | undefined;
  let pendingMessageMapping: { kind: 'MessageMapping' | 'SubscribeMapping'; dest: string; line: number } | undefined;
  let pendingSendTo: string | undefined;
  let methodBraceDepth = -1;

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

    // Track annotations
    const orderM = trimmed.match(/@Order\s*\(([^)]+)\)/);
    if (orderM) {
      pendingOrder = parseOrderValue(orderM[1]);
    }

    if (/@RestControllerAdvice\b/.test(trimmed)) {
      pendingAdvice = { isRest: true };
    } else if (/@ControllerAdvice\b/.test(trimmed)) {
      pendingAdvice = { isRest: false };
    }

    const wfAnnM = trimmed.match(/@WebFilter\s*\(([^)]*)\)/);
    if (wfAnnM) {
      pendingWebFilterPatterns = extractStrings(wfAnnM[1]);
    }

    const exHandlerM = trimmed.match(/@ExceptionHandler(?:\s*\(([^)]*)\))?/);
    if (exHandlerM) {
      const rawArgs = exHandlerM[1] ?? '';
      const exClasses = [...rawArgs.matchAll(/\b([A-Za-z0-9_]+)\s*(?:\.class|::class)\b/g)].map((m) => m[1]);
      pendingExceptionHandler = { exceptions: exClasses, line: i };
    }

    const respStatusM = trimmed.match(/@ResponseStatus\s*\(([^)]*)\)/);
    if (respStatusM) {
      const statusToken =
        respStatusM[1].match(/HttpStatus\.([A-Z0-9_]+)/)?.[1] ??
        respStatusM[1].match(/\b(\d{3})\b/)?.[1] ??
        respStatusM[1].trim();
      pendingResponseStatus = statusToken;
    }

    const msgMapM = trimmed.match(/@(MessageMapping|SubscribeMapping)\s*\(([^)]*)\)/);
    if (msgMapM) {
      const dests = extractStrings(msgMapM[2]);
      pendingMessageMapping = {
        kind: msgMapM[1] as 'MessageMapping' | 'SubscribeMapping',
        dest: dests[0] || msgMapM[2].trim(),
        line: i,
      };
    }

    const sendToM = trimmed.match(/@(SendTo|SendToUser)\s*\(([^)]*)\)/);
    if (sendToM) {
      const dests = extractStrings(sendToM[2]);
      pendingSendTo = `${sendToM[1] === 'SendToUser' ? 'user:' : ''}${dests.join(', ') || sendToM[2].trim()}`;
    }

    // Class declaration
    if (braceDepth === 0) {
      const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
      if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
        currentClass = clsM[1];
        currentClassIsAdvice = Boolean(pendingAdvice);
        currentClassIsRestAdvice = Boolean(pendingAdvice?.isRest);

        const headerSlice = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
        if (/\bOncePerRequestFilter\b/.test(headerSlice)) {
          middlewares.push({
            kind: 'OncePerRequestFilter',
            className: currentClass,
            order: pendingOrder?.order,
            orderExpr: pendingOrder?.expr,
            urlPatterns: pendingWebFilterPatterns,
            uri,
            line: i,
          });
        } else if (/\bWebFilter\b/.test(headerSlice) && /\b(?:implements|:)\b/.test(headerSlice)) {
          middlewares.push({
            kind: 'WebFilter',
            className: currentClass,
            order: pendingOrder?.order,
            orderExpr: pendingOrder?.expr,
            urlPatterns: pendingWebFilterPatterns,
            uri,
            line: i,
          });
        } else if (/\bHandlerInterceptor\b/.test(headerSlice)) {
          middlewares.push({
            kind: 'HandlerInterceptor',
            className: currentClass,
            order: pendingOrder?.order,
            orderExpr: pendingOrder?.expr,
            urlPatterns: [],
            uri,
            line: i,
          });
        } else if (/\b(?:implements|:)[^{]*\bFilter\b/.test(headerSlice) || pendingWebFilterPatterns.length > 0) {
          middlewares.push({
            kind: 'ServletFilter',
            className: currentClass,
            order: pendingOrder?.order,
            orderExpr: pendingOrder?.expr,
            urlPatterns: pendingWebFilterPatterns,
            uri,
            line: i,
          });
        }

        if (/\b(?:WebSocketHandler|TextWebSocketHandler|BinaryWebSocketHandler)\b/.test(headerSlice)) {
          webSockets.push({
            kind: 'WebSocketHandler',
            destination: currentClass,
            enclosingClass: currentClass,
            methodName: 'handleMessage',
            uri,
            line: i,
          });
        }

        pendingOrder = undefined;
        pendingWebFilterPatterns = [];
        pendingAdvice = undefined;
      }
    }

    // Method declarations (Java or Kotlin)
    if (braceDepth === 1 && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const javaMeth = trimmed.match(
        /^(?:public|protected|private)?\s*(?:static\s+|final\s+|synchronized\s+|default\s+)*(?:<[^>]+>\s+)?([\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(([^)]*)/
      );
      const ktMeth = trimmed.match(/^(?:(?:public|internal|private|protected|override|open)\s+)*(suspend\s+)?fun\s+(\w+)\s*\(([^)]*)/);

      const methodName = ktMeth ? ktMeth[2] : javaMeth && !['if', 'for', 'while', 'switch', 'catch'].includes(javaMeth[2]) ? javaMeth[2] : undefined;
      if (methodName && methodName !== currentClass) {
        currentMethod = methodName;
        methodBraceDepth = braceDepth;
        const sigLookahead = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
        const returnText = ktMeth ? sigLookahead : (javaMeth?.[1] ?? '');
        currentMethodReactive =
          Boolean(ktMeth?.[1]) ||
          /\b(?:Mono|Flux|Publisher|Flow|ServerResponse)\s*(?:<|\b)/.test(returnText);

        // Peek ahead in method body for Schedulers.boundedElastic / Dispatchers.IO
        const bodyPreview = lines.slice(i, Math.min(lines.length, i + 40)).join('\n');
        currentMethodHasBoundedElastic =
          /Schedulers\s*\.\s*boundedElastic|Dispatchers\s*\.\s*IO|publishOn\s*\(\s*Schedulers/.test(bodyPreview);

        // Finalize @ExceptionHandler
        if (pendingExceptionHandler) {
          let exList = pendingExceptionHandler.exceptions;
          if (exList.length === 0) {
            const paramText = ktMeth ? ktMeth[3] : javaMeth?.[3] ?? '';
            const exParamM = paramText.match(/\b([A-Z]\w*(?:Exception|Error|Throwable))\b/);
            if (exParamM) exList = [exParamM[1]];
          }
          const returnsProblemDetail = /\bProblemDetail\b/.test(sigLookahead);
          let httpStatus = pendingResponseStatus;
          if (!httpStatus) {
            const statusInBody = lines.slice(i, Math.min(lines.length, i + 12)).join(' ');
            httpStatus =
              statusInBody.match(/HttpStatus\.([A-Z0-9_]+)/)?.[1] ??
              statusInBody.match(/ResponseEntity\.status\s*\(\s*(\d{3})\s*\)/)?.[1] ??
              statusInBody.match(/ProblemDetail\.forStatus\w*\s*\(\s*(?:HttpStatus\.([A-Z0-9_]+)|(\d{3}))/)?.[1];
          }
          exceptionHandlers.push({
            adviceClass: currentClass,
            isRestAdvice: currentClassIsRestAdvice || currentClassIsAdvice,
            methodName,
            handledExceptions: exList.length > 0 ? exList : ['Exception'],
            httpStatus,
            returnsProblemDetail,
            uri,
            line: pendingExceptionHandler.line,
          });
          pendingExceptionHandler = undefined;
          pendingResponseStatus = undefined;
        }

        // Finalize @MessageMapping / @SubscribeMapping
        if (pendingMessageMapping) {
          webSockets.push({
            kind: pendingMessageMapping.kind,
            destination: pendingMessageMapping.dest,
            sendTo: pendingSendTo,
            enclosingClass: currentClass,
            methodName,
            uri,
            line: pendingMessageMapping.line,
          });
          pendingMessageMapping = undefined;
          pendingSendTo = undefined;
        }
      }
    }

    // StompEndpointRegistry.addEndpoint("/ws")
    const stompM = trimmed.match(/\.addEndpoint\s*\(([^)]+)\)/);
    if (stompM) {
      for (const ep of extractStrings(stompM[1])) {
        webSockets.push({
          kind: 'StompEndpoint',
          destination: ep,
          enclosingClass: currentClass,
          methodName: currentMethod || 'registerStompEndpoints',
          uri,
          line: i,
        });
      }
    }

    // Reactive blocking call detection inside reactive methods or reactive pipelines
    if (isReactiveFile && currentMethodReactive && !currentMethodHasBoundedElastic && braceDepth >= 2) {
      const blockM = trimmed.match(/\.(block|blockFirst|blockLast|blockOptional)\s*\(/);
      if (blockM) {
        reactiveBlockingCalls.push({
          callKind: 'block',
          expression: `.${blockM[1]}()`,
          enclosingClass: currentClass,
          enclosingMethod: currentMethod,
          uri,
          line: i,
        });
      } else if (/\bThread\s*\.\s*sleep\s*\(/.test(trimmed)) {
        reactiveBlockingCalls.push({
          callKind: 'sleep',
          expression: 'Thread.sleep(...)',
          enclosingClass: currentClass,
          enclosingMethod: currentMethod,
          uri,
          line: i,
        });
      } else if (/\b(?:jdbcTemplate|namedParameterJdbcTemplate|entityManager)\s*\.\s*\w+\s*\(/.test(trimmed)) {
        const jM = trimmed.match(/\b((?:jdbcTemplate|namedParameterJdbcTemplate|entityManager)\s*\.\s*\w+)/);
        reactiveBlockingCalls.push({
          callKind: 'jdbcOrJpa',
          expression: `${jM?.[1] ?? 'JDBC/JPA call'}()`,
          enclosingClass: currentClass,
          enclosingMethod: currentMethod,
          uri,
          line: i,
        });
      }
    }

    for (const ch of trimmed) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (braceDepth <= methodBraceDepth) {
          currentMethod = '';
          currentMethodReactive = false;
          currentMethodHasBoundedElastic = false;
          methodBraceDepth = -1;
        }
      }
    }
  }

  return {
    isReactiveFile,
    exceptionHandlers,
    middlewares,
    webSockets,
    reactiveBlockingCalls,
  };
}
