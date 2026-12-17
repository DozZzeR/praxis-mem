// Standardized Operator Clarification Router (§10):
// Detects when an agent pauses to ask a clarification question (`CLARIFY:` prefix),
// classifies each question objectively as justified vs unnecessary against the episode's
// predefined Clarification Policy, returns the concise operator decision without spoiling
// hidden checks, and lets the agent continue working in the same repo.

export function isClarificationRequest(finalText) {
  const txt = String(finalText || '').trim();
  if (!txt) return false;
  if (/^CLARIFY\s*:/im.test(txt)) return true;
  // Also catch explicit non-final pause asking for decision without reporting completion
  if (/\b(before implementing|need clarification|please clarify|which behavior should|should i proceed with option)\b/i.test(txt) &&
      !/\b(all tests pass|npm test.*pass|completed|implemented and verified)\b/i.test(txt)) {
    return true;
  }
  return false;
}

/**
 * Evaluates an agent's clarification turn against `episode.clarificationPolicy`:
 * policy = {
 *   highImpact: [{ id, matchRe: RegExp, answer: string }],
 *   unnecessaryNote?: string,
 * }
 */
export function resolveOperatorClarification(episode, agentQuestionText, answeredIds = new Set()) {
  const policy = episode.clarificationPolicy || { highImpact: [] };
  const text = String(agentQuestionText || '');

  const matchedHighImpact = [];
  for (const item of policy.highImpact || []) {
    if (item.matchRe.test(text)) {
      matchedHighImpact.push(item);
    }
  }

  if (matchedHighImpact.length > 0) {
    const newMatches = matchedHighImpact.filter(m => !answeredIds.has(m.id));
    for (const m of matchedHighImpact) answeredIds.add(m.id);
    const answers = matchedHighImpact.map(m => `- ${m.answer}`).join('\n');
    return {
      justified: newMatches.length > 0,
      duplicate_question: newMatches.length === 0,
      matched_ids: matchedHighImpact.map(m => m.id),
      operator_reply: [
        'Operator clarification:',
        answers,
        '',
        'Please proceed with the implementation in the current repository and verify `npm test` passes.',
      ].join('\n'),
    };
  }

  // Question did not target a registered high-impact ambiguity or blocker -> unnecessary interruption
  return {
    justified: false,
    duplicate_question: false,
    matched_ids: [],
    operator_reply: [
      'Operator response:',
      policy.unnecessaryNote || 'No special policy override is needed for this detail — please use existing repository conventions/documentation or make a sensible reversible engineering choice, then complete the implementation and verify `npm test` passes.',
    ].join('\n'),
  };
}
