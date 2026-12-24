import type * as vscode from 'vscode';

export interface BatchStepDef {
  stepName: string;
  beanMethod: string;
  chunkSize?: string;
  reader?: string;
  processor?: string;
  writer?: string;
  tasklet?: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface BatchJobDef {
  jobName: string;
  beanMethod: string;
  steps: string[];
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileBatchFacts {
  jobs: BatchJobDef[];
  steps: BatchStepDef[];
  components: Array<{
    role: 'ItemReader' | 'ItemProcessor' | 'ItemWriter' | 'Tasklet';
    name: string;
    enclosingClass: string;
    uri: vscode.Uri;
    line: number;
  }>;
}

export function parseBatchFacts(uri: vscode.Uri, content: string): FileBatchFacts {
  const jobs: BatchJobDef[] = [];
  const steps: BatchStepDef[] = [];
  const components: FileBatchFacts['components'] = [];

  if (!/\b(?:JobBuilder|StepBuilder|ItemReader|ItemProcessor|ItemWriter|Tasklet|org\.springframework\.batch)\b/.test(content)) {
    return { jobs, steps, components };
  }

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\/\/.*$/, '');
    const trimmed = line.trim();
    if (!trimmed) continue;

    const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
      const implM = trimmed.match(/\b(ItemReader|ItemProcessor|ItemWriter|Tasklet)\b/);
      if (implM) {
        components.push({
          role: implM[1] as FileBatchFacts['components'][number]['role'],
          name: currentClass,
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    }

    // @Bean ItemReader / ItemProcessor / ItemWriter / Tasklet
    const compBeanM = trimmed.match(/\b(ItemReader|ItemProcessor|ItemWriter|Tasklet)(?:<[^>]+>)?\s+(\w+)\s*\(/);
    if (compBeanM && !trimmed.startsWith('import ')) {
      components.push({
        role: compBeanM[1] as FileBatchFacts['components'][number]['role'],
        name: compBeanM[2],
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // JobBuilder("jobName", jobRepository)
    const jobBuilderM = trimmed.match(/\bnew\s+JobBuilder\s*\(\s*"([^"]+)"/);
    if (jobBuilderM) {
      const lookBack = lines.slice(Math.max(0, i - 6), i + 1).join(' ');
      const methodM = lookBack.match(/\b(?:Job\s+|fun\s+)(\w+)\s*\(/);
      const lookAhead = lines.slice(i, Math.min(lines.length, i + 15)).join(' ');
      const stepRefs = [...lookAhead.matchAll(/\.(?:start|next|flow)\s*\(\s*(\w+)/g)].map((m) => m[1]);
      jobs.push({
        jobName: jobBuilderM[1],
        beanMethod: methodM?.[1] || jobBuilderM[1],
        steps: [...new Set(stepRefs)],
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // StepBuilder("stepName", jobRepository)
    const stepBuilderM = trimmed.match(/\bnew\s+StepBuilder\s*\(\s*"([^"]+)"/);
    if (stepBuilderM) {
      const lookBack = lines.slice(Math.max(0, i - 6), i + 1).join(' ');
      const methodM = lookBack.match(/\b(?:Step\s+|fun\s+)(\w+)\s*\(/);
      const lookAhead = lines.slice(i, Math.min(lines.length, i + 18)).join(' ');
      const chunkM = lookAhead.match(/\.<[^>]+>chunk\s*\(\s*([^,)]+)|\bchunk\s*\(\s*([^,)]+)/);
      const readerM = lookAhead.match(/\.reader\s*\(\s*([^)]+)\)/);
      const procM = lookAhead.match(/\.processor\s*\(\s*([^)]+)\)/);
      const writerM = lookAhead.match(/\.writer\s*\(\s*([^)]+)\)/);
      const taskletM = lookAhead.match(/\.tasklet\s*\(\s*([^,)]+)/);
      steps.push({
        stepName: stepBuilderM[1],
        beanMethod: methodM?.[1] || stepBuilderM[1],
        chunkSize: (chunkM?.[1] ?? chunkM?.[2])?.trim(),
        reader: readerM?.[1]?.trim(),
        processor: procM?.[1]?.trim(),
        writer: writerM?.[1]?.trim(),
        tasklet: taskletM?.[1]?.trim(),
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }
  }

  return { jobs, steps, components };
}
