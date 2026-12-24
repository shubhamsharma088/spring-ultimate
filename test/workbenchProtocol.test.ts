import { describe, expect, it } from 'vitest';
import { parseWebviewMessage } from '../src/workbench/workbenchProtocol';

describe('workbenchProtocol', () => {
  it('accepts valid webview messages', () => {
    expect(parseWebviewMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'java', sub: 'hotspots' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'jump', uri: 'file:///ws/App.java', line: 10 })).toBeDefined();
    expect(parseWebviewMessage({ type: 'setLoggerLevel', logger: 'ROOT', level: 'DEBUG' })).toBeDefined();
  });

  it('rejects malformed, unknown, or invalid payloads', () => {
    expect(parseWebviewMessage(null)).toBeUndefined();
    expect(parseWebviewMessage('ready')).toBeUndefined();
    expect(parseWebviewMessage([])).toBeUndefined();
    expect(parseWebviewMessage({ type: 'execArbitraryShell' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'invalid' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'jump', uri: '' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'setLoggerLevel', logger: 'ROOT' })).toBeUndefined();
  });
});
