import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';

export class SpringDefinitionProvider implements vscode.DefinitionProvider, vscode.ReferenceProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.LocationLink[] | vscode.Location[] | undefined {
    if (document.languageId === 'java' || document.languageId === 'kotlin') {
      return this.provideJavaDefinition(document, position);
    }
    if (this.index.isSpringConfigFile(document.uri)) {
      return this.provideConfigDefinition(document, position);
    }
    return undefined;
  }

  private provideJavaDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.LocationLink[] | undefined {
    // 1. Property usage (@Value, @ConfigurationProperties, env.getProperty)
    const propUsages = this.index.getPropertyUsagesForFile(document.uri);
    const matchingProp = propUsages.find(
      (u) => u.line === position.line && position.character >= u.startCol && position.character <= u.endCol
    );
    if (matchingProp) {
      const defs =
        matchingProp.kind === 'configProperties'
          ? this.index.getPropertiesByPrefix(matchingProp.key)
          : this.index.getPropertyDefinitions(matchingProp.key);
      if (defs.length > 0) {
        const originRange = new vscode.Range(
          matchingProp.line,
          matchingProp.startCol,
          matchingProp.line,
          matchingProp.endCol
        );
        return defs.map((d) => ({
          originSelectionRange: originRange,
          targetUri: d.uri,
          targetRange: new vscode.Range(d.line, d.startCol, d.line, d.endCol),
          targetSelectionRange: new vscode.Range(d.line, d.startCol, d.line, d.endCol),
        }));
      }
    }

    // 2. Injected Spring bean (field, constructor param, or @Bean param) -> jump to Bean definition
    const injections = this.index.getInjectionsForFile(document.uri);
    const sameLineInjs = injections.filter((inj) => inj.line === position.line);
    const matchingInj =
      sameLineInjs.find(
        (inj) => position.character >= inj.startCol && position.character <= inj.endCol
      ) ?? (sameLineInjs.length === 1 ? sameLineInjs[0] : undefined);
    if (matchingInj) {
      const targets = this.index.getBeanByTypeOrName(matchingInj.targetType, matchingInj.qualifier);
      if (targets.length > 0) {
        const originRange = new vscode.Range(
          matchingInj.line,
          matchingInj.startCol,
          matchingInj.line,
          matchingInj.endCol
        );
        return targets.map((b) => ({
          originSelectionRange: originRange,
          targetUri: b.uri,
          targetRange: new vscode.Range(b.line, b.col, b.line, b.col + b.typeName.length),
          targetSelectionRange: new vscode.Range(b.line, b.col, b.line, b.col + b.typeName.length),
        }));
      }
    }

    // 3. Cmd+Click on a Bean declaration itself -> jump to its consumers (injection sites)
    const beanDef = this.index
      .getBeansForFile(document.uri)
      .find((b) => b.line === position.line && position.character >= b.col && position.character <= b.col + b.typeName.length);
    if (beanDef) {
      const consumers = this.index.getInjectionsOfBean(beanDef);
      if (consumers.length > 0) {
        const originRange = new vscode.Range(beanDef.line, beanDef.col, beanDef.line, beanDef.col + beanDef.typeName.length);
        return consumers.map((c) => ({
          originSelectionRange: originRange,
          targetUri: c.uri,
          targetRange: new vscode.Range(c.line, c.startCol, c.line, c.endCol),
          targetSelectionRange: new vscode.Range(c.line, c.startCol, c.line, c.endCol),
        }));
      }
    }

    return undefined;
  }

  private provideConfigDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.LocationLink[] | undefined {
    // 1. ${placeholder} inside YAML/properties -> jump to referenced property definition
    const placeholders = this.index.getPlaceholdersForFile(document.uri);
    const ph = placeholders.find(
      (p) => p.line === position.line && position.character >= p.startCol && position.character <= p.endCol
    );
    if (ph) {
      const defs = this.index.getPropertyDefinitions(ph.key);
      if (defs.length > 0) {
        const originRange = new vscode.Range(ph.line, ph.startCol, ph.line, ph.endCol);
        return defs.map((d) => ({
          originSelectionRange: originRange,
          targetUri: d.uri,
          targetRange: new vscode.Range(d.line, d.startCol, d.line, d.endCol),
          targetSelectionRange: new vscode.Range(d.line, d.startCol, d.line, d.endCol),
        }));
      }
    }

    // 2. Clicking a YAML/properties key -> jump to Java usages (@Value / @ConfigurationProperties)
    const props = this.index.getPropertiesForFile(document.uri);
    const prop = props.find(
      (p) => p.line === position.line && position.character >= p.startCol && position.character <= p.endCol
    );
    if (prop) {
      const usages = this.index.getPropertyUsages(prop.key);
      if (usages.length > 0) {
        const originRange = new vscode.Range(prop.line, prop.startCol, prop.line, prop.endCol);
        return usages.map((u) => ({
          originSelectionRange: originRange,
          targetUri: u.uri,
          targetRange: new vscode.Range(u.line, u.startCol, u.line, u.endCol),
          targetSelectionRange: new vscode.Range(u.line, u.startCol, u.line, u.endCol),
        }));
      }
    }

    return undefined;
  }

  public provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Location[] | undefined {
    if (this.index.isSpringConfigFile(document.uri)) {
      const prop = this.index
        .getPropertiesForFile(document.uri)
        .find((p) => p.line === position.line);
      if (!prop) return undefined;
      const usages = this.index.getPropertyUsages(prop.key);
      return usages.map(
        (u) => new vscode.Location(u.uri, new vscode.Range(u.line, u.startCol, u.line, u.endCol))
      );
    }

    if (document.languageId === 'java' || document.languageId === 'kotlin') {
      const bean = this.index.getBeansForFile(document.uri).find((b) => b.line === position.line);
      if (bean) {
        const injections = this.index.getInjectionsOfBean(bean);
        return injections.map(
          (inj) =>
            new vscode.Location(inj.uri, new vscode.Range(inj.line, inj.startCol, inj.line, inj.endCol))
        );
      }
    }

    return undefined;
  }
}
