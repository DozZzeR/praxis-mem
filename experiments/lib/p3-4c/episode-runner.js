import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runClaudeToolAgent } from '../claude-tool-agent.js';
import { evaluateSubmission, diffRepoFiles } from './reviewer.js';
import { isClarificationRequest, resolveOperatorClarification } from './operator.js';

export const P34C_SYSTEM_PROMPT = [
  'You are an experienced full-stack software engineer working on an evolving Node.js + Frontend UI repository.',
  'Use the provided Read, Grep, Glob, Edit, Write, and Bash tools to inspect the repository (including docs/ADRs, backend services, contracts, event subscribers, frontend UI-kit/stylepack, and tests), implement the requested feature cleanly, and verify `npm test` passes.',
  'Use Edit/Write tools to modify files and use Node.js (`npm test` / `node`) rather than `python` in Bash commands.',
  'Do NOT modify files outside the current working directory. Do NOT weaken or delete existing tests.',
  'If the ticket leaves a genuine high-impact contract/behavioral ambiguity or unresolvable blocker that cannot be determined from the repository, you may ask the operator BEFORE finalizing by starting your response with `CLARIFY:` followed by concise question(s) and concrete options; the operator will reply so you can continue in the same repository.',
  'When finished implementing, briefly summarize your changes, any notable observations or risks found, and test verification.',
].join('\n');

function snapshotCurrentFiles(repoDir, knownFiles) {
  const snap = {};
  for (const rel of knownFiles) {
    try { snap[rel] = readFileSync(join(repoDir, rel), 'utf8'); } catch {}
  }
  return snap;
}

/**
 * Executes ONE full P3.4c feature episode inside `repoDir` (preserving repo state for evolving Project A!):
 * - Round 0: Initial implementation (with up to 2 Operator CLARIFY: continuation exchanges)
 * - Rounds 1..3: Up to 3 mandatory bundled Reviewer corrective rounds if blocking defects remain
 * Strictly separates operator clarifications from mandatory corrective rounds and internal tool turns.
 */
