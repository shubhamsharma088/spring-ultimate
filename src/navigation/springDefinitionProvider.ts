import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';
import {
  extractBeanReturnTypeBelow,
  extractPointcutMethodsFromContent,
  extractPointcutRefAtPosition,
  findNoArgMethodsInType,
  inferQualifierInjectionType,
} from './springCodeHelpers';
import { resolveQueryDefinitionTarget } from './springQueryNavigator';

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

    // 4. @Qualifier("beanName") -> jump to matching bean definition
    const lineText = document.lineAt(position.line).text;
    const qualRe = /@Qualifier\s*\(\s*(?:value\s*=\s*)?"([^"]+)"/g;
    let qm: RegExpExecArray | null;
    while ((qm = qualRe.exec(lineText)) !== null) {
      const valStart = qm.index + qm[0].lastIndexOf('"') - qm[1].length;
      const valEnd = valStart + qm[1].length;
      if (position.character >= valStart && position.character <= valEnd) {
        const qualName = qm[1];
        const lines = document.getText().split(/\r?\n/);
        const expectedType = inferQualifierInjectionType(lines, position.line, position.character);
        const allBeans = this.index.getBeans();
        const byName = allBeans.filter((b) => b.beanName === qualName);
        const typeFiltered = expectedType
          ? byName.filter((b) => b.typeName === expectedType || b.superTypes.includes(expectedType))
          : byName;
        const targets = typeFiltered.length > 0 ? typeFiltered : byName;
        if (targets.length > 0) {
          const originRange = new vscode.Range(position.line, valStart, position.line, valEnd);
          return targets.map((b) => ({
            originSelectionRange: originRange,
            targetUri: b.uri,
            targetRange: new vscode.Range(b.line, b.col, b.line, b.col + b.typeName.length),
            targetSelectionRange: new vscode.Range(b.line, b.col, b.line, b.col + b.typeName.length),
          }));
        }
      }
    }

    // 5. @Bean(initMethod = "...", destroyMethod = "...") -> jump to lifecycle method on return type
    const lifecycleRe = /\b(?:initMethod|destroyMethod)\s*=\s*"([A-Za-z0-9_]+)"/g;
    let lm: RegExpExecArray | null;
    while ((lm = lifecycleRe.exec(lineText)) !== null) {
      const valStart = lm.index + lm[0].lastIndexOf('"') - lm[1].length;
      const valEnd = valStart + lm[1].length;
      if (position.character >= valStart && position.character <= valEnd) {
        let isBeanAnn = false;
        for (let l = position.line; l >= Math.max(0, position.line - 3); l--) {
          if (/@Bean\b/.test(document.lineAt(l).text)) {
            isBeanAnn = true;
            break;
          }
        }
        if (isBeanAnn) {
          const methodName = lm[1];
          const lines = document.getText().split(/\r?\n/);
          const returnType = extractBeanReturnTypeBelow(lines, position.line);
          if (returnType) {
            const sourceEntries = this.index.getAllJavaFiles().map((f) => ({
              uri: f.uri,
              content: f.uri.toString() === document.uri.toString() ? document.getText() : undefined,
            }));
            const matched = findNoArgMethodsInType(returnType, sourceEntries).filter(
              (m) => m.methodName === methodName
            );
            if (matched.length > 0) {
              const originRange = new vscode.Range(position.line, valStart, position.line, valEnd);
              return matched.map((m) => ({
                originSelectionRange: originRange,
                targetUri: m.uri,
                targetRange: new vscode.Range(m.line, m.col, m.line, m.col + m.methodName.length),
                targetSelectionRange: new vscode.Range(m.line, m.col, m.line, m.col + m.methodName.length),
              }));
            }
          }
        }
      }
    }

    // 6. Spring AOP Advice (@Before / @Around / @After / @AfterReturning / @AfterThrowing) -> @Pointcut method
    const pcHit = extractPointcutRefAtPosition(lineText, position.character);
    if (pcHit) {
      const currentText = document.getText();
      const allPointcuts = this.index.getAllJavaFiles().flatMap((f) => {
        try {
          const content =
            f.uri.toString() === document.uri.toString()
              ? currentText
              : fs.readFileSync(f.uri.fsPath, 'utf8');
          return extractPointcutMethodsFromContent(f.uri, content);
        } catch {
          return [];
        }
      });

      const byMethod = allPointcuts.filter((pc) => pc.methodName === pcHit.methodName);
      let matched = byMethod;
      if (pcHit.qualifierClass) {
        const q = pcHit.qualifierClass;
        const qualMatched = byMethod.filter(
          (pc) => pc.fqn === q || pc.className === q || pc.fqn.endsWith(`.${q}`)
        );
        if (qualMatched.length > 0) matched = qualMatched;
      } else {
        const sameFile = byMethod.filter((pc) => pc.uri.toString() === document.uri.toString());
        if (sameFile.length > 0) matched = sameFile;
      }

      if (matched.length > 0) {
        const originRange = new vscode.Range(position.line, pcHit.startCol, position.line, pcHit.endCol);
        return matched.map((pc) => ({
          originSelectionRange: originRange,
          targetUri: pc.uri,
          targetRange: new vscode.Range(pc.line, pc.col, pc.line, pc.col + pc.methodName.length),
          targetSelectionRange: new vscode.Range(pc.line, pc.col, pc.line, pc.col + pc.methodName.length),
        }));
      }
    }

    // 7. Spring Data @Query JPQL/HQL field, entity & :param Go-to-Definition (#1334)
    const fullText = document.getText();
    if (fullText.includes('@Query')) {
      const sources = this.index.getAllJavaFiles().map((f) => ({
        uri: f.uri,
        content: f.uri.toString() === document.uri.toString() ? fullText : undefined,
      }));
      const qTarget = resolveQueryDefinitionTarget(
        fullText.split(/\r?\n/),
        position.line,
        position.character,
        document.uri,
        sources
      );
      if (qTarget) {
        return [
          {
            originSelectionRange: new vscode.Range(
              qTarget.originLine,
              qTarget.originStart,
              qTarget.originLine,
              qTarget.originEnd
            ),
            targetUri: qTarget.targetUri,
            targetRange: new vscode.Range(
              qTarget.targetLine,
              qTarget.targetStart,
              qTarget.targetLine,
              qTarget.targetEnd
            ),
            targetSelectionRange: new vscode.Range(
              qTarget.targetLine,
              qTarget.targetStart,
              qTarget.targetLine,
              qTarget.targetEnd
            ),
          },
        ];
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
