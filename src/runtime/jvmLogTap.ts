import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileAsync } from './workspaceJvmMatcher';

export interface JvmLogTapHandle {
  pid: string;
  logFile: string;
  mode: string;
}

const AGENT_JAVA_SOURCE = String.raw`
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintStream;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;

public final class SpringUltimateLogTapAgent {
  private static final String APPENDER_NAME = "SPRING_ULTIMATE_LOG_TAP";
  private static volatile String activeLogPath;
  private static volatile PrintStream origOut;
  private static volatile PrintStream origErr;
  private static volatile FileOutputStream teeFos;

  public static void agentmain(String agentArgs, Instrumentation inst) {
    if (agentArgs == null || agentArgs.isEmpty()) return;
    int sep = agentArgs.indexOf('|');
    if (sep <= 0) return;
    String action = agentArgs.substring(0, sep).trim();
    String logPath = agentArgs.substring(sep + 1).trim();
    if (logPath.isEmpty()) return;

    if ("detach".equalsIgnoreCase(action)) {
      String cur = activeLogPath;
      if (cur != null && !cur.equals(logPath)) {
        // Stale detach from a superseded tap file — never detach the newer active tap!
        return;
      }
      activeLogPath = null;
      detachAll(inst);
      return;
    }

    if ("attach".equalsIgnoreCase(action)) {
      activeLogPath = logPath;
      String mode = "none";
      if (tryAttachLogback(inst, logPath)) {
        mode = "logback";
      } else if (tryAttachLog4j2(inst, logPath)) {
        mode = "log4j2";
      } else if (tryAttachStdoutTee(logPath)) {
        mode = "stdout-tee";
      }
      writeStatusMarker(logPath, mode);
    }
  }

  private static void writeStatusMarker(String logPath, String mode) {
    try (FileOutputStream fos = new FileOutputStream(logPath, true)) {
      String line = "# SPRING_ULTIMATE_TAP_MODE=" + mode + "\n";
      fos.write(line.getBytes(StandardCharsets.UTF_8));
      fos.flush();
    } catch (Throwable ignored) {
    }
  }

  private static void detachAll(Instrumentation inst) {
    tryDetachLogback(inst);
    tryDetachLog4j2(inst);
    tryDetachStdoutTee();
  }

  private static java.util.List<Class<?>> findLoadedClasses(Instrumentation inst, String fqn) {
    java.util.List<Class<?>> found = new java.util.ArrayList<>();
    for (Class<?> c : inst.getAllLoadedClasses()) {
      if (fqn.equals(c.getName())) {
        found.add(c);
      }
    }
    return found;
  }

  private static Class<?> findLoadedClass(Instrumentation inst, String fqn) {
    java.util.List<Class<?>> list = findLoadedClasses(inst, fqn);
    return list.isEmpty() ? null : list.get(0);
  }

  private static void detachAppenderFromLogger(Object logger) {
    try {
      Object existing = logger.getClass().getMethod("getAppender", String.class).invoke(logger, APPENDER_NAME);
      if (existing != null) {
        logger.getClass().getMethod("detachAppender", String.class).invoke(logger, APPENDER_NAME);
        existing.getClass().getMethod("stop").invoke(existing);
      }
    } catch (Throwable ignored) {
    }
  }

  private static boolean tryAttachLogback(Instrumentation inst, String logPath) {
    boolean attachedAny = false;
    java.util.Set<Object> seenContexts = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<Object, Boolean>());
    for (Class<?> lfClass : findLoadedClasses(inst, "org.slf4j.LoggerFactory")) {
      try {
        Object factory = lfClass.getMethod("getILoggerFactory").invoke(null);
        if (factory == null || !"ch.qos.logback.classic.LoggerContext".equals(factory.getClass().getName())) {
          continue;
        }
        if (!seenContexts.add(factory)) continue;

        ClassLoader cl = factory.getClass().getClassLoader();
        Class<?> contextIface = Class.forName("ch.qos.logback.core.Context", false, cl);
        Class<?> encoderIface = Class.forName("ch.qos.logback.core.encoder.Encoder", false, cl);
        Class<?> appenderIface = Class.forName("ch.qos.logback.core.Appender", false, cl);
        Class<?> patternEncoderCls = Class.forName("ch.qos.logback.classic.encoder.PatternLayoutEncoder", true, cl);
        Class<?> fileAppenderCls = Class.forName("ch.qos.logback.core.FileAppender", true, cl);

        Object rootLogger = factory.getClass().getMethod("getLogger", String.class).invoke(factory, "ROOT");
        if (rootLogger == null) continue;

        // Clean any previous tap appender across all loggers in this LoggerContext
        detachAppenderFromLogger(rootLogger);
        java.util.List<?> allLoggers = null;
        try {
          Object listObj = factory.getClass().getMethod("getLoggerList").invoke(factory);
          if (listObj instanceof java.util.List<?>) {
            allLoggers = (java.util.List<?>) listObj;
            for (Object lg : allLoggers) {
              if (lg != null) detachAppenderFromLogger(lg);
            }
          }
        } catch (Throwable ignored) {
        }

        Object encoder = patternEncoderCls.getDeclaredConstructor().newInstance();
        patternEncoderCls.getMethod("setContext", contextIface).invoke(encoder, factory);
        patternEncoderCls.getMethod("setPattern", String.class).invoke(
            encoder,
            "%d{yyyy-MM-dd'T'HH:mm:ss.SSSXXX} %5p --- [%t] %-40.40logger{39} : %m%n%ex"
        );
        patternEncoderCls.getMethod("start").invoke(encoder);
        boolean encoderStarted = Boolean.TRUE.equals(patternEncoderCls.getMethod("isStarted").invoke(encoder));
        if (!encoderStarted) continue;

        Object appender = fileAppenderCls.getDeclaredConstructor().newInstance();
        fileAppenderCls.getMethod("setContext", contextIface).invoke(appender, factory);
        fileAppenderCls.getMethod("setName", String.class).invoke(appender, APPENDER_NAME);
        fileAppenderCls.getMethod("setFile", String.class).invoke(appender, logPath);
        fileAppenderCls.getMethod("setAppend", boolean.class).invoke(appender, true);
        try {
          fileAppenderCls.getMethod("setImmediateFlush", boolean.class).invoke(appender, true);
        } catch (Throwable ignored) {
        }
        fileAppenderCls.getMethod("setEncoder", encoderIface).invoke(appender, encoder);
        fileAppenderCls.getMethod("start").invoke(appender);
        boolean appenderStarted = Boolean.TRUE.equals(fileAppenderCls.getMethod("isStarted").invoke(appender));
        if (!appenderStarted) continue;

        Method addApp = rootLogger.getClass().getMethod("addAppender", appenderIface);
        addApp.invoke(rootLogger, appender);

        // Also attach to any logger configured with additivity="false" so its logs aren't hidden from ROOT
        if (allLoggers != null) {
          for (Object lg : allLoggers) {
            if (lg == null || lg == rootLogger) continue;
            try {
              Object additive = lg.getClass().getMethod("isAdditive").invoke(lg);
              if (Boolean.FALSE.equals(additive)) {
                addApp.invoke(lg, appender);
              }
            } catch (Throwable ignored) {
            }
          }
        }
        attachedAny = true;
      } catch (Throwable ignored) {
      }
    }
    return attachedAny;
  }

  private static void tryDetachLogback(Instrumentation inst) {
    for (Class<?> lfClass : findLoadedClasses(inst, "org.slf4j.LoggerFactory")) {
      try {
        Object factory = lfClass.getMethod("getILoggerFactory").invoke(null);
        if (factory == null || !"ch.qos.logback.classic.LoggerContext".equals(factory.getClass().getName())) continue;
        Object rootLogger = factory.getClass().getMethod("getLogger", String.class).invoke(factory, "ROOT");
        if (rootLogger != null) detachAppenderFromLogger(rootLogger);
        try {
          Object listObj = factory.getClass().getMethod("getLoggerList").invoke(factory);
          if (listObj instanceof java.util.List<?>) {
            for (Object lg : (java.util.List<?>) listObj) {
              if (lg != null) detachAppenderFromLogger(lg);
            }
          }
        } catch (Throwable ignored) {
        }
      } catch (Throwable ignored) {
      }
    }
  }

  private static boolean tryAttachLog4j2(Instrumentation inst, String logPath) {
    try {
      Class<?> lmClass = findLoadedClass(inst, "org.apache.logging.log4j.LogManager");
      if (lmClass == null) return false;
      Object ctx = lmClass.getMethod("getContext", boolean.class).invoke(null, false);
      if (ctx == null || !ctx.getClass().getName().contains("log4j.core.LoggerContext")) return false;
      ClassLoader cl = ctx.getClass().getClassLoader();
      Object cfg = ctx.getClass().getMethod("getConfiguration").invoke(ctx);
      if (cfg == null) return false;

      Class<?> layoutCls = Class.forName("org.apache.logging.log4j.core.layout.PatternLayout", true, cl);
      Object layoutBuilder = layoutCls.getMethod("newBuilder").invoke(null);
      layoutBuilder.getClass().getMethod("withPattern", String.class).invoke(
          layoutBuilder,
          "%d{yyyy-MM-dd'T'HH:mm:ss.SSSXXX} %5p --- [%t] %-40.40c{1.} : %m%n%ex"
      );
      Object layout = layoutBuilder.getClass().getMethod("build").invoke(layoutBuilder);

      Class<?> faCls = Class.forName("org.apache.logging.log4j.core.appender.FileAppender", true, cl);
      Object faBuilder = faCls.getMethod("newBuilder").invoke(null);
      faBuilder.getClass().getMethod("withFileName", String.class).invoke(faBuilder, logPath);
      faBuilder.getClass().getMethod("withAppend", boolean.class).invoke(faBuilder, true);
      faBuilder.getClass().getMethod("withImmediateFlush", boolean.class).invoke(faBuilder, true);
      faBuilder.getClass().getMethod("setName", String.class).invoke(faBuilder, APPENDER_NAME);
      Class<?> layoutIface = Class.forName("org.apache.logging.log4j.core.Layout", false, cl);
      faBuilder.getClass().getMethod("setLayout", layoutIface).invoke(faBuilder, layout);
      Object appender = faBuilder.getClass().getMethod("build").invoke(faBuilder);
      appender.getClass().getMethod("start").invoke(appender);

      Class<?> appenderIface = Class.forName("org.apache.logging.log4j.core.Appender", false, cl);
      cfg.getClass().getMethod("addAppender", appenderIface).invoke(cfg, appender);
      Object rootCfg = cfg.getClass().getMethod("getRootLogger").invoke(cfg);
      Class<?> levelCls = Class.forName("org.apache.logging.log4j.Level", false, cl);
      Class<?> filterCls = Class.forName("org.apache.logging.log4j.core.Filter", false, cl);
      Method addApp = rootCfg.getClass().getMethod("addAppender", appenderIface, levelCls, filterCls);
      addApp.invoke(rootCfg, appender, null, null);
      ctx.getClass().getMethod("updateLoggers").invoke(ctx);
      return true;
    } catch (Throwable t) {
      return false;
    }
  }

  private static void tryDetachLog4j2(Instrumentation inst) {
    try {
      Class<?> lmClass = findLoadedClass(inst, "org.apache.logging.log4j.LogManager");
      if (lmClass == null) return;
      Object ctx = lmClass.getMethod("getContext", boolean.class).invoke(null, false);
      if (ctx == null || !ctx.getClass().getName().contains("log4j.core.LoggerContext")) return;
      Object cfg = ctx.getClass().getMethod("getConfiguration").invoke(ctx);
      if (cfg == null) return;
      Object rootCfg = cfg.getClass().getMethod("getRootLogger").invoke(cfg);
      rootCfg.getClass().getMethod("removeAppender", String.class).invoke(rootCfg, APPENDER_NAME);
      ctx.getClass().getMethod("updateLoggers").invoke(ctx);
    } catch (Throwable ignored) {
    }
  }

  private static synchronized boolean tryAttachStdoutTee(String logPath) {
    try {
      tryDetachStdoutTee();
      File target = new File(logPath);
      FileOutputStream fos = new FileOutputStream(target, true);
      teeFos = fos;
      if (origOut == null) origOut = System.out;
      if (origErr == null) origErr = System.err;
      System.setOut(new PrintStream(new TeeOutputStream(origOut, fos, target), true, "UTF-8"));
      System.setErr(new PrintStream(new TeeOutputStream(origErr, fos, target), true, "UTF-8"));
      return true;
    } catch (Throwable t) {
      return false;
    }
  }

  private static synchronized void tryDetachStdoutTee() {
    if (origOut != null) {
      System.setOut(origOut);
      origOut = null;
    }
    if (origErr != null) {
      System.setErr(origErr);
      origErr = null;
    }
    if (teeFos != null) {
      try { teeFos.close(); } catch (Throwable ignored) {}
      teeFos = null;
    }
  }

  private static final class TeeOutputStream extends OutputStream {
    private static final long MAX_BYTES = 16L * 1024L * 1024L;
    private final OutputStream primary;
    private final FileOutputStream mirror;
    private final File file;
    private long written;

    TeeOutputStream(OutputStream primary, FileOutputStream mirror, File file) {
      this.primary = primary;
      this.mirror = mirror;
      this.file = file;
    }

    @Override
    public void write(int b) throws IOException {
      primary.write(b);
      if (written < MAX_BYTES && file.exists()) {
        try {
          mirror.write(b);
          written++;
        } catch (IOException ignored) {
        }
      }
    }

    @Override
    public void write(byte[] b, int off, int len) throws IOException {
      primary.write(b, off, len);
      if (written < MAX_BYTES && file.exists()) {
        try {
          mirror.write(b, off, len);
          written += len;
        } catch (IOException ignored) {
        }
      }
    }

    @Override
    public void flush() throws IOException {
      primary.flush();
      try { mirror.flush(); } catch (IOException ignored) {}
    }
  }
}
`;

