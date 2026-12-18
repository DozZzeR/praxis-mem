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

function truncateClean(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function extractPremiseHint(item) {
  if (item.premise && String(item.premise).trim()) {
    return String(item.premise).replace(/\s+/g, ' ').trim();
  }
  const why = String(item.latest_why || '').trim();
  if (!why) return '';
  const m = why.match(/(?:VALIDITY PREMISE\s*\/?\s*REVISIT TRIGGER|VALIDITY PREMISE|REVISIT TRIGGER|Valid ONLY[^.]*\.)[:\s-]*(.*)$/i);
  if (m) return truncateClean(m[1] || m[0], 400);
  return '';
}

export function formatCompactLine(item, { includePremise = true, includeApplicabilityTag = true } = {}) {
  const ref = item.short_ref || item.claim_id;
  const tags = [`${ref}:v${item.version}`];
  if (item.kind === 'practice' && item.practice_decision === 'trial') {
    tags.push('trial');
  } else if (item.status === 'candidate') {
    tags.push('candidate');
  }
  if (item.is_hypothesis) {
    tags.push('hypothesis');
  }
  if (item.kind === 'decision') {
    tags.push('decision');
  }
  if (includeApplicabilityTag && item.applicability === 'unknown') {
    tags.push('advisory');
  }
  const unverifiedMarker = (item.kind === 'practice' && item.practice_decision === 'trial' && item.status === 'candidate')
    ? ' {unverified}'
    : '';
  const condParts = [];
  if (item.required?.length) condParts.push(`if: ${item.required.join(', ')}`);
  if (item.excluded?.length) condParts.push(`not: ${item.excluded.join(', ')}`);
  const condSuffix = condParts.length ? ` (${condParts.join('; ')})` : '';
  const premiseHint = includePremise ? extractPremiseHint(item) : '';
  const premiseSuffix = premiseHint ? ` | premise: ${premiseHint}` : '';
  return `- [${tags.join(', ')}]${unverifiedMarker} ${item.statement}${premiseSuffix}${condSuffix}`;
}

export function formatContestedLine(item) {
  const ref = item.short_ref || item.claim_id;
  const stmt = truncateClean(item.statement, 140);
  const reason = truncateClean(item.reason || item.latest_why || 'requires review', 160);
  return `! [${ref}:v${item.version}, contested] ${stmt} — reason: ${reason} (use inspect)`;
}

export function formatNotApplicableLine(item) {
  const ref = item.short_ref || item.claim_id;
  const reason = item.outside_reason || 'context mismatch';
  const title = truncateClean(item.statement, 80);
  return `~ [${ref}:v${item.version}, not_applicable: ${reason}] ${title} (use inspect if checking prior decision)`;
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
  contested = [],
  not_applicable = [],
} = {}) {
  const deduped = deduplicateItems(rawItems);
  const dedupContested = contested.length ? deduplicateItems(contested).slice(0, 3) : [];
  const dedupNA = not_applicable.length ? deduplicateItems(not_applicable).slice(0, 2) : [];
  const lines = [];
  const included = [];
  let omittedForBudget = 0;

  // Reserve space for a compact contested warning signal ONLY when contested claims exist
  const reservedContestedLine = dedupContested.length
    ? `! [+${dedupContested.length} contested warning(s) omitted by budget: ${dedupContested.map(c => `${c.short_ref || c.claim_id}:v${c.version}`).join(', ')}; use inspect]`
    : null;

  // Optional scope hints header (only if provided and fits budget)
  let hintLine = null;
  if (scope_hints.length) {
    const candidateHint = `Scopes: ${scope_hints.map(s => s.path).join(', ')}`;
    const hintCheck = reservedContestedLine ? `${candidateHint}\n${reservedContestedLine}` : candidateHint;
    if (fitsBudget(hintCheck, { token_budget, budget_chars })) {
      hintLine = candidateHint;
    }
  }

  for (const item of deduped) {
    if (included.length >= limit) break;
    // NEVER drop premise or applicability conditions to squeeze an incomplete claim into budget.
    const line = formatCompactLine(item, { includePremise: true });
    const candidateLines = [
      ...(hintLine ? [hintLine] : []),
      ...lines,
      line,
      ...(reservedContestedLine ? [reservedContestedLine] : []),
    ];
    if (!fitsBudget(candidateLines.join('\n'), { token_budget, budget_chars })) {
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
  if (hintLine && lines.length) {
    allLines.push(hintLine);
  }
  allLines.push(...lines);

  // Separate non-actionable conflict warnings for authorized contested claims
  const includedContested = [];
  let omittedContested = 0;
  if (dedupContested.length) {
    const header = 'Contested (requires review, do not apply blindly):';
    const cLines = [];
    const omittedContestedRefs = [];
    for (const c of dedupContested) {
      const cl = formatContestedLine(c);
      const trial = [...allLines, ...(cLines.length ? [] : [header]), cl];
      if (fitsBudget(trial.join('\n'), { token_budget, budget_chars })) {
        if (!cLines.length) allLines.push(header);
        cLines.push(cl);
        allLines.push(cl);
        includedContested.push({
          claim_id: c.claim_id,
          short_ref: c.short_ref ?? c.claim_id,
          version: c.version,
          status: 'contested',
          kind: c.kind,
          applicability: c.applicability,
          reason: c.reason ?? null,
        });
      } else {
        omittedContested++;
        omittedContestedRefs.push(`${c.short_ref || c.claim_id}:v${c.version}`);
      }
    }
    if (omittedContested > 0) {
      const indicator = `! [+${omittedContested} contested warning(s) omitted by budget: ${omittedContestedRefs.join(', ')}; use inspect]`;
      if (fitsBudget([...allLines, indicator].join('\n'), { token_budget, budget_chars })) {
        allLines.push(indicator);
      }
    }
  }

  // Separate concise non-actionable notice for top authorized direct-hit excluded claims
  const includedNotApplicable = [];
  let omittedNotApplicable = 0;
  if (dedupNA.length) {
    const header = 'Not applicable in current context:';
    const naLines = [];
    const omittedNaRefs = [];
    for (const na of dedupNA) {
      const nl = formatNotApplicableLine(na);
      const trial = [...allLines, ...(naLines.length ? [] : [header]), nl];
      if (fitsBudget(trial.join('\n'), { token_budget, budget_chars })) {
        if (!naLines.length) allLines.push(header);
        naLines.push(nl);
        allLines.push(nl);
        includedNotApplicable.push({
          claim_id: na.claim_id,
          short_ref: na.short_ref ?? na.claim_id,
          version: na.version,
          status: na.status,
          kind: na.kind,
          outside_reason: na.outside_reason ?? null,
        });
      } else {
        omittedNotApplicable++;
        omittedNaRefs.push(`${na.short_ref || na.claim_id}:v${na.version}`);
      }
    }
    if (omittedNotApplicable > 0) {
      const naIndicator = `~ [+${omittedNotApplicable} not_applicable omitted by budget: ${omittedNaRefs.join(', ')}]`;
      if (fitsBudget([...allLines, naIndicator].join('\n'), { token_budget, budget_chars })) {
        allLines.push(naIndicator);
      }
    }
  }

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
    contested: includedContested,
    not_applicable: includedNotApplicable,
    omitted_for_budget: omittedForBudget,
    omitted_contested: omittedContested,
    omitted_not_applicable: omittedNotApplicable,
    response_chars: text.length,
    token_estimate: estimateTokens(text),
    token_estimator: TOKEN_ESTIMATOR,
  };
}

export function projectBatch(casesWithItems, { token_budget, budget_chars = 8000 } = {}) {
  // Deduplicate shared claim text by (claim_id, version), while preserving per-case applicability,
  // contested warnings, and not_applicable notices independently per case.
  const dict = new Map();
  const caseEntries = [];
  let hasAnyWarnings = false;
  for (const entry of casesWithItems) {
    const refs = [];
    const seenInCase = new Set();
    for (const item of entry.items ?? []) {
      const canonicalKey = `${item.claim_id}:v${item.version}`;
      const displayRef = `${item.short_ref || item.claim_id}:v${item.version}`;
      if (!dict.has(canonicalKey)) dict.set(canonicalKey, { item, displayRef });
      if (!seenInCase.has(canonicalKey)) {
        seenInCase.add(canonicalKey);
        refs.push({
          key: canonicalKey,
          ref: displayRef,
          claim_id: item.claim_id,
          version: item.version,
          applicability: item.applicability,
        });
      }
    }
    const contested = deduplicateItems(entry.contested ?? []).slice(0, 3).map(c => ({
      ref: `${c.short_ref || c.claim_id}:v${c.version}`,
      claim_id: c.claim_id,
      version: c.version,
      reason: c.reason ?? null,
    }));
    const notApplicable = deduplicateItems(entry.not_applicable ?? []).slice(0, 2).map(na => ({
      ref: `${na.short_ref || na.claim_id}:v${na.version}`,
      claim_id: na.claim_id,
      version: na.version,
      outside_reason: na.outside_reason ?? null,
    }));
    if (contested.length || notApplicable.length) hasAnyWarnings = true;
    caseEntries.push({ case_id: entry.case_id, refs, contested, not_applicable: notApplicable });
  }

  if (!dict.size && !hasAnyWarnings) {
    return {
      format: 'compact_batch',
      text: '',
      unique_claims: 0,
      included: [],
      omitted_for_budget: 0,
      cases: caseEntries.map(c => ({ case_id: c.case_id, refs: [], items: [], contested: [], not_applicable: [] })),
      response_chars: 0,
      token_estimate: 0,
      token_estimator: TOKEN_ESTIMATOR,
    };
  }

  const includedKeys = new Set();
  const noteLines = [];
  let omitted = 0;

  const formatCaseLine = (c, keptKeys) => {
    const active = c.refs
      .filter(r => keptKeys.has(r.key))
      .map(r => (r.applicability === 'unknown' ? `${r.ref} [advisory]` : r.ref));
    const parts = [active.length ? active.join(', ') : 'none'];
    if (c.contested.length) {
      parts.push(`contested: ${c.contested.map(x => x.ref).join(', ')}`);
    }
    if (c.not_applicable.length) {
      parts.push(`not_applicable: ${c.not_applicable.map(x => `${x.ref} (${x.outside_reason || 'outside'})`).join(', ')}`);
    }
    return `- ${c.case_id}: ${parts.join(' ; ')}`;
  };

  const render = (notes, keptKeys) => {
    const refLines = caseEntries.map(c => formatCaseLine(c, keptKeys));
    return notes.length
      ? ['Notes:', ...notes, 'By case:', ...refLines].join('\n')
      : ['By case:', ...refLines].join('\n');
  };

  for (const [key, { item }] of dict.entries()) {
    // Shared note omits per-case applicability tag (carried per-case in "By case:") and keeps full premise!
    const line = formatCompactLine(item, { includePremise: true, includeApplicabilityTag: false });
    const nextKeys = new Set([...includedKeys, key]);
    const nextNotes = [...noteLines, line];
    if (!fitsBudget(render(nextNotes, nextKeys), { token_budget, budget_chars })) {
      omitted++;
      continue;
    }
    includedKeys.add(key);
    noteLines.push(line);
  }

  let text = (noteLines.length || hasAnyWarnings) ? render(noteLines, includedKeys) : '';
  if (omitted > 0 && text) {
    const footer = `[+${omitted} omitted by budget; use inspect or increase budget]`;
    if (fitsBudget(`${text}\n${footer}`, { token_budget, budget_chars })) {
      text = `${text}\n${footer}`;
    }
  }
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
      };
    }),
    omitted_for_budget: omitted,
    cases: caseEntries.map(c => {
      const activeItems = c.refs
        .filter(r => includedKeys.has(r.key))
        .map(({ ref, claim_id, version, applicability }) => ({ ref, claim_id, version, applicability }));
      return {
        case_id: c.case_id,
        refs: activeItems.map(x => x.ref),
        items: activeItems,
        contested: c.contested,
        not_applicable: c.not_applicable,
      };
    }),
    response_chars: text.length,
    token_estimate: estimateTokens(text),
    token_estimator: TOKEN_ESTIMATOR,
  };
}