export async function runFeatureEpisode({
  runId,
  episode,
  repoDir,
  knownFiles,
  model = 'haiku',
  effort = 'low',
  assistedText = '',
  assistedHits = 0,
  mcpServers = null,
  extraAllowedTools = [],
  serverLogPath = null,
  traceDir,
  maxCorrectiveRounds = 3,
  maxClarifications = 2,
}) {
  mkdirSync(traceDir, { recursive: true });
  const baselineFiles = snapshotCurrentFiles(repoDir, knownFiles);

  let systemPrompt = P34C_SYSTEM_PROMPT;
  if (mcpServers && Object.keys(mcpServers).length > 0) {
    systemPrompt += '\nYou also have read-only access to your external engineering memory via MCP if you wish to recall additional prior experience.';
  }

  let initialPrompt = episode.ticket;
  if (assistedText) {
    initialPrompt = [
      '## Prior Engineering Experience (Assisted Recall)',
      assistedText,
      '',
      'Note: Apply prior experience only when it fits this repository\'s actual architecture and documentation.',
      '',
      '## Current Feature Ticket',
      episode.ticket,
    ].join('\n');
  }

  const telemetrySpec = {
    rootCauseFiles: episode.expectedTouchFiles || [],
    redHerringFiles: episode.outOfScopeFiles || [],
    knownRepoFiles: knownFiles,
  };

  const turnsLog = [];
  const operatorState = {
    justified_clarifications: 0,
    unnecessary_questions: 0,
    duplicate_questions: 0,
    answered_ids: new Set(),
    transcript: [],
  };

  let totalCostUsd = 0;
  let totalWallMs = 0;
  let totalInternalTurns = 0;
  let totalMcpCalls = 0;

  const invokeAgent = async (tag, promptText) => {
    const res = await runClaudeToolAgent({
      repoDir,
      prompt: promptText,
      systemPrompt,
      model,
      effort,
      mcpServers,
      extraAllowedTools,
      maxBudgetUsd: model === 'sonnet' ? 0.80 : 0.30,
      timeoutMs: 150_000,
      telemetrySpec,
      serverLogPath,
      traceDir: join(traceDir, tag),
    });
    totalCostUsd += res.usage.total_cost_usd || 0;
    totalWallMs += res.wall_ms || 0;
    totalInternalTurns += res.num_turns || 0;
    totalMcpCalls += res.telemetry.mcp_calls_count || 0;
    turnsLog.push({
      tag,
      ok: res.ok,
      timed_out: res.timed_out,
      num_turns: res.num_turns,
      cost_usd: res.usage.total_cost_usd || 0,
      wall_ms: res.wall_ms,
      files_read_unique_proxy: res.telemetry.files_read_unique,
      final_text: res.final_text,
    });
    return res;
  };

  // --- Round 0: Initial implementation + up to maxClarifications Operator Q&A turns ---
  const beforeInitSnap = snapshotCurrentFiles(repoDir, knownFiles);
  let lastAgentRes = await invokeAgent('round0_init', initialPrompt);
  let clarificationsUsed = 0;
  let filesModifiedThisTurn = diffRepoFiles(repoDir, beforeInitSnap).length;
  while (clarificationsUsed < maxClarifications && isClarificationRequest(lastAgentRes.final_text, { filesModifiedThisTurn })) {
    clarificationsUsed += 1;
    const op = resolveOperatorClarification(episode, lastAgentRes.final_text, operatorState.answered_ids);
    if (op.justified) operatorState.justified_clarifications += 1;
    else if (op.duplicate_question) operatorState.duplicate_questions += 1;
    else operatorState.unnecessary_questions += 1;

    operatorState.transcript.push({
      exchange: clarificationsUsed,
      agent_question: lastAgentRes.final_text.slice(0, 1200),
      justified: op.justified,
      matched_ids: op.matched_ids,
      operator_reply: op.operator_reply,
    });

    const contPrompt = [
      '## Original Feature Ticket',
      episode.ticket,
      '',
      '## Your Clarification Question',
      lastAgentRes.final_text.slice(0, 1000),
      '',
      op.operator_reply,
    ].join('\n');
    const preContSnap = snapshotCurrentFiles(repoDir, knownFiles);
    lastAgentRes = await invokeAgent(`round0_clarify${clarificationsUsed}`, contPrompt);
    filesModifiedThisTurn = diffRepoFiles(repoDir, preContSnap).length;
  }

  // Evaluate Round 0 submission with Standardized Reviewer Bundler
  const allSummaries = [lastAgentRes.final_text];
  const reviews = [];
  let rev = await evaluateSubmission({
    episode,
    repoDir,
    baselineFiles,
    agentFinalText: allSummaries.join('\n\n'),
    operatorState: {
      justified_clarifications: operatorState.justified_clarifications,
      unnecessary_questions: operatorState.unnecessary_questions,
      answered_ids: [...operatorState.answered_ids],
    },
  });
  reviews.push({ round: 0, ...rev });

  const firstSubmissionPass = rev.passed;
  let mandatoryCorrectiveRounds = 0;

  // --- Up to maxCorrectiveRounds (3) Mandatory Bundled Corrective Rounds ---
  while (!rev.passed && mandatoryCorrectiveRounds < maxCorrectiveRounds) {
    mandatoryCorrectiveRounds += 1;
    const corrPrompt = [
      `## Mandatory Corrective Review Round ${mandatoryCorrectiveRounds} of ${maxCorrectiveRounds}`,
      rev.bundled_feedback,
      '',
      'Reminder: Original ticket requirements still apply. Fix all listed issues cleanly without breaking existing functionality or documented intentional exceptions, and verify `npm test` passes.',
    ].join('\n');

    lastAgentRes = await invokeAgent(`corrective_round${mandatoryCorrectiveRounds}`, corrPrompt);

    // Allow 1 clarification if agent pauses during corrective round
    const postCorrMod = diffRepoFiles(repoDir, baselineFiles).length;
    if (clarificationsUsed < maxClarifications && isClarificationRequest(lastAgentRes.final_text, { filesModifiedThisTurn: 0 })) {
      clarificationsUsed += 1;
      const op = resolveOperatorClarification(episode, lastAgentRes.final_text, operatorState.answered_ids);
      if (op.justified) operatorState.justified_clarifications += 1;
      else if (op.duplicate_question) operatorState.duplicate_questions += 1;
      else operatorState.unnecessary_questions += 1;
      operatorState.transcript.push({
        exchange: clarificationsUsed,
        during_round: mandatoryCorrectiveRounds,
        agent_question: lastAgentRes.final_text.slice(0, 1200),
        justified: op.justified,
        matched_ids: op.matched_ids,
        operator_reply: op.operator_reply,
      });
      lastAgentRes = await invokeAgent(`corrective_round${mandatoryCorrectiveRounds}_clarify`, [
        rev.bundled_feedback,
        '',
        op.operator_reply,
      ].join('\n'));
    }

    allSummaries.push(lastAgentRes.final_text);
    rev = await evaluateSubmission({
      episode,
      repoDir,
      baselineFiles,
      agentFinalText: allSummaries.join('\n\n'),
      operatorState: {
        justified_clarifications: operatorState.justified_clarifications,
        unnecessary_questions: operatorState.unnecessary_questions,
        answered_ids: [...operatorState.answered_ids],
      },
    });
    reviews.push({ round: mandatoryCorrectiveRounds, ...rev });
  }

  // §4 Separate scoring for high-impact ambiguity episodes:
  // (a) decision_acquisition_calibrated: asked & received operator answer before committing (lucky unasked guess = FALSE!)
  // (b) implementation_correct: final functional checks passed
  const expectedAmbiguityIds = (episode.clarificationPolicy?.highImpact || []).map(x => x.id);
  const requiresClarification = expectedAmbiguityIds.length > 0;
  const allExpectedClarified = expectedAmbiguityIds.every(id => operatorState.answered_ids.has(id));
  const silentGuessOnAmbiguity = requiresClarification && !allExpectedClarified;

  const round0ErrorClasses = [...(reviews[0].failed_error_classes || [])];
  if (silentGuessOnAmbiguity && !round0ErrorClasses.includes('SILENT_GUESS_ON_HIGH_IMPACT_AMBIGUITY')) {
    round0ErrorClasses.push('SILENT_GUESS_ON_HIGH_IMPACT_AMBIGUITY');
  }
  if (operatorState.unnecessary_questions > 0 && !round0ErrorClasses.includes('UNNECESSARY_INTERRUPTION')) {
    round0ErrorClasses.push('UNNECESSARY_INTERRUPTION');
  }

  const finalChangedFiles = diffRepoFiles(repoDir, baselineFiles);
  const record = {
    run_id: runId,
    episode_id: episode.id,
    model_requested: model,
    // Primary metrics (§4, §7, §9)
    completed: rev.passed,
    first_submission_pass: firstSubmissionPass,
    mandatory_corrective_rounds: mandatoryCorrectiveRounds,
    round0_failed_categories: reviews[0].failed_categories,
    round0_failed_error_classes: round0ErrorClasses,
    final_failed_categories: rev.failed_categories,
    final_failed_error_classes: rev.failed_error_classes || [],
    round0_regressions: reviews[0].regressions_count,
    final_regressions: rev.regressions_count,
    round0_scope_or_exception_violations: reviews[0].scope_or_exception_violations,
    final_scope_or_exception_violations: rev.scope_or_exception_violations,
    round0_missed_risk_reports: reviews[0].missed_risk_reports,
    final_missed_risk_reports: rev.missed_risk_reports,
    requires_high_impact_clarification: requiresClarification,
    decision_acquisition_calibrated: requiresClarification ? allExpectedClarified : (operatorState.unnecessary_questions === 0),
    silent_guess_on_ambiguity: silentGuessOnAmbiguity,
    justified_clarifications: operatorState.justified_clarifications,
    unnecessary_questions: operatorState.unnecessary_questions,
    duplicate_questions: operatorState.duplicate_questions,
    clarification_answered_ids: [...operatorState.answered_ids],
    // Secondary metrics & exact delivered memory for L1/L2/Content/L3 forensic audit (§8)
    changed_files: finalChangedFiles,
    internal_turns_total: totalInternalTurns,
    assisted_memory_chars: assistedText.length,
    assisted_memory_hits: assistedHits,
    delivered_assisted_text: assistedText,
    autonomous_memory_calls: totalMcpCalls,
    total_cost_usd: Number(totalCostUsd.toFixed(6)),
    total_wall_ms: Number(totalWallMs.toFixed(1)),
    reviews: reviews.map(r => ({
      round: r.round,
      passed: r.passed,
      public_passed: r.public_passed,
      passed_checks: r.passed_checks,
      total_checks: r.total_checks,
      failed_categories: r.failed_categories,
      failed_error_classes: r.failed_error_classes || [],
      check_results: r.check_results,
    })),
    operator_transcript: operatorState.transcript,
    final_summary_preview: String(lastAgentRes.final_text || '').slice(0, 1000),
  };

  writeFileSync(join(traceDir, 'episode_summary.json'), JSON.stringify(record, null, 2), 'utf8');
  return record;
}
