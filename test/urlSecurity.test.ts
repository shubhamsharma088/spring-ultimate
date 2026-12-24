import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { resolvePathWithinWorkspace, validateHttpUrl } from '../src/utils/urlSecurity';

describe('urlSecurity', () => {
  it('validates HTTP(S) URLs and distinguishes loopback vs remote hosts', () => {
    expect(validateHttpUrl('http://localhost:8080/actuator')).toMatchObject({
      valid: true,
      isLoopback: true,
    });
    expect(validateHttpUrl('http://127.0.0.1:9090/health')).toMatchObject({
      valid: true,
      isLoopback: true,
    });
    expect(validateHttpUrl('https://prod.internal.example.com/actuator')).toMatchObject({
      valid: true,
      isLoopback: false,
    });
    expect(validateHttpUrl('file:///etc/passwd')).toMatchObject({ valid: false });
    expect(validateHttpUrl('javascript:alert(1)')).toMatchObject({ valid: false });
    expect(validateHttpUrl('')).toMatchObject({ valid: false });
  });

  it('enforces workspace path containment against traversal', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'su-sec-'));
    try {
      const okRes = resolvePathWithinWorkspace(tmpRoot, 'logs/app.log');
      expect(okRes.ok).toBe(true);

      const traversal = resolvePathWithinWorkspace(tmpRoot, '../../etc/passwd');
      expect(traversal.ok).toBe(false);

      const absOutside = resolvePathWithinWorkspace(tmpRoot, '/etc/hosts');
      expect(absOutside.ok).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
