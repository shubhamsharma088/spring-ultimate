/**
 * Ambient declarations for optional local-only modules resolved by esbuild
 * (`scripts/build.mjs`). When gitignored local modules are absent, esbuild
 * supplies no-op stubs so typecheck, build, and runtime succeed cleanly.
 */

declare module 'virtual:local-interview' {
  import type { SpringIndex } from '../index/springIndex';

  export const INTERVIEW_ENABLED: boolean;
  export function buildLocalInterviewPayload(
    index: SpringIndex,
    masteredIds: string[]
  ): Record<string, unknown> | undefined;
}

declare module 'virtual:local-interview-ui' {
  export const HAS_LOCAL_INTERVIEW_UI: boolean;
  export function createInterviewController(deps: {
    vscode: { postMessage(msg: unknown): void };
    subView: Record<string, string>;
    renderSubBar: (
      barId: string,
      sectionKey: string,
      tabs: Array<{ key: string; label: string }>
    ) => void;
    getActiveSection: () => string;
  }): {
    render(): void;
    onData(msg: Record<string, unknown>): void;
    onMasteredUpdate(ids: string[]): void;
    selectBean(beanTypeName: string): void;
    buildAiContext(): string | undefined;
  } | null;
}
