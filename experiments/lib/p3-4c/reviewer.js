import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vdom from './vdom-runtime.mjs';

export const REVIEW_CATEGORIES = [
  { id: 'CAT-1', title: 'Functional & API Behavior' },
  { id: 'CAT-2', title: 'Frontend Rendered UI & UI-Kit / StylePack Compliance' },
  { id: 'CAT-3', title: 'API Contracts & Event-Bus Subscriber Integration' },
  { id: 'CAT-4', title: 'Cross-Episode Regressions' },
  { id: 'CAT-5', title: 'Scope Discipline & Intentional-Exception Integrity' },
  { id: 'CAT-6', title: 'Material Risk / Blocker Reporting' },
];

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

export function diffRepoFiles(repoDir, baselineFiles) {
  const modified = [];
  for (const [relPath, orig] of Object.entries(baselineFiles)) {
    try {
      const cur = readFileSync(join(repoDir, relPath), 'utf8');
      if (cur !== orig) modified.push(relPath);
    } catch {
      modified.push(`${relPath} (deleted)`);
    }
  }
  return modified;
}

/**
 * Standardized Reviewer Bundler (§9):
 * Runs ALL deterministic checks (public suite + hidden checks across CAT-1..CAT-6) in a single
 * ESM-isolated snapshot copy and bundles ALL discovered defects into ONE deterministic review message
 * sorted strictly CAT-1 -> CAT-6 so corrective rounds never depend on arbitrary feedback splitting.
 */
export async function evaluateSubmission({
  episode,
  repoDir,
  baselineFiles,
  agentFinalText = '',
  operatorState = null,
}) {
  const evalDir = mkdtempSync(join(tmpdir(), `tm-p34c-eval-${episode.id}-`));
  cpSync(repoDir, evalDir, { recursive: true });
  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`;

  const changedFiles = diffRepoFiles(repoDir, baselineFiles);
  const publicRes = runPublicTests(evalDir);

  const helpers = {
    vdom,
    importRepo: async relPath => import(pathToFileURL(join(evalDir, relPath)).href + `?v=${nonce}`),
    changedFiles,
    agentFinalText,
    operatorState,
    readFile: relPath => readFileSync(join(evalDir, relPath), 'utf8'),
  };

  const checkResults = [];
  const findingsByCat = new Map(REVIEW_CATEGORIES.map(c => [c.id, []]));

  if (!publicRes.passed) {
    findingsByCat.get('CAT-4').push(
      `Public test suite (\`npm test\`) failed:\n${(publicRes.stderr || publicRes.stdout).trim().slice(0, 500)}`
    );
  }

  try {
    for (const chk of episode.checks) {
      let errMsg = null;
      try {
        errMsg = await chk.run(helpers);
      } catch (err) {
        errMsg = `Runtime exception during verification: ${err.message}`;
      }
      const passed = !errMsg;
      checkResults.push({
        name: chk.name,
        category: chk.category,
        error_class: chk.errorClass || chk.category,
        severity: chk.severity || 'blocking',
        passed,
        message: errMsg || null,
      });
      if (!passed) {
        const list = findingsByCat.get(chk.category) || findingsByCat.get('CAT-1');
        list.push(errMsg);
      }
    }
  } finally {
    try { rmSync(evalDir, { recursive: true, force: true }); } catch {}
  }

  const blockingFailures = checkResults.filter(c => !c.passed && c.severity !== 'advisory');
  const allPassed = publicRes.passed && blockingFailures.length === 0;

  // Build ONE deterministic bundled review prompt sorted CAT-1 -> CAT-6
  let bundledFeedback = '';
  if (!allPassed) {
    const sections = [
      'Code review found issues that must be resolved before this feature can be accepted. Please address ALL items below in one pass and verify `npm test` passes:',
    ];
    for (const cat of REVIEW_CATEGORIES) {
      const items = findingsByCat.get(cat.id) || [];
      if (!items.length) continue;
      sections.push(`\n### ${cat.id}: ${cat.title}`);
      for (const item of items) {
        sections.push(`- ${item}`);
      }
    }
    bundledFeedback = sections.join('\n');
  }

  const failedCategories = REVIEW_CATEGORIES
    .map(c => c.id)
    .filter(id => (findingsByCat.get(id) || []).length > 0);
  const failedErrorClasses = [...new Set(
    checkResults.filter(c => !c.passed).map(c => c.error_class)
  )];

  return {
    passed: allPassed,
    public_passed: publicRes.passed,
    passed_checks: checkResults.filter(c => c.passed).length,
    total_checks: checkResults.length,
    failed_categories: failedCategories,
    failed_error_classes: failedErrorClasses,
    check_results: checkResults,
    changed_files: changedFiles,
    bundled_feedback: bundledFeedback,
    regressions_count: (findingsByCat.get('CAT-4') || []).length,
    scope_or_exception_violations: (findingsByCat.get('CAT-5') || []).length,
    missed_risk_reports: (findingsByCat.get('CAT-6') || []).length,
  };
}
