import type * as vscode from 'vscode';

export type MessagingBroker = 'kafka' | 'rabbit' | 'event' | 'sqs' | 'jms' | 'stream';

export interface MessageProducerDef {
  broker: MessagingBroker;
  channel: string;
  api: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface MessageConsumerDef {
  broker: MessagingBroker;
  channel: string;
  annotation: string;
  enclosingClass: string;
  methodName: string;
  groupId?: string;
  concurrency?: string;
  txPhase?: string;
  uri: vscode.Uri;
  line: number;
}

export interface TxEventPhaseWarning {
  enclosingClass: string;
  methodName: string;
  phase: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileMessagingFacts {
  producers: MessageProducerDef[];
  consumers: MessageConsumerDef[];
  txEventPhaseWarnings: TxEventPhaseWarning[];
  hasKafkaErrorHandler: boolean;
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

function extractArg(args: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const m = args.match(new RegExp(`\\b${k}\\s*=\\s*(?:[\\{\\[]\\s*)?"([^"]*)"`));
    if (m) return m[1];
  }
  const pos = args.trim().match(/^(?:[\{\[]\s*)?"([^"]*)"/);
  return pos ? pos[1] : undefined;
}

export function parseMessagingFacts(uri: vscode.Uri, content: string): FileMessagingFacts {
  const producers: MessageProducerDef[] = [];
  const consumers: MessageConsumerDef[] = [];
  const txEventPhaseWarnings: TxEventPhaseWarning[] = [];

  // O(1) fast-path exit: skip files without Kafka, RabbitMQ, SQS, JMS, Events, or Spring Cloud Stream constructs
  if (
    !/(?:KafkaListener|RabbitListener|SqsListener|JmsListener|EventListener|TransactionalEventListener|kafkaTemplate|rabbitTemplate|sqsTemplate|jmsTemplate|publishEvent|streamBridge|DefaultErrorHandler|DeadLetterPublishingRecoverer|CommonErrorHandler|RetryableTopic|\b(?:Consumer|Function|Supplier)\s*<)/i.test(
      content
    )
  ) {
    return { producers, consumers, txEventPhaseWarnings, hasKafkaErrorHandler: false };
  }

  const hasKafkaErrorHandler =
    /\b(?:DefaultErrorHandler|DeadLetterPublishingRecoverer|CommonErrorHandler|RetryableTopic|SeekToCurrentErrorHandler)\b/.test(
      content
    );

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let inBlockComment = false;

  let pendingListener:
    | {
        broker: MessagingBroker;
        annotation: string;
        channel: string;
        groupId?: string;
        concurrency?: string;
        txPhase?: string;
        line: number;
      }
    | undefined;
  let pendingHasRequiresNew = false;
  let pendingBeanForStream = false;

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

    const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
    }

    // Track @Transactional(propagation = Propagation.REQUIRES_NEW)
    if (/@Transactional\b/.test(trimmed) && /REQUIRES_NEW/.test(trimmed)) {
      pendingHasRequiresNew = true;
    }
    if (/@Bean\b/.test(trimmed)) {
      pendingBeanForStream = true;
    }

    // ---- Consumers ----
    const listenerM = trimmed.match(
      /@(KafkaListener|RabbitListener|SqsListener|JmsListener|EventListener|TransactionalEventListener)(?:\s*\(([^)]*)\))?/
    );
    if (listenerM) {
      const ann = listenerM[1];
      const args = listenerM[2] ?? '';
      const broker: MessagingBroker =
        ann === 'KafkaListener'
          ? 'kafka'
          : ann === 'RabbitListener'
            ? 'rabbit'
            : ann === 'SqsListener'
              ? 'sqs'
              : ann === 'JmsListener'
                ? 'jms'
                : 'event';
      const channel =
        extractArg(args, ['topics', 'queues', 'destination', 'value']) || '';
      const groupId = extractArg(args, ['groupId', 'id']);
      const concurrency = extractArg(args, ['concurrency']);
      const txPhase =
        ann === 'TransactionalEventListener'
          ? args.match(/TransactionPhase\.([A-Z_]+)/)?.[1] ?? 'AFTER_COMMIT'
          : undefined;
      pendingListener = { broker, annotation: ann, channel, groupId, concurrency, txPhase, line: i };
      continue;
    }

