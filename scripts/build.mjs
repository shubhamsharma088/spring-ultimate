import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const args = new Set(process.argv.slice(2));
const isDev = args.has('--dev');
const isWatch = args.has('--watch');
const minify = !isDev && !isWatch;
const sourcemap = isDev || isWatch;

const NODE_TARGET = 'node18';
const BROWSER_TARGET = 'chrome114';

/**
 * Minify static HTML chunks inside a template literal while leaving every
 * `${...}` JS interpolation and `<pre>`/`<textarea>` block untouched.
 */
function minifyHtmlChunk(chunk, state) {
  let out = '';
  let i = 0;

  while (i < chunk.length) {
    if (state.inPre) {
      const closeRe = new RegExp(`</${state.inPre}\\s*>`, 'i');
      const m = closeRe.exec(chunk.slice(i));
      if (!m) {
        out += chunk.slice(i);
        return out;
      }
      const endIdx = i + m.index + m[0].length;
      out += chunk.slice(i, endIdx);
      state.inPre = null;
      i = endIdx;
      continue;
    }

    const openRe = /<(pre|textarea)\b[^>]*>/i;
    const m = openRe.exec(chunk.slice(i));
    const segmentEnd = m ? i + m.index : chunk.length;
    let seg = chunk.slice(i, segmentEnd);

    // Strip HTML comments (safe in static HTML chunks)
    seg = seg.replace(/<!--[\s\S]*?-->/g, '');
    // Collapse newline-separated indentation between tags
    seg = seg.replace(/>\s*\r?\n\s*</g, '><');
    // Trim newline indentation immediately inside opening/closing tags
    seg = seg.replace(/>\s*\r?\n\s*/g, '>');
    seg = seg.replace(/\s*\r?\n\s*</g, '<');
    // Collapse remaining newlines + indentation (e.g., multi-line attributes) to a single space
    seg = seg.replace(/[ \t]*\r?\n[ \t]*/g, ' ');
    // Collapse repeated spaces/tabs
    seg = seg.replace(/[ \t]{2,}/g, ' ');
    // Remove space right before closing '>' or '/>'
    seg = seg.replace(/ +(\/?>)/g, '$1');

    out += seg;

    if (m) {
      out += m[0];
      state.inPre = m[1].toLowerCase();
      i = segmentEnd + m[0].length;
    } else {
      i = segmentEnd;
    }
  }

  return out;
}

/**
 * Scans a TypeScript source file and minifies any template literal containing
 * an HTML document (`<!DOCTYPE html>`), preserving all `${...}` expressions.
 */
function minifyHtmlTemplatesInSource(source) {
  let result = '';
  let i = 0;

  while (i < source.length) {
    const startIdx = source.indexOf('`<!DOCTYPE html>', i);
    if (startIdx === -1) {
      result += source.slice(i);
      break;
    }

    result += source.slice(i, startIdx + 1); // include opening backtick
    let pos = startIdx + 1;
    let chunkStart = pos;
    const preState = { inPre: null };

    while (pos < source.length) {
      const ch = source[pos];
      if (ch === '\\') {
        pos += 2;
        continue;
      }
      if (ch === '`') {
        result += minifyHtmlChunk(source.slice(chunkStart, pos), preState);
        result += '`';
        pos += 1;
        break;
      }
      if (ch === '$' && source[pos + 1] === '{') {
        result += minifyHtmlChunk(source.slice(chunkStart, pos), preState);
        // Walk balanced `${ ... }` expression verbatim
        const exprStart = pos;
        pos += 2;
        let depth = 1;
        while (pos < source.length && depth > 0) {
          const c = source[pos];
          if (c === '\\') {
            pos += 2;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            const quote = c;
            pos += 1;
            while (pos < source.length) {
              if (source[pos] === '\\') {
                pos += 2;
                continue;
              }
              if (source[pos] === quote) {
                pos += 1;
                break;
              }
              pos += 1;
            }
            continue;
          }
          if (c === '{') depth += 1;
          else if (c === '}') depth -= 1;
          pos += 1;
        }
        result += source.slice(exprStart, pos);
        chunkStart = pos;
        continue;
      }
      pos += 1;
    }

    i = pos;
  }

  return result;
}

/**
 * Automatically minifies HTML document template literals in any `src/**\/*.ts`
 * file during production builds so future webview templates shrink automatically.
 */
function createHtmlTemplateMinifyPlugin() {
  return {
    name: 'minify-html-templates',
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async (args) => {
        if (!args.path.startsWith(path.join(ROOT_DIR, 'src'))) return null;
        const raw = await fs.promises.readFile(args.path, 'utf8');
        if (!raw.includes('`<!DOCTYPE html>')) return null;
        return {
          contents: minifyHtmlTemplatesInSource(raw),
          loader: 'ts',
          resolveDir: path.dirname(args.path),
        };
      });
    },
  };
}

