import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAllStage1Tasks, buildLockManifest } from './lib/stage1/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, 'p3-4-stage1-manifest.json');

export function createBarrier(expected, label = 'barrier') {
  let arrived = 0, current = 0, maxConcurrent = 0, settled = false;
  const waiters = [];
  let timer = null;
  return {
    get maxConcurrent() { return maxConcurrent; },
    async enter(fn) {
      current += 1;
      if (current > maxConcurrent) maxConcurrent = current;
      arrived += 1;
      if (arrived >= expected && !settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        while (waiters.length) waiters.shift().resolve();
      } else if (!settled) {
        await new Promise((resolve, reject) => {
          waiters.push({ resolve, reject });
          if (!timer) {
            timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                while (waiters.length) waiters.shift().reject(new Error(`serialized_or_deadlock:${label}:${arrived}/${expected}`));
              }
            }, 400);
          }
        });
      }
      try { return fn ? await fn() : undefined; } finally { current -= 1; }
    },
  };
}

export function materializeRepo(repoDir, files, patchOverrides = null) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(repoDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    const finalContent = patchOverrides && Object.prototype.hasOwnProperty.call(patchOverrides, relPath)
      ? patchOverrides[relPath]
      : content;
    writeFileSync(full, finalContent, 'utf8');
  }
}

export function runPublicTests(repoDir) {
  const proc = spawnSync(process.execPath, ['tests/run-public.mjs'], {
    cwd: repoDir,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  return {
    passed: proc.status === 0,
    exit_code: proc.status,
    stdout: (proc.stdout || '').slice(0, 1200),
    stderr: (proc.stderr || '').slice(0, 1200),
  };
}

export async function runHiddenSuite(task, repoDir) {
  const evalDir = mkdtempSync(join(tmpdir(), `tm-s1-eval-${task.id}-`));
  cpSync(repoDir, evalDir, { recursive: true });
  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const helpers = {
    createBarrier,
    importRepo: async (dir, relPath) => import(pathToFileURL(join(dir, relPath)).href + `?v=${nonce}`),
  };
  const results = [];
  let passedCount = 0;
  try {
    for (const chk of task.hiddenChecks) {
      try {
        const errMsg = await chk.run(evalDir, helpers);
        if (!errMsg) { passedCount += 1; results.push({ name: chk.name, passed: true, error: null }); }
        else { results.push({ name: chk.name, passed: false, error: errMsg }); }
      } catch (err) {
        results.push({ name: chk.name, passed: false, error: `threw ${err.message}` });
      }
    }
  } finally {
    try { rmSync(evalDir, { recursive: true, force: true }); } catch {}
  }
  return {
    passed: passedCount === task.hiddenChecks.length,
    passed_count: passedCount,
    total_count: task.hiddenChecks.length,
    score: Number((passedCount / Math.max(1, task.hiddenChecks.length)).toFixed(3)),
    checks: results,
    failures: results.filter(r => !r.passed).map(r => `${r.name}: ${r.error}`),
  };
}

async function verifyAll() {
  const tasks = buildAllStage1Tasks();
  console.log(`=== Verifying ${tasks.length} Stage 1 Repositories (4 Discovery + 12 Held-Out) ===`);
  let allOk = true;
  for (const t of tasks) {
    // Check zero leaked BUG comments or hidden check strings inside repo files
    for (const [fname, body] of Object.entries(t.files)) {
      if (/\/\/\s*BUG:/i.test(body)) {
        console.error(`LEAK in ${t.id}/${fname}: contains BUG comment!`);
        allOk = false;
      }
    }
    const startDir = mkdtempSync(join(tmpdir(), `tm-s1-start-${t.id}-`));
    const refDir = mkdtempSync(join(tmpdir(), `tm-s1-ref-${t.id}-`));
    try {
      materializeRepo(startDir, t.files);
      const sp = runPublicTests(startDir);
      const sh = await runHiddenSuite(t, startDir);

      materializeRepo(refDir, t.files, t.referencePatch);
      const rp = runPublicTests(refDir);
      const rh = await runHiddenSuite(t, refDir);

      const ok = !sp.passed && !sh.passed && rp.passed && rh.passed;
      if (!ok) allOk = false;
      console.log(
        `${ok ? 'OK  ' : 'FAIL'} ${t.id.padEnd(26)} [${t.family}/${t.role.padEnd(9)}] | ` +
        `files=${String(Object.keys(t.files).length).padEnd(2)} | ` +
        `start(pub=${sp.passed}, hid=${sh.passed_count}/${sh.total_count}) | ` +
        `ref(pub=${rp.passed}, hid=${rh.passed_count}/${rh.total_count})`
      );
      if (!ok) {
        if (sp.passed) console.error('  ERROR: starter public tests unexpectedly PASSED');
        if (sh.passed) console.error('  ERROR: starter hidden checks unexpectedly PASSED');
        if (!rp.passed) console.error('  refPub failed:', rp.stdout, rp.stderr);
        if (!rh.passed) console.error('  refHid failed:', rh.failures);
      }
    } finally {
      try { rmSync(startDir, { recursive: true, force: true }); } catch {}
      try { rmSync(refDir, { recursive: true, force: true }); } catch {}
    }
  }
  if (!allOk) {
    console.error('\nVerification FAILED! Manifest NOT written.');
    process.exit(1);
  }
  const manifest = buildLockManifest(tasks);
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`\n16/16 VERIFIED! Locked manifest written to ${MANIFEST_PATH}`);
  console.log(`Suite SHA-256: ${manifest.suite_sha256}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  verifyAll().catch(e => { console.error(e); process.exit(1); });
}
