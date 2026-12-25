import { HttpMethod, SpringEndpoint } from '../index/javaParser';

export type WorkbenchSection = 'arch' | 'java' | 'magic' | 'concurrency' | 'interview' | 'http' | 'logs';
export type RunnerMode = 'single' | 'burst' | 'sse' | 'history';
export type VisualizerTab =
  | 'architecture'
  | 'java'
  | 'request'
  | 'ioc'
  | 'live'
  | 'concurrency'
  | 'magic'
  | 'memory'
  | 'dependencies'
  | 'stack'
  | 'interview';

export interface RequestHeader {
  key: string;
  value: string;
}

export interface HistoryEntry {
  id: string;
  pinned?: boolean;
  label: string;
  method: string;
  url: string;
  headers: RequestHeader[];
  body: string;
  status: number;
  durationMs: number;
  timestamp: string;
}

export interface EnvStore {
  active: string;
  envs: Record<string, Record<string, string>>;
}

export interface HttpPayload {
  mode: RunnerMode;
  method: HttpMethod;
  url: string;
  headers: RequestHeader[];
  body: string;
  endpointLabel: string;
  history: HistoryEntry[];
  envStore: EnvStore;
}

export interface WorkbenchRoute {
  section: WorkbenchSection;
  sub?: string;
  focusBean?: string;
  focusLibId?: string;
  rawStackTrace?: string;
  endpoint?: SpringEndpoint;
  httpMode?: RunnerMode;
  graphqlQuery?: string;
  openDrawer?: 'http' | 'logs';
}

export const HISTORY_KEY = 'springUltimate.httpHistory';
export const ENV_KEY = 'springUltimate.httpEnvs';
export const INTERVIEW_MASTERED_KEY = 'springUltimate.interviewMasteredIds';
