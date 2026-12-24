import * as vscode from 'vscode';
import * as path from 'path';

export interface ParsedDependency {
  groupId: string;
  artifactId: string;
  version?: string;
  scope: string;
  uri: vscode.Uri;
  line: number;
  buildTool: 'maven' | 'gradle';
  moduleName: string;
  comment?: string;
}

export interface ParsedBuildFile {
  uri: vscode.Uri;
  buildTool: 'maven' | 'gradle';
  moduleName: string;
  springBootVersion?: string;
  javaVersion?: string;
  dependencies: ParsedDependency[];
}

function lineNumberAt(text: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function extractXmlTag(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`));
  return m ? m[1].trim() : undefined;
}

export function parseMavenPom(uri: vscode.Uri, content: string): ParsedBuildFile {
  const moduleName = path.basename(path.dirname(uri.fsPath));
  const props = new Map<string, string>();

  // Parse <properties> for ${...} version resolution
  const propsBlock = content.match(/<properties>([\s\S]*?)<\/properties>/);
  if (propsBlock) {
    const tagRegex = /<([A-Za-z0-9_.-]+)>\s*([^<]+?)\s*<\/\1>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tagRegex.exec(propsBlock[1])) !== null) {
      props.set(tm[1], tm[2].trim());
    }
  }

  let springBootVersion: string | undefined;
  const parentBlock = content.match(/<parent>([\s\S]*?)<\/parent>/);
  if (parentBlock && /spring-boot-starter-parent/.test(parentBlock[1])) {
    springBootVersion = extractXmlTag(parentBlock[1], 'version');
  }
  const javaVersion =
    props.get('java.version') ||
    props.get('maven.compiler.release') ||
    props.get('maven.compiler.source') ||
    content.match(/<release>\s*(\d+)\s*<\/release>/)?.[1];

  const resolveVer = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    return raw.replace(/\$\{([^}]+)\}/g, (_m, k: string) => props.get(k) ?? raw);
  };

  // Strip <dependencyManagement> blocks so we only list actual declared <dependencies>
  const withoutMgmt = content.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, (m) =>
    m.replace(/[^\n]/g, ' ')
  );

  const dependencies: ParsedDependency[] = [];
  const depRegex = /(?:<!--\s*([\s\S]*?)\s*-->\s*)?<dependency>([\s\S]*?)<\/dependency>/g;
  let dm: RegExpExecArray | null;
  while ((dm = depRegex.exec(withoutMgmt)) !== null) {
    const comment = dm[1]?.replace(/\s+/g, ' ').trim();
    const body = dm[2];
    const groupId = extractXmlTag(body, 'groupId');
    const artifactId = extractXmlTag(body, 'artifactId');
    if (!groupId || !artifactId) continue;

    const rawVersion = extractXmlTag(body, 'version');
    const scope = extractXmlTag(body, 'scope') || 'compile';
    const depTagOffset = dm.index + dm[0].indexOf('<dependency>');
    dependencies.push({
      groupId,
      artifactId,
      version: resolveVer(rawVersion) ?? (groupId.startsWith('org.springframework.boot') && springBootVersion ? `BOM ${springBootVersion}` : undefined),
      scope,
      uri,
      line: lineNumberAt(content, depTagOffset),
      buildTool: 'maven',
      moduleName,
      comment: comment && comment.length <= 180 ? comment : undefined,
    });
  }

  return {
    uri,
    buildTool: 'maven',
    moduleName,
    springBootVersion,
    javaVersion,
    dependencies,
  };
}

export function parseGradleBuild(uri: vscode.Uri, content: string): ParsedBuildFile {
  const moduleName = path.basename(path.dirname(uri.fsPath));
  const springBootVersion = content.match(
    /id\s*\(?\s*['"]org\.springframework\.boot['"]\s*\)?\s+version\s+['"]([^'"]+)['"]/
  )?.[1];
  const javaVersion =
    content.match(/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/)?.[1] ||
    content.match(/sourceCompatibility\s*=\s*['"]?(?:JavaVersion\.VERSION_)?(\d+)/)?.[1];

  const dependencies: ParsedDependency[] = [];
  const lines = content.split(/\r?\n/);
  const coordRegex =
    /^\s*(implementation|api|runtimeOnly|compileOnly|testImplementation|testRuntimeOnly|annotationProcessor|kapt|developmentOnly)\s*\(?\s*['"]([^:'"]+):([^:'"]+)(?::([^'"]+))?['"]\s*\)?/;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(coordRegex);
    if (!m) continue;
    const configName = m[1];
    const scope = configName.toLowerCase().includes('test')
      ? 'test'
      : configName === 'runtimeOnly'
        ? 'runtime'
        : configName === 'compileOnly' || configName === 'annotationProcessor' || configName === 'kapt'
          ? 'provided'
          : 'compile';
    dependencies.push({
      groupId: m[2].trim(),
      artifactId: m[3].trim(),
      version: m[4]?.trim() || (m[2].startsWith('org.springframework.boot') && springBootVersion ? `BOM ${springBootVersion}` : undefined),
      scope,
      uri,
      line: i,
      buildTool: 'gradle',
      moduleName,
    });
  }

  return {
    uri,
    buildTool: 'gradle',
    moduleName,
    springBootVersion,
    javaVersion,
    dependencies,
  };
}