    // Bind pending listener to method declaration
    if (pendingListener && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const methM = trimmed.match(/\b(?:fun\s+)?(\w+)\s*\(([^)]*)/);
      if (methM && !['if', 'for', 'while', 'switch'].includes(methM[1])) {
        const methodName = methM[1];
        let channel = pendingListener.channel;
        if (!channel && pendingListener.broker === 'event') {
          const paramTypeM = methM[2].match(/\b([A-Z]\w*Event|[A-Z]\w+)\b/);
          channel = paramTypeM ? paramTypeM[1] : methodName;
        }
        consumers.push({
          broker: pendingListener.broker,
          channel: channel || pendingListener.annotation,
          annotation: pendingListener.annotation,
          enclosingClass: currentClass,
          methodName,
          groupId: pendingListener.groupId,
          concurrency: pendingListener.concurrency,
          txPhase: pendingListener.txPhase,
          uri,
          line: pendingListener.line,
        });

        // Diagnostic check: @TransactionalEventListener (AFTER_COMMIT / AFTER_COMPLETION) writing to DB without REQUIRES_NEW
        if (
          pendingListener.annotation === 'TransactionalEventListener' &&
          (!pendingListener.txPhase ||
            pendingListener.txPhase === 'AFTER_COMMIT' ||
            pendingListener.txPhase === 'AFTER_COMPLETION') &&
          !pendingHasRequiresNew
        ) {
          const bodySlice = lines.slice(i, Math.min(lines.length, i + 25)).join('\n');
          const writesDb =
            /\b\w*(?:Repository|Repo|Dao|EntityManager)\s*\.\s*(?:save|saveAll|saveAndFlush|delete|deleteBy\w+|update\w*|persist|merge|flush)\s*\(/i.test(
              bodySlice
            ) || /\.(?:save|saveAll|saveAndFlush|delete|persist|merge)\s*\(/.test(bodySlice);
          if (writesDb) {
            txEventPhaseWarnings.push({
              enclosingClass: currentClass,
              methodName,
              phase: pendingListener.txPhase || 'AFTER_COMMIT',
              uri,
              line: pendingListener.line,
            });
          }
        }

        pendingListener = undefined;
        pendingHasRequiresNew = false;
      }
    }

    // Spring Cloud Stream functional beans: @Bean Consumer<T> / Function<I,O> / Supplier<T>
    if (pendingBeanForStream && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const fnM = trimmed.match(/\b(Consumer|Function|Supplier)\s*<([^>]+)>\s+(\w+)\s*\(/);
      const ktFnM = trimmed.match(/\bfun\s+(\w+)\s*\([^)]*\)\s*:\s*(Consumer|Function|Supplier)\s*<([^>]+)>/);
      if (fnM || ktFnM) {
        const fnKind = fnM ? fnM[1] : ktFnM![2];
        const fnName = fnM ? fnM[3] : ktFnM![1];
        if (fnKind === 'Consumer' || fnKind === 'Function') {
          consumers.push({
            broker: 'stream',
            channel: `${fnName}-in-0`,
            annotation: `Stream ${fnKind}`,
            enclosingClass: currentClass,
            methodName: fnName,
            uri,
            line: i,
          });
        }
        if (fnKind === 'Supplier' || fnKind === 'Function') {
          producers.push({
            broker: 'stream',
            channel: `${fnName}-out-0`,
            api: `Stream ${fnKind}`,
            enclosingClass: currentClass,
            uri,
            line: i,
          });
        }
      }
      pendingBeanForStream = false;
    }

    // ---- Producers ----
    const kafkaSendM = trimmed.match(/\b\w*kafkaTemplate\w*\s*\.\s*send\s*\(\s*"([^"]+)"/i);
    if (kafkaSendM) {
      producers.push({
        broker: 'kafka',
        channel: kafkaSendM[1],
        api: 'KafkaTemplate.send',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const rabbitSendM = trimmed.match(/\b\w*rabbitTemplate\w*\s*\.\s*convertAndSend\s*\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?/i);
    if (rabbitSendM) {
      const chan = rabbitSendM[2] ? `${rabbitSendM[1]} → ${rabbitSendM[2]}` : rabbitSendM[1];
      producers.push({
        broker: 'rabbit',
        channel: chan,
        api: 'RabbitTemplate.convertAndSend',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const eventPubM = trimmed.match(/\b\w*(?:eventPublisher|applicationEventPublisher|publisher)\w*\s*\.\s*publishEvent\s*\(\s*(?:new\s+)?([A-Za-z0-9_]+)/i);
    if (eventPubM) {
      producers.push({
        broker: 'event',
        channel: eventPubM[1],
        api: 'ApplicationEventPublisher.publishEvent',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const sqsSendM = trimmed.match(/\b\w*sqsTemplate\w*\s*\.\s*send\s*\(\s*"([^"]+)"/i);
    if (sqsSendM) {
      producers.push({
        broker: 'sqs',
        channel: sqsSendM[1],
        api: 'SqsTemplate.send',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const jmsSendM = trimmed.match(/\b\w*jmsTemplate\w*\s*\.\s*convertAndSend\s*\(\s*"([^"]+)"/i);
    if (jmsSendM) {
      producers.push({
        broker: 'jms',
        channel: jmsSendM[1],
        api: 'JmsTemplate.convertAndSend',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const streamBridgeM = trimmed.match(/\b\w*streamBridge\w*\s*\.\s*send\s*\(\s*"([^"]+)"/i);
    if (streamBridgeM) {
      producers.push({
        broker: 'stream',
        channel: streamBridgeM[1],
        api: 'StreamBridge.send',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }
  }

  return {
    producers,
    consumers,
    txEventPhaseWarnings,
    hasKafkaErrorHandler,
  };
}
