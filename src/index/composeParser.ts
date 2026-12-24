import type * as vscode from 'vscode';

export interface ComposeServiceDef {
  name: string;
  image?: string;
  containerName?: string;
  hostPorts: number[];
  line: number;
}

export interface ComposeFileDef {
  uri: vscode.Uri;
  services: ComposeServiceDef[];
}

export function parseDockerCompose(uri: vscode.Uri, content: string): ComposeFileDef {
  const lines = content.split(/\r?\n/);
  const services: ComposeServiceDef[] = [];

  let inServices = false;
  let servicesIndent = -1;
  let serviceIndent = -1;
  let current: ComposeServiceDef | undefined;
  let inPorts = false;
  let portsIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = raw.search(/\S/);

    if (/^services\s*:\s*$/.test(trimmed)) {
      inServices = true;
      servicesIndent = indent;
      serviceIndent = -1;
      current = undefined;
      inPorts = false;
      continue;
    }

    if (inServices && indent <= servicesIndent) {
      inServices = false;
      current = undefined;
      inPorts = false;
      continue;
    }

    if (!inServices) continue;

    if (serviceIndent === -1 || indent === serviceIndent) {
      const svcMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*$/);
      if (svcMatch) {
        serviceIndent = indent;
        current = { name: svcMatch[1], hostPorts: [], line: i };
        services.push(current);
        inPorts = false;
        continue;
      }
    }

    if (!current || indent <= serviceIndent) continue;

    if (inPorts && indent > portsIndent && trimmed.startsWith('-')) {
      const portSpec = trimmed.replace(/^-\s*/, '').replace(/^["']|["']$/g, '').trim();
      // Matches "9090:9090", "127.0.0.1:9090:9090", "8080:80/tcp"
      const parts = portSpec.replace(/\/.*$/, '').split(':');
      const hostPortStr = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
      const hostPort = Number(hostPortStr);
      if (Number.isInteger(hostPort) && hostPort > 0 && hostPort < 65536) {
        current.hostPorts.push(hostPort);
      }
      continue;
    } else if (inPorts && indent <= portsIndent) {
      inPorts = false;
    }

    const imgMatch = trimmed.match(/^image\s*:\s*(.+)$/);
    if (imgMatch) {
      current.image = imgMatch[1].replace(/^["']|["']$/g, '').trim();
      continue;
    }

    const cnMatch = trimmed.match(/^container_name\s*:\s*(.+)$/);
    if (cnMatch) {
      current.containerName = cnMatch[1].replace(/^["']|["']$/g, '').trim();
      continue;
    }

    if (/^ports\s*:\s*$/.test(trimmed)) {
      inPorts = true;
      portsIndent = indent;
    }
  }

  return { uri, services };
}
