import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const E2E_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(E2E_DIR, '..', '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const JAR_PATH = path.join(BACKEND_DIR, 'target', 'ai-music-studio-backend-1.0.0.jar');
const VITE_BIN_PATH = path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
const PLAYWRIGHT_CLI_PATH = path.join(E2E_DIR, 'node_modules', '@playwright', 'test', 'cli.js');
const ENV_FILE_PATH = path.join(ROOT_DIR, '.env');
const FIXTURES_DIR = path.join(E2E_DIR, 'fixtures');
const FAKE_MIC_PATH = path.join(FIXTURES_DIR, 'fake-mic-vocal.wav');

function parseDotEnv(raw) {
  const map = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.indexOf(' #');
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    if (key) map[key] = val;
  }
  return map;
}

function buildRuntimeEnv() {
  const env = { ...process.env };
  if (fs.existsSync(ENV_FILE_PATH)) {
    const dotEnv = parseDotEnv(fs.readFileSync(ENV_FILE_PATH, 'utf8'));
    for (const [k, v] of Object.entries(dotEnv)) {
      if (env[k] === undefined || env[k] === '') {
        env[k] = v;
      }
    }
  }
  if (!env.SERVER_PORT) env.SERVER_PORT = '8000';
  if (!env.E2E_BACKEND_URL) env.E2E_BACKEND_URL = `http://127.0.0.1:${env.SERVER_PORT}`;
  if (!env.E2E_FRONTEND_URL) env.E2E_FRONTEND_URL = 'http://127.0.0.1:3000';
  return env;
}

function ensureFakeMicWavSync() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const sampleRate = 44100;
  const durationSec = 4.5;
  const numFrames = Math.round(sampleRate * durationSec);
  const dataBytes = numFrames * 2;
  const expectedSize = 44 + dataBytes;

  if (fs.existsSync(FAKE_MIC_PATH) && fs.statSync(FAKE_MIC_PATH).size === expectedSize) {
    return;
  }

  const buf = Buffer.allocUnsafe(expectedSize);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const t = i / sampleRate;
    const sum =
      Math.sin(2 * Math.PI * 220 * t) +
      Math.sin(2 * Math.PI * 440 * t) / 2 +
      Math.sin(2 * Math.PI * 660 * t) / 3;
    const env = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * 1.5 * t));
    const sample = Math.max(-1, Math.min(1, (sum / 1.95) * 0.45 * env));
    const int16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(int16, offset);
    offset += 2;
  }

  fs.writeFileSync(FAKE_MIC_PATH, buf);
}

function getLatestMtimeMs(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let maxMtime = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const full = path.join(targetPath, entry.name);
    const childMtime = getLatestMtimeMs(full);
    if (childMtime > maxMtime) maxMtime = childMtime;
  }
  return maxMtime;
}

function isJarStale() {
  if (!fs.existsSync(JAR_PATH)) return true;
  const jarMtime = fs.statSync(JAR_PATH).mtimeMs;
  const srcMtime = getLatestMtimeMs(path.join(BACKEND_DIR, 'src'));
  const pomMtime = getLatestMtimeMs(path.join(BACKEND_DIR, 'pom.xml'));
  return srcMtime > jarMtime || pomMtime > jarMtime;
}

