# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.x     | Yes       |

## Security Design Principles

- **Local-first & telemetry-free**: Spring Ultimate runs entirely locally and does not send analytics or source code to third-party servers.
- **Loopback-by-default HTTP & Actuator requests**: Requests to non-loopback hosts require explicit user confirmation unless `springUltimate.security.allowRemoteHosts` is enabled.
- **Confirmation on mutating Actuator actions**: Destructive/mutating operations such as cache eviction require explicit confirmation.
- **Strict workspace containment**: The bundled MCP server (`dist/mcp-server.js`) restricts file reads (such as `spring_query_logs`) strictly to paths inside the active workspace root, and rejects non-loopback burst targets unless `SPRING_ULTIMATE_ALLOW_REMOTE_HOSTS=1` is set.
- **Secret storage**: Actuator Authorization headers are stored in the IDE's `SecretStorage` rather than plaintext workspace settings.
- **Strict Webview CSP**: The Workbench webview uses a strict nonce-based Content Security Policy (`default-src 'none'`) and validates all incoming `postMessage` payloads against an explicit allowlist.
- **Non-shell process execution**: Local JDK/Docker CLI helpers (`jcmd`, `lsof`, `docker compose`) always use `execFile`/`spawn` with explicit argument arrays and timeouts.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories on the repository rather than opening a public issue. Include reproduction steps and affected versions; we will acknowledge receipt within 72 hours.
