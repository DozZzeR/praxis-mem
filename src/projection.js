export const TOKEN_ESTIMATOR = 'conservative_char_heuristic';

export function estimateTokens(text) {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 3.5 + nonAscii / 1.8);
}

export function formatCompactLine(item) {
  const ref = item.short_ref || item.claim_id;
  const tags = [`${ref}:v${item.version}`];
  if (item.kind === 'practice' && item.practice_decision === 'trial') {
    tags.push('trial');
  } else if (item.status === 'candidate') {
    tags.push('candidate');
  }
  if (item.applicability === 'unknown') {
    tags.push('advisory');
  }
  const condParts = [];
  if (item.required?.length) condParts.push(`if: ${item.required.join(', ')}`);
  if (item.excluded?.length) condParts.push(`not: ${item.excluded.join(', ')}`);
  const condSuffix = condParts.length ? ` (${condParts.join('; ')})` : '';
  return `- [${tags.join(', ')}] ${item.statement}${condSuffix}`;
}

export function deduplicateItems(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = `${item.claim_id}:${item.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function fitsBudget(text, { token_budget, budget_chars }) {
  if (budget_chars !== undefined && text.length > budget_chars) return false;
  if (token_budget !== undefined && estimateTokens(text) > token_budget) return false;
  return true;
}

export function projectCompact(rawItems, {
  token_budget,
  budget_chars = 4000,
  limit = 20,
  scope_hints = [],
} = {}) {
  const deduped = deduplicateItems(rawItems);
  const lines = [];
  const included = [];
  let omittedForBudget = 0;

  // Optional scope hints header (only if provided and fits budget)
  let hintLine = null;
  if (scope_hints.length) {
    const candidateHint = `Scopes: ${scope_hints.map(s => s.path).join(', ')}`;
    if (fitsBudget(candidateHint, { token_budget, budget_chars })) {
      hintLine = candidateHint;
    }
  }

  for (const item of deduped) {
    if (included.length >= limit) break;
    const line = formatCompactLine(item);
    const candidateLines = hintLine ? [hintLine, ...lines, line] : [...lines, line];
    const candidateText = candidateLines.join('\n');
    if (!fitsBudget(candidateText, { token_budget, budget_chars })) {
      omittedForBudget++;
      continue;
    }
    lines.push(line);
    included.push({
      claim_id: item.claim_id,
      short_ref: item.short_ref ?? item.claim_id,
      version: item.version,
      status: item.status,
      kind: item.kind,
      applicability: item.applicability,
      practice_decision: item.practice_decision ?? null,
    });
  }

  const allLines = [];
  if (hintLine && (lines.length || scope_hints.length)) {
    // Only include scope hints when either claims matched or caller explicitly asked for hints
    if (lines.length) allLines.push(hintLine);
  }
  allLines.push(...lines);

  if (omittedForBudget > 0) {
    const footer = `[+${omittedForBudget} omitted by budget; use inspect or increase budget]`;
    const withFooter = [...allLines, footer].join('\n');
    if (fitsBudget(withFooter, { token_budget, budget_chars })) {
      allLines.push(footer);
    }
  }

  const text = allLines.join('\n');
  return {
    format: 'compact',
    text,
    included,
    omitted_for_budget: omittedForBudget,
    response_chars: text.length,
    token_estimate: estimateTokens(text),
    token_estimator: TOKEN_ESTIMATOR,
  };
}

export function projectBatch(casesWithItems, { token_budget, budget_chars = 8000 } = {}) {
  // Deduplicate all claims across batch cases by (claim_id, version) using compact short refs
  const dict = new Map();
  const caseRefs = [];
  for (const entry of casesWithItems) {
    const refs = [];
    const seenInCase = new Set();
    for (const item of entry.items ?? []) {
      const canonicalKey = `${item.claim_id}:v${item.version}`;
      const displayRef = `${item.short_ref || item.claim_id}:v${item.version}`;
      if (!dict.has(canonicalKey)) dict.set(canonicalKey, { item, displayRef });
      if (!seenInCase.has(canonicalKey)) {
        seenInCase.add(canonicalKey);
        refs.push(canonicalKey);
      }
    }
    caseRefs.push({ case_id: entry.case_id, refs });
  }

  if (!dict.size) {
    return {
      format: 'compact_batch',
      text: '',
      unique_claims: 0,
      included: [],
      omitted_for_budget: 0,
      cases: caseRefs.map(c => ({ case_id: c.case_id, refs: [] })),
      response_chars: 0,
      token_estimate: 0,
      token_estimator: TOKEN_ESTIMATOR,
    };
  }

  const includedKeys = new Set();
  const noteLines = [];
  let omitted = 0;

  const render = (notes, keptKeys) => {
    const refLines = caseRefs.map(c => {
      const active = c.refs.filter(k => keptKeys.has(k)).map(k => dict.get(k).displayRef);
      return `- ${c.case_id}: ${active.length ? active.join(', ') : 'none'}`;
    });
    return ['Notes:', ...notes, 'By case:', ...refLines].join('\n');
  };

  for (const [key, { item }] of dict.entries()) {
    const line = formatCompactLine(item);
    const nextKeys = new Set([...includedKeys, key]);
    const nextNotes = [...noteLines, line];
    if (!fitsBudget(render(nextNotes, nextKeys), { token_budget, budget_chars })) {
      omitted++;
      continue;
    }
    includedKeys.add(key);
    noteLines.push(line);
  }

  const text = noteLines.length ? render(noteLines, includedKeys) : '';
  return {
    format: 'compact_batch',
    text,
    unique_claims: dict.size,
    included: [...includedKeys].map(k => {
      const { item, displayRef } = dict.get(k);
      return {
        claim_id: item.claim_id,
        short_ref: item.short_ref ?? item.claim_id,
        ref: displayRef,
        version: item.version,
        status: item.status,
        applicability: item.applicability,
      };
    }),
    omitted_for_budget: omitted,
    cases: caseRefs.map(c => ({
      case_id: c.case_id,
      refs: c.refs.filter(k => includedKeys.has(k)).map(k => dict.get(k).displayRef),
    })),
    response_chars: text.length,
    token_estimate: estimateTokens(text),
    token_estimator: TOKEN_ESTIMATOR,
  };
}
