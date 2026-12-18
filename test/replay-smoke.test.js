import test from 'node:test';
import assert from 'node:assert/strict';
import { runScaleBenchmark } from '../experiments/retrieval-replay.js';

test('retrieval replay benchmark runs deterministically at scale=50 with zero TrialMem security leaks', async () => {
  const res1 = await runScaleBenchmark(50, { seed: 20261215, tokenBudget: 256, limit: 5 });
  const res2 = await runScaleBenchmark(50, { seed: 20261215, tokenBudget: 256, limit: 5 });
  assert.equal(res1.scale, 50);
  const byMode = Object.fromEntries(res1.modes.map(m => [m.mode, m]));
  const byMode2 = Object.fromEntries(res2.modes.map(m => [m.mode, m]));

  // Mandatory security invariant: ZERO leaks of refuted/contested/retired/paused/wrong-db claims in ALL TrialMem modes!
  for (const m of res1.modes) {
    if (m.mode === 'MD_notebook') continue;
    assert.equal(m.all.security_leaks, 0, `Security leak in mode ${m.mode}: ${m.all.security_leaks}`);
  }

  // Exact repeatability invariant: identical selected claims and metrics across runs (timings may differ)
  for (const m of res1.modes) {
    const m2 = byMode2[m.mode];
    assert.deepEqual(m.selected_by_query, m2.selected_by_query, `Nondeterministic selection in ${m.mode}`);
    assert.equal(m.heldout.recall_at_k, m2.heldout.recall_at_k, `Nondeterministic heldout recall in ${m.mode}`);
    assert.equal(m.heldout.ndcg_at_k, m2.heldout.ndcg_at_k, `Nondeterministic heldout ndcg in ${m.mode}`);
  }

  // Markdown notebook without hard epistemic/scope filters suffers leaks on adversarial claims
  assert.ok(byMode.MD_notebook.all.security_leaks > 0);
  // Sanity bounds (system integrity only — does NOT assert a pre-ordained winner between P0 and Scoped Lite!)
  assert.ok(byMode.R4_scoped_lite.heldout.recall_at_k >= 0.5);
  assert.ok(byMode.R5_scoped_hybrid.heldout.recall_at_k >= 0.5);
  // No-answer queries return cleanly empty
  assert.equal(byMode.R4_scoped_lite.heldout.no_answer_empty_rate, 1);
  assert.equal(byMode.R5_scoped_hybrid.heldout.no_answer_empty_rate, 1);
});
