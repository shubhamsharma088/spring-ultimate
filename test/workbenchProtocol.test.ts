import { describe, expect, it } from 'vitest';
import { parseWebviewMessage } from '../src/workbench/workbenchProtocol';

describe('workbenchProtocol', () => {
  it('accepts valid webview messages', () => {
    expect(parseWebviewMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'java', sub: 'hotspots' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'jump', uri: 'file:///ws/App.java', line: 10 })).toBeDefined();
    expect(parseWebviewMessage({ type: 'setLoggerLevel', logger: 'ROOT', level: 'DEBUG' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'refreshJvm' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'triggerJvmGc' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'runJvmCommand', commandId: 'GC.heap_info' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'dismissTooltip', topicId: 'jvmFlag:Xmx' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'manageTooltips' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'diffThreadSnapshots', delayMs: 5000 })).toBeDefined();
    expect(parseWebviewMessage({ type: 'refreshStartup' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'exportOpenApi' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'exportHttpCollection' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'selectJvmPid', pid: '4242' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', enabled: true, intervalMs: 2000 })).toBeDefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', enabled: false })).toBeDefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', intervalMs: 5000 })).toBeDefined();
  });

  it('rejects malformed, unknown, or invalid payloads', () => {
    expect(parseWebviewMessage(null)).toBeUndefined();
    expect(parseWebviewMessage('ready')).toBeUndefined();
    expect(parseWebviewMessage([])).toBeUndefined();
    expect(parseWebviewMessage({ type: 'execArbitraryShell' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setActiveModule', moduleDir: '/ws/order-service' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'invalid' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'jump', uri: '' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLoggerLevel', logger: 'ROOT' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'runJvmCommand', commandId: '' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'dismissTooltip', topicId: '' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', enabled: 'yes' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', intervalMs: 200 })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLiveWatch', intervalMs: 999999 })).toBeUndefined();
  });
});
