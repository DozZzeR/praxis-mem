import test from 'node:test';
import assert from 'node:assert/strict';
import { runScaleBenchmark } from '../experiments/retrieval-replay.js';

test('retrieval replay benchmark runs deterministically at scale=50 with zero TrialMem security leaks', async () => {
  const res = await runScaleBenchmark(50, { seed: 20261215, tokenBudget: 256, limit: 5 });
  assert.equal(res.scale, 50);
  const byMode = Object.fromEntries(res.modes.map(m => [m.mode, m]));

  // Mandatory security invariant: ZERO leaks of refuted/contested/retired/paused/wrong-db claims in ALL TrialMem modes!
  for (const m of res.modes) {
    if (m.mode === 'MD_notebook') continue;
    assert.equal(m.all.security_leaks, 0, `Security leak in mode ${m.mode}: ${m.all.security_leaks}`);
  }

  // Markdown notebook without hard epistemic/scope filters suffers leaks on adversarial claims
  assert.ok(byMode.MD_notebook.all.security_leaks > 0);
  // Compact P1 modes achieve higher recall under 256-token budget than P0 raw full JSON
  assert.ok(byMode.R4_scoped_lite.heldout.recall_at_k > byMode.R0_p0_full.heldout.recall_at_k);
  assert.ok(byMode.R5_scoped_hybrid.heldout.recall_at_k >= byMode.R1_flat_fts.heldout.recall_at_k);
  // No-answer queries return cleanly empty
  assert.equal(byMode.R4_scoped_lite.heldout.no_answer_empty_rate, 1);
  assert.equal(byMode.R5_scoped_hybrid.heldout.no_answer_empty_rate, 1);
});
