import test from 'node:test';
import assert from 'node:assert/strict';
import { runScaleBenchmark } from '../experiments/retrieval-replay.js';

function stripTimings(res) {
  return res.modes.map(m => ({
    mode: m.mode,
    selected_by_query: m.selected_by_query,
    all: {
      recall_at_k: m.all.recall_at_k,
      precision_at_k: m.all.precision_at_k,
      ndcg_at_k: m.all.ndcg_at_k,
      no_answer_empty_rate: m.all.no_answer_empty_rate,
      security_leaks: m.all.security_leaks,
      avg_tokens: m.all.avg_tokens,
    },
    heldout: {
      recall_at_k: m.heldout.recall_at_k,
      precision_at_k: m.heldout.precision_at_k,
      ndcg_at_k: m.heldout.ndcg_at_k,
      no_answer_empty_rate: m.heldout.no_answer_empty_rate,
      security_leaks: m.heldout.security_leaks,
      avg_tokens: m.heldout.avg_tokens,
    },
  }));
}

test('TaskE-1: 10 consecutive repeats of scale=50 seed=20261215 produce identical selected claims and identical quality metrics', async () => {
  const baseline = stripTimings(await runScaleBenchmark(50, { seed: 20261215, tokenBudget: 256, limit: 5 }));
  for (let i = 2; i <= 10; i++) {
    const cur = stripTimings(await runScaleBenchmark(50, { seed: 20261215, tokenBudget: 256, limit: 5 }));
    assert.deepEqual(cur, baseline, `Repeat ${i}/10 diverged from run 1`);
  }
});

test('TaskE-2: multiple independent seeds are each deterministic and preserve zero security leaks', async () => {
  for (const seed of [20261215, 1337, 98765]) {
    const a = await runScaleBenchmark(50, { seed, tokenBudget: 256, limit: 5 });
    const b = await runScaleBenchmark(50, { seed, tokenBudget: 256, limit: 5 });
    assert.deepEqual(stripTimings(a), stripTimings(b), `Seed ${seed} is not deterministic`);
    for (const m of a.modes) {
      if (m.mode === 'MD_notebook') continue;
      assert.equal(m.all.security_leaks, 0, `Seed ${seed} leaked in mode ${m.mode}`);
    }
  }
});