/**
 * Resolves optional local-only (gitignored) Interview Lab modules.
 * When `src/local/interview/interviewDataBuilder.ts` or `src/webview/local/interviewWebview.ts`
 * are absent (e.g. fresh git clone / CI), falls back to zero-overhead no-op stubs so
 * compilation and extension loading always succeed cleanly.
 */
function createOptionalLocalInterviewPlugin() {
  const hostModulePath = path.join(ROOT_DIR, 'src', 'local', 'interview', 'interviewDataBuilder.ts');
  const uiModulePath = path.join(ROOT_DIR, 'src', 'webview', 'local', 'interviewWebview.ts');

  return {
    name: 'optional-local-interview',
    setup(build) {
      build.onResolve({ filter: /^virtual:local-interview(-ui)?$/ }, (resolveArgs) => {
        if (resolveArgs.path === 'virtual:local-interview') {
          if (fs.existsSync(hostModulePath)) return { path: hostModulePath };
          return { path: resolveArgs.path, namespace: 'local-interview-stub' };
        }
        if (resolveArgs.path === 'virtual:local-interview-ui') {
          if (fs.existsSync(uiModulePath)) return { path: uiModulePath };
          return { path: resolveArgs.path, namespace: 'local-interview-stub' };
        }
        return null;
      });

      build.onLoad({ filter: /.*/, namespace: 'local-interview-stub' }, (loadArgs) => {
        if (loadArgs.path === 'virtual:local-interview') {
          return {
            contents:
              'export const INTERVIEW_ENABLED = false;\nexport function buildLocalInterviewPayload() { return undefined; }\n',
            loader: 'js',
          };
        }
        return {
          contents:
            'export const HAS_LOCAL_INTERVIEW_UI = false;\nexport function createInterviewController() { return null; }\n',
          loader: 'js',
        };
      });
    },
  };
}

/**
 * Production Brotli JSON Externalizer:
 * Compresses large static JSON catalogs (`>= 2 KB`) under `src/` with Brotli quality 11
 * into `dist/data/<name>.br` and emits a tiny synchronous `zlib.brotliDecompressSync` loader.
 * Reduces both unpacked disk size and VSIX archive size with zero runtime dependencies.
 */
function createBrotliJsonPlugin() {
  const emitted = new Map();
  const usedNames = new Set();

  return {
    name: 'brotli-external-json',
    setup(build) {
      build.onLoad({ filter: /\.json$/ }, async (loadArgs) => {
        if (!loadArgs.path.startsWith(path.join(ROOT_DIR, 'src'))) return null;
        const raw = await fs.promises.readFile(loadArgs.path, 'utf8');
        let minJson;
        try {
          minJson = JSON.stringify(JSON.parse(raw));
        } catch {
          return null;
        }
        if (Buffer.byteLength(minJson, 'utf8') < 2048) return null;

        let outName = emitted.get(loadArgs.path);
        if (!outName) {
          const base = path.basename(loadArgs.path, '.json');
          let candidate = `${base}.br`;
          let suffix = 2;
          while (usedNames.has(candidate)) {
            candidate = `${base}-${suffix++}.br`;
          }
          usedNames.add(candidate);
          outName = candidate;
          emitted.set(loadArgs.path, outName);

          const dataDir = path.join(DIST_DIR, 'data');
          fs.mkdirSync(dataDir, { recursive: true });
          const compressed = zlib.brotliCompressSync(Buffer.from(minJson, 'utf8'), {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
              [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            },
          });
          fs.writeFileSync(path.join(dataDir, outName), compressed);
        }

        return {
          contents:
            `const _fs=require('fs'),_p=require('path'),_z=require('zlib');` +
            `module.exports=JSON.parse(_z.brotliDecompressSync(_fs.readFileSync(_p.join(__dirname,'data',${JSON.stringify(outName)}))).toString('utf8'));`,
          loader: 'js',
          resolveDir: DIST_DIR,
        };
      });
    },
  };
}

/**
 * Discovers every module & JSON catalog imported by BOTH `extension.ts` and
 * `springMcpServer.ts`, bundles them once into `dist/shared.js`, and redirects
 * boundary imports in both bundles to `require('./shared.js')`.
 * Any future shared parsers or catalogs are automatically deduplicated.
 */
