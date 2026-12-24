import { describe, expect, it } from 'vitest';
import {
  parsePropertiesConfig,
  parseYamlConfig,
  resolvePlaceholders,
} from '../src/index/yamlParser';
import { mockUri } from './helpers';

describe('yamlParser', () => {
  it('parses multi-document YAML with profiles and placeholders', () => {
    const yml = `
server:
  port: 8085
  servlet:
    context-path: /shop
app:
  greeting: "Hello \${app.name:World}"
  name: SpringShop
---
spring:
  config:
    activate:
      on-profile: prod
server:
  port: 9090
`;
    const parsed = parseYamlConfig(mockUri('/workspace/src/main/resources/application.yml'), yml);

    const defaultPort = parsed.properties.find((p) => p.key === 'server.port' && p.profile === 'default');
    const prodPort = parsed.properties.find((p) => p.key === 'server.port' && p.profile === 'prod');
    expect(defaultPort?.rawValue).toBe('8085');
    expect(prodPort?.rawValue).toBe('9090');

    expect(parsed.placeholders).toContainEqual(
      expect.objectContaining({
        key: 'app.name',
        defaultValue: 'World',
      })
    );

    const lookup = (k: string) =>
      parsed.properties.find((p) => p.key === k && p.profile === 'default')?.rawValue;
    expect(resolvePlaceholders('Hello ${app.name:World}', lookup)).toBe('Hello SpringShop');
    expect(resolvePlaceholders('Missing ${unknown.key:fallback}', lookup)).toBe('Missing fallback');
  });

  it('parses .properties files and detects profile from filename', () => {
    const props = `
# Database config
spring.datasource.url=jdbc:postgresql://localhost:5432/orders
management.endpoints.web.exposure.include=health,info,metrics
`;
    const parsed = parsePropertiesConfig(
      mockUri('/workspace/src/main/resources/application-staging.properties'),
      props
    );

    expect(parsed.properties).toHaveLength(2);
    expect(parsed.properties[0]).toMatchObject({
      key: 'spring.datasource.url',
      rawValue: 'jdbc:postgresql://localhost:5432/orders',
      profile: 'staging',
    });
  });
});
