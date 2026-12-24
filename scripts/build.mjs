import * as esbuild from 'esbuild';

const args = new Set(process.argv.slice(2));
const isDev = args.has('--dev');
const isWatch = args.has('--watch');
const minify = !isDev && !isWatch;
const sourcemap = isDev || isWatch;

/** @type {import('esbuild').BuildOptions[]} */
const targets = [
  {
    entryPoints: ['src/extension.ts'],
    bundle: true,
    minify,
    sourcemap,
    outfile: 'dist/extension.js',
    external: ['vscode'],
    format: 'cjs',
    platform: 'node',
  },
  {
    entryPoints: ['src/mcp/springMcpServer.ts'],
    bundle: true,
    minify,
    sourcemap,
    outfile: 'dist/mcp-server.js',
    format: 'cjs',
    platform: 'node',
  },
  {
    entryPoints: ['src/webview/workbenchClient.ts'],
    bundle: true,
    minify,
    sourcemap,
    outfile: 'dist/webview.js',
    format: 'iife',
    platform: 'browser',
  },
  {
    entryPoints: ['src/webview/workbench.css'],
    bundle: true,
    minify,
    sourcemap,
    outfile: 'dist/webview.css',
  },
];

async function run() {
  if (isWatch) {
    const contexts = await Promise.all(targets.map((opts) => esbuild.context(opts)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[spring-ultimate] Watching extension, MCP server, and webview bundles...');
    return;
  }

  await Promise.all(targets.map((opts) => esbuild.build(opts)));
  console.log(
    `[spring-ultimate] Built 4 bundles (${minify ? 'production/minified' : 'dev/sourcemap'}).`
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