async function buildNodeBundlesWithSharedChunk(baseNodeOptions, htmlPlugin, localInterviewPlugin, brotliJsonPlugin) {
  const probeCommon = {
    bundle: true,
    write: false,
    metafile: true,
    format: 'cjs',
    platform: 'node',
    target: NODE_TARGET,
    treeShaking: true,
    logLevel: 'silent',
  };

  const [extProbe, mcpProbe] = await Promise.all([
    esbuild.build({
      ...probeCommon,
      entryPoints: ['src/extension.ts'],
      external: ['vscode'],
      plugins: [localInterviewPlugin],
    }),
    esbuild.build({
      ...probeCommon,
      entryPoints: ['src/mcp/springMcpServer.ts'],
    }),
  ]);

  const extInputs = new Set(Object.keys(extProbe.metafile.inputs).map((p) => path.resolve(ROOT_DIR, p)));
  const mcpInputs = new Set(Object.keys(mcpProbe.metafile.inputs).map((p) => path.resolve(ROOT_DIR, p)));
  const sharedSet = new Set([...extInputs].filter((p) => mcpInputs.has(p)));

  // Boundary modules = files inside `sharedSet` that are directly imported by
  // at least one non-shared file in either `extension` or `mcp-server`.
  const boundarySet = new Set();
  for (const meta of [extProbe.metafile, mcpProbe.metafile]) {
    for (const [inputRel, info] of Object.entries(meta.inputs)) {
      const fromAbs = path.resolve(ROOT_DIR, inputRel);
      if (sharedSet.has(fromAbs)) continue;
      for (const imp of info.imports) {
        if (!imp.path) continue;
        const toAbs = path.resolve(ROOT_DIR, imp.path);
        if (sharedSet.has(toAbs)) {
          boundarySet.add(toAbs);
        }
      }
    }
  }

  const boundaryFiles = [...boundarySet].sort();
  if (boundaryFiles.length === 0) {
    await Promise.all([
      esbuild.build({
        ...baseNodeOptions,
        entryPoints: ['src/extension.ts'],
        outfile: 'dist/extension.js',
        external: ['vscode'],
        plugins: [localInterviewPlugin, htmlPlugin, brotliJsonPlugin],
      }),
      esbuild.build({
        ...baseNodeOptions,
        entryPoints: ['src/mcp/springMcpServer.ts'],
        outfile: 'dist/mcp-server.js',
        plugins: [brotliJsonPlugin],
      }),
    ]);
    return;
  }

  const boundaryIndex = new Map(boundaryFiles.map((absPath, idx) => [absPath, idx]));

  // Build single minified `dist/shared.js`
  const sharedLines = [
    `const __es = (m) => (m && typeof m === 'object' && 'default' in m && !('__esModule' in m) && Object.isExtensible(m) ? Object.defineProperty(m, '__esModule', { value: true }) : m);`,
  ];
  for (const [absPath, idx] of boundaryIndex.entries()) {
    const spec = JSON.stringify(absPath);
    if (absPath.endsWith('.json')) {
      sharedLines.push(`import _m${idx} from ${spec}; export const m${idx} = _m${idx};`);
    } else {
      sharedLines.push(`import * as _m${idx} from ${spec}; export const m${idx} = __es(_m${idx});`);
    }
  }

  await esbuild.build({
    ...baseNodeOptions,
    stdin: {
      contents: sharedLines.join('\n'),
      resolveDir: ROOT_DIR,
      sourcefile: 'shared-chunk-entry.ts',
      loader: 'ts',
    },
    outfile: 'dist/shared.js',
    plugins: [brotliJsonPlugin],
  });

  // Redirect boundary imports in `extension.js` and `mcp-server.js` to `./shared.js`
  const sharedRedirectPlugin = {
    name: 'redirect-to-shared-chunk',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (resolveArgs) => {
        if (resolveArgs.pluginData?.skipShared) return null;
        if (
          resolveArgs.path === 'vscode' ||
          resolveArgs.path === './shared.js' ||
          resolveArgs.path.startsWith('virtual:')
        ) {
          return null;
        }
        if (resolveArgs.kind !== 'import-statement' && resolveArgs.kind !== 'require-call') return null;
        const resolved = await build.resolve(resolveArgs.path, {
          resolveDir: resolveArgs.resolveDir,
          kind: resolveArgs.kind,
          pluginData: { skipShared: true },
        });
        if (resolved.errors.length > 0 || resolved.external) return null;
        const abs = path.resolve(resolved.path);
        const idx = boundaryIndex.get(abs);
        if (idx === undefined) return null;
        return {
          path: abs,
          namespace: 'shared-chunk-proxy',
          pluginData: { idx, isJson: abs.endsWith('.json') },
        };
      });

      build.onLoad({ filter: /.*/, namespace: 'shared-chunk-proxy' }, (loadArgs) => {
        const { idx, isJson } = loadArgs.pluginData;
        return {
          contents: isJson
            ? `export default require('./shared.js').m${idx};`
            : `module.exports = require('./shared.js').m${idx};`,
          loader: 'js',
          resolveDir: DIST_DIR,
        };
      });
    },
  };

  await Promise.all([
    esbuild.build({
      ...baseNodeOptions,
      entryPoints: ['src/extension.ts'],
      outfile: 'dist/extension.js',
      external: ['vscode', './shared.js'],
      plugins: [localInterviewPlugin, htmlPlugin, sharedRedirectPlugin, brotliJsonPlugin],
    }),
    esbuild.build({
      ...baseNodeOptions,
      entryPoints: ['src/mcp/springMcpServer.ts'],
      outfile: 'dist/mcp-server.js',
      external: ['./shared.js'],
      plugins: [sharedRedirectPlugin, brotliJsonPlugin],
    }),
  ]);
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function printDistReport() {
  if (!fs.existsSync(DIST_DIR)) return;
  const files = fs
    .readdirSync(DIST_DIR)
    .filter((f) => /\.(js|css)$/.test(f))
    .sort()
    .map((f) => ({ rel: f, abs: path.join(DIST_DIR, f), precompressed: false }));
  const dataDir = path.join(DIST_DIR, 'data');
  if (fs.existsSync(dataDir)) {
    for (const f of fs.readdirSync(dataDir).filter((x) => x.endsWith('.br')).sort()) {
      files.push({ rel: `data/${f}`, abs: path.join(dataDir, f), precompressed: true });
    }
  }
  let totalRaw = 0;
  let totalPacked = 0;
  const rows = [];
  for (const f of files) {
    const buf = fs.readFileSync(f.abs);
    const packed = f.precompressed ? buf.length : zlib.gzipSync(buf, { level: 9 }).length;
    totalRaw += buf.length;
    totalPacked += packed;
    const tag = f.precompressed ? 'br' : 'gz';
    rows.push(`  dist/${f.rel.padEnd(28)} ${formatKb(buf.length).padStart(9)} raw  (${formatKb(packed).padStart(8)} ${tag})`);
  }
  console.log(`[spring-ultimate] Built ${files.length} production artifacts:`);
  for (const row of rows) console.log(row);
  console.log(`  ${'TOTAL'.padEnd(33)} ${formatKb(totalRaw).padStart(9)} raw  (${formatKb(totalPacked).padStart(8)} packed)`);
}