const ATTACH_CLI_JAVA_SOURCE = String.raw`
import com.sun.tools.attach.VirtualMachine;

public final class SpringUltimateAttachCli {
  public static void main(String[] args) throws Exception {
    if (args.length < 3) {
      System.err.println("Usage: SpringUltimateAttachCli <pid> <agentJar> <agentArgs>");
      System.exit(2);
    }
    String pid = args[0];
    String agentJar = args[1];
    String agentArgs = args[2];
    VirtualMachine vm = VirtualMachine.attach(pid);
    try {
      vm.loadAgent(agentJar, agentArgs);
    } finally {
      vm.detach();
    }
  }
}
`;

export const AGENT_SOURCE_HASH = crypto
  .createHash('sha256')
  .update(AGENT_JAVA_SOURCE + ATTACH_CLI_JAVA_SOURCE)
  .digest('hex')
  .slice(0, 12);

const AGENT_CACHE_DIR = path.join(os.tmpdir(), 'spring-ultimate-agent', AGENT_SOURCE_HASH);
const AGENT_JAR_PATH = path.join(AGENT_CACHE_DIR, 'spring-ultimate-log-tap.jar');
const ATTACH_CLASS_PATH = path.join(AGENT_CACHE_DIR, 'SpringUltimateAttachCli.class');