async function probeBackendHealth(backendUrl) {
  try {
    const res = await fetch(`${backendUrl}/api/health`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.status === 'ok';
  } catch {
    return false;
  }
}

async function probeFrontendReady(frontendUrl) {
  try {
    const res = await fetch(`${frontendUrl}/`, {
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitFor(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function killPidTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

function parseCliArgs(rawArgs) {
  let tier = null;
  let rebuildBackend = process.env.E2E_BUILD_BACKEND === '1';
  const passthrough = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length).toLowerCase();
    } else if (arg === '--tier' && i + 1 < rawArgs.length) {
      tier = rawArgs[++i].toLowerCase();
    } else if (arg === '--rebuild-backend') {
      rebuildBackend = true;
    } else {
      passthrough.push(arg);
    }
  }

  return { tier, rebuildBackend, passthrough };
}

function resolvePlaywrightArgs(tier, passthrough, env) {
  const args = [];
  if (tier === 'smoke') {
    args.push('specs/smoke.spec.ts');
  } else if (tier === '1' || tier === 'tier1') {
    args.push('specs/tier1');
  } else if (tier === '2' || tier === 'tier2') {
    args.push('specs/tier2');
  } else if (tier === '3' || tier === 'tier3') {
    args.push('specs/tier3');
  } else if (tier === '4' || tier === 'tier4') {
    args.push('specs/tier4');
  } else if (tier === 'live-gemini') {
    env.E2E_LIVE_GEMINI = '1';
    if (!passthrough.includes('--grep') && !passthrough.some((a) => a.startsWith('--grep='))) {
      args.push('--grep', '@live-gemini');
    }
  } else if (tier === 'keyless') {
    if (
      !passthrough.includes('--grep-invert') &&
      !passthrough.some((a) => a.startsWith('--grep-invert='))
    ) {
      args.push('--grep-invert', '@live-gemini');
    }
  }

  args.push(...passthrough);
  return args;
}

async function main() {
  const env = buildRuntimeEnv();
  const { tier, rebuildBackend, passthrough } = parseCliArgs(process.argv.slice(2));
  const pwArgs = resolvePlaywrightArgs(tier, passthrough, env);

  if (!fs.existsSync(PLAYWRIGHT_CLI_PATH)) {
    console.error(`[run-e2e] Missing Playwright CLI at ${PLAYWRIGHT_CLI_PATH}. Run "npm.cmd install" in d:\\Music\\tests\\e2e.`);
    process.exit(1);
  }

  ensureFakeMicWavSync();

  const backendUrl = env.E2E_BACKEND_URL.replace(/\/+$/, '');
  const frontendUrl = env.E2E_FRONTEND_URL.replace(/\/+$/, '');
  const hasKey = Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0);
  console.log(
    `[run-e2e] Target frontend=${frontendUrl}, backend=${backendUrl}, geminiKeyConfigured=${hasKey}`
  );

  const spawnedChildren = [];
  const cleanup = () => {
    for (const child of spawnedChildren) {
      if (child && child.pid) {
        console.log(`[run-e2e] Stopping spawned process PID ${child.pid}...`);
        killPidTree(child.pid);
      }
    }
    spawnedChildren.length = 0;
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  try {
    const backendUp = await probeBackendHealth(backendUrl);
    if (backendUp) {
      console.log(`[run-e2e] Reusing running backend at ${backendUrl}`);
      if (isJarStale()) {
        console.warn('[run-e2e] Warning: running backend JAR may be older than backend/src.');
      }
    } else {
      if (rebuildBackend || isJarStale()) {
        console.log('[run-e2e] Building backend JAR via mvn.cmd -q -DskipTests package...');
        const buildRes = spawnSync('cmd.exe', ['/c', 'mvn.cmd', '-q', '-DskipTests', 'package'], {
          cwd: BACKEND_DIR,
          env,
          stdio: 'inherit',
        });
        if (buildRes.status !== 0) {
          throw new Error(`Backend Maven build failed with exit code ${buildRes.status}`);
        }
      }
      console.log(`[run-e2e] Starting backend from ${JAR_PATH}...`);
      const backendProc = spawn('java', ['-jar', JAR_PATH], {
        cwd: ROOT_DIR,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      backendProc.stderr.on('data', (chunk) => {
        const line = chunk.toString('utf8').trim();
        if (line && !line.includes('GEMINI_API_KEY')) {
          console.error(`[backend] ${line}`);
        }
      });
      spawnedChildren.push(backendProc);
      await waitFor(() => probeBackendHealth(backendUrl), 60_000, `backend ${backendUrl}/api/health`);
      console.log(`[run-e2e] Backend ready at ${backendUrl}`);
    }

    const frontendUp = await probeFrontendReady(frontendUrl);
    if (frontendUp) {
      console.log(`[run-e2e] Reusing running frontend at ${frontendUrl}`);
    } else {
      if (!fs.existsSync(path.join(FRONTEND_DIR, 'node_modules'))) {
        console.log('[run-e2e] Installing frontend dependencies...');
        const npmRes = spawnSync('cmd.exe', ['/c', 'npm.cmd', '--prefix', FRONTEND_DIR, 'install'], {
          cwd: ROOT_DIR,
          env,
          stdio: 'inherit',
        });
        if (npmRes.status !== 0) {
          throw new Error(`Frontend npm install failed with exit code ${npmRes.status}`);
        }
      }
      const feUrlObj = new URL(frontendUrl);
      const feHost = feUrlObj.hostname || '127.0.0.1';
      const fePort = feUrlObj.port || '3000';
      console.log(`[run-e2e] Starting frontend Vite server on ${feHost}:${fePort}...`);
      const frontendProc = spawn(
        process.execPath,
        [VITE_BIN_PATH, '--host', feHost, '--port', fePort],
        {
          cwd: FRONTEND_DIR,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      frontendProc.stderr.on('data', (chunk) => {
        const line = chunk.toString('utf8').trim();
        if (line) console.error(`[frontend] ${line}`);
      });
      spawnedChildren.push(frontendProc);
      await waitFor(() => probeFrontendReady(frontendUrl), 30_000, `frontend ${frontendUrl}`);
      console.log(`[run-e2e] Frontend ready at ${frontendUrl}`);
    }

    console.log(`[run-e2e] Running Playwright: node cli.js test ${pwArgs.join(' ')}`);
    const pwRes = spawnSync(
      process.execPath,
      [PLAYWRIGHT_CLI_PATH, 'test', ...pwArgs],
      {
        cwd: E2E_DIR,
        env,
        stdio: 'inherit',
      }
    );

    process.exitCode = pwRes.status ?? 1;
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error('[run-e2e] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