async function run() {
  const baseCommon = {
    bundle: true,
    minify,
    sourcemap,
    treeShaking: true,
    charset: 'utf8',
    legalComments: minify ? 'none' : 'inline',
    drop: minify ? ['debugger'] : [],
  };

  const baseNodeOptions = {
    ...baseCommon,
    format: 'cjs',
    platform: 'node',
    target: NODE_TARGET,
  };

  const localInterviewPlugin = createOptionalLocalInterviewPlugin();

  const webviewTargets = [
    {
      ...baseCommon,
      entryPoints: ['src/webview/workbenchClient.ts'],
      outfile: 'dist/webview.js',
      format: 'iife',
      platform: 'browser',
      target: BROWSER_TARGET,
      plugins: [localInterviewPlugin],
    },
    {
      ...baseCommon,
      entryPoints: ['src/webview/workbench.css'],
      outfile: 'dist/webview.css',
      target: BROWSER_TARGET,
    },
  ];

  if (isWatch) {
    const devTargets = [
      {
        ...baseNodeOptions,
        entryPoints: ['src/extension.ts'],
        outfile: 'dist/extension.js',
        external: ['vscode'],
        plugins: [localInterviewPlugin],
      },
      { ...baseNodeOptions, entryPoints: ['src/mcp/springMcpServer.ts'], outfile: 'dist/mcp-server.js' },
      ...webviewTargets,
    ];
    const contexts = await Promise.all(devTargets.map((opts) => esbuild.context(opts)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[spring-ultimate] Watching extension, MCP server, and webview bundles...');
    return;
  }

  // Clean stale files in dist/ so old sourcemaps or chunks never leak into VSIX
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  if (minify) {
    const htmlPlugin = createHtmlTemplateMinifyPlugin();
    const brotliJsonPlugin = createBrotliJsonPlugin();
    await Promise.all([
      buildNodeBundlesWithSharedChunk(baseNodeOptions, htmlPlugin, localInterviewPlugin, brotliJsonPlugin),
      ...webviewTargets.map((opts) => esbuild.build(opts)),
    ]);
    printDistReport();
  } else {
    const devTargets = [
      {
        ...baseNodeOptions,
        entryPoints: ['src/extension.ts'],
        outfile: 'dist/extension.js',
        external: ['vscode'],
        plugins: [localInterviewPlugin],
      },
      { ...baseNodeOptions, entryPoints: ['src/mcp/springMcpServer.ts'], outfile: 'dist/mcp-server.js' },
      ...webviewTargets,
    ];
    await Promise.all(devTargets.map((opts) => esbuild.build(opts)));
    console.log('[spring-ultimate] Built 4 bundles (dev/sourcemap).');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