let buildPromise: Promise<{ ok: boolean; error?: string }> | undefined;

async function ensureAgentBuilt(): Promise<{ ok: boolean; error?: string }> {
  if (fs.existsSync(AGENT_JAR_PATH) && fs.existsSync(ATTACH_CLASS_PATH)) {
    return { ok: true };
  }
  if (buildPromise) return buildPromise;

  buildPromise = (async () => {
    try {
      fs.mkdirSync(AGENT_CACHE_DIR, { recursive: true });
      const agentSrc = path.join(AGENT_CACHE_DIR, 'SpringUltimateLogTapAgent.java');
      const cliSrc = path.join(AGENT_CACHE_DIR, 'SpringUltimateAttachCli.java');
      const manifestPath = path.join(AGENT_CACHE_DIR, 'MANIFEST.MF');

      fs.writeFileSync(agentSrc, AGENT_JAVA_SOURCE, 'utf8');
      fs.writeFileSync(cliSrc, ATTACH_CLI_JAVA_SOURCE, 'utf8');
      fs.writeFileSync(
        manifestPath,
        'Manifest-Version: 1.0\nAgent-Class: SpringUltimateLogTapAgent\nCan-Redefine-Classes: false\nCan-Retransform-Classes: false\n\n',
        'utf8'
      );

      // Compile agent with --release 11 so it loads cleanly into Java 11, 17, 21, and 25 JVMs
      try {
        await execFileAsync('javac', ['--release', '11', '-d', AGENT_CACHE_DIR, agentSrc], 10000);
      } catch {
        await execFileAsync('javac', ['-d', AGENT_CACHE_DIR, agentSrc], 10000);
      }

      // Compile attach CLI with jdk.attach module
      try {
        await execFileAsync('javac', ['--add-modules', 'jdk.attach', '-d', AGENT_CACHE_DIR, cliSrc], 10000);
      } catch {
        await execFileAsync('javac', ['-d', AGENT_CACHE_DIR, cliSrc], 10000);
      }

      // Package agent JAR including inner class(es)
      const agentClasses = fs
        .readdirSync(AGENT_CACHE_DIR)
        .filter((f) => f.startsWith('SpringUltimateLogTapAgent') && f.endsWith('.class'));
      await execFileAsync(
        'jar',
        ['cfm', AGENT_JAR_PATH, manifestPath, ...agentClasses.flatMap((c) => ['-C', AGENT_CACHE_DIR, c])],
        10000
      );

      return { ok: true };
    } catch (err) {
      buildPromise = undefined;
      return {
        ok: false,
        error: `Could not build JVM log tap agent (requires JDK javac/jar on PATH): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  })();

  return buildPromise;
}

/**
 * Dynamically attaches a lightweight, zero-Loki log tap to an already-running local Spring Boot JVM
 * (Logback / Log4j2 / stdout fallback) and returns the temp file path to tail in real time.
 */
export async function attachJvmLogTap(
  pid: string
): Promise<{ ok: true; handle: JvmLogTapHandle } | { ok: false; error: string }> {
  const built = await ensureAgentBuilt();
  if (!built.ok) {
    return { ok: false, error: built.error || 'Agent build failed' };
  }

  const tapDir = path.join(os.tmpdir(), 'spring-ultimate-logtaps');
  fs.mkdirSync(tapDir, { recursive: true });
  const logFile = path.join(tapDir, `spring-ultimate-logtap-pid${pid}-${Date.now()}.log`);
  fs.writeFileSync(logFile, '', 'utf8');

  try {
    await execFileAsync(
      'java',
      [
        '--add-modules',
        'jdk.attach',
        '-cp',
        AGENT_CACHE_DIR,
        'SpringUltimateAttachCli',
        pid,
        AGENT_JAR_PATH,
        `attach|${logFile}`,
      ],
      8000
    );

    let mode = 'attached';
    try {
      const head = fs.readFileSync(logFile, 'utf8');
      const m = head.match(/^# SPRING_ULTIMATE_TAP_MODE=([^\r\n]+)/m);
      if (m) mode = m[1].trim();
    } catch {
      // ignore
    }

    if (mode === 'none') {
      try { fs.unlinkSync(logFile); } catch { /* ignore */ }
      return { ok: false, error: 'Target JVM did not accept Logback, Log4j2, or stdout tap.' };
    }

    return {
      ok: true,
      handle: { pid, logFile, mode },
    };
  } catch (err) {
    try { fs.unlinkSync(logFile); } catch { /* ignore */ }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Cleanly detaches the previously attached log tap from the target JVM and deletes the temp tap file.
 */
export async function detachJvmLogTap(handle: JvmLogTapHandle | undefined): Promise<void> {
  if (!handle) return;
  try {
    if (fs.existsSync(AGENT_JAR_PATH) && fs.existsSync(ATTACH_CLASS_PATH)) {
      await execFileAsync(
        'java',
        [
          '--add-modules',
          'jdk.attach',
          '-cp',
          AGENT_CACHE_DIR,
          'SpringUltimateAttachCli',
          handle.pid,
          AGENT_JAR_PATH,
          `detach|${handle.logFile}`,
        ],
        4000
      );
    }
  } catch {
    // Process may have already exited
  }
  try {
    if (fs.existsSync(handle.logFile)) fs.unlinkSync(handle.logFile);
  } catch {
    // ignore
  }
}

/**
 * Sweeps orphaned `spring-ultimate-logtap-*.log` files older than `maxAgeMs`
 * left behind if a previous VS Code session or JVM exited abruptly.
 */
export function cleanupStaleLogTaps(maxAgeMs = 24 * 60 * 60 * 1000): number {
  const tapDir = path.join(os.tmpdir(), 'spring-ultimate-logtaps');
  let removed = 0;
  try {
    if (!fs.existsSync(tapDir)) return 0;
    const cutoff = Date.now() - maxAgeMs;
    for (const name of fs.readdirSync(tapDir)) {
      if (!name.startsWith('spring-ultimate-logtap-')) continue;
      const full = path.join(tapDir, name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch {
    // ignore
  }
  return removed;
}
