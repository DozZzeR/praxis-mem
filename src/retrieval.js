import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { applicability } from './evidence.js';
import { buildFtsQuery, extractTokens } from './topics.js';
import { TOKEN_ESTIMATOR, estimateTokens, projectCompact } from './projection.js';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'when', 'what', 'how', 'are', 'was', 'were',
  'not', 'but', 'can', 'use', 'using', 'into', 'about', 'only', 'also', 'some', 'more', 'than', 'then',
  'как', 'для', 'что', 'это', 'при', 'или', 'если', 'без', 'под', 'над', 'про', 'все', 'его', 'она', 'они', 'еще',
]);

export function significantTokens(text) {
  return extractTokens(text).filter(t => t.length >= 2 && !STOPWORDS.has(t));
}

export class HybridRetriever {
  constructor(store, provider = null, config = {}) {
    this.store = store;
    this.provider = provider;
    this.config = {
      rrfK: config.rrfK ?? 60,
      scopeTopK: config.scopeTopK ?? 4,
      channelTopK: config.channelTopK ?? 30,
      scopedClaimCap: config.scopedClaimCap ?? 25,
      topicBoost: config.topicBoost ?? 0,
      useLexicalClaims: config.useLexicalClaims ?? true,
      useSemanticClaims: config.useSemanticClaims ?? true,
      useScopeRouting: config.useScopeRouting ?? true,
      useDirectGlobalFallback: config.useDirectGlobalFallback ?? true,
      useBm25Lexical: config.useBm25Lexical ?? true,
    };
  }

  _buildDeterministicFilterSql({
    agentId = null,
    present = [],
    absent = [],
    allowedScopeIds = null,
    statusMode = 'active', // 'active' | 'contested' | 'active_and_contested'
    applicabilityMode = 'exclude_outside', // 'exclude_outside' | 'only_outside' | 'all'
  } = {}) {
    const clauses = [];
    const params = [];

    if (this.store.sharingMode !== 'shared') {
      clauses.push('(o.agent IS NULL OR o.agent = ?)');
      params.push(agentId ?? null);
    }

    if (statusMode === 'contested') {
      clauses.push("v.status = 'contested'");
    } else if (statusMode === 'active_and_contested') {
      clauses.push("v.status IN ('candidate','supported','adopted','contested')");
    } else {
      clauses.push("v.status IN ('candidate','supported','adopted')");
    }

    // Never let paused or retired practices consume pre-LIMIT slots
    clauses.push(
      "(json_extract(v.body,'$.kind') != 'practice' OR COALESCE(pc.decision, CASE WHEN v.status='adopted' THEN 'adopted' ELSE 'trial' END) NOT IN ('paused','retired'))",
    );

    if (allowedScopeIds?.length) {
      clauses.push(`EXISTS (SELECT 1 FROM claim_topics ct WHERE ct.claim_id=v.id AND ct.scope_id IN (${allowedScopeIds.map(() => '?').join(',')}))`);
      params.push(...allowedScopeIds);
    }

    const outsideParts = [];
    const outsideParams = [];
    if (absent?.length) {
      outsideParts.push(`EXISTS (SELECT 1 FROM json_each(v.body, '$.required') WHERE value IN (${absent.map(() => '?').join(',')}))`);
      outsideParams.push(...absent);
    }
    if (present?.length) {
      outsideParts.push(`EXISTS (SELECT 1 FROM json_each(v.body, '$.excluded') WHERE value IN (${present.map(() => '?').join(',')}))`);
      outsideParams.push(...present);
    }

    if (applicabilityMode === 'only_outside') {
      if (!outsideParts.length) return { impossible: true, sql: '', params: [] };
      clauses.push(`(${outsideParts.join(' OR ')})`);
      params.push(...outsideParams);
    } else if (applicabilityMode === 'exclude_outside' && outsideParts.length) {
      clauses.push(`NOT (${outsideParts.join(' OR ')})`);
      params.push(...outsideParams);
    }

    return {
      impossible: false,
      sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  _runLexicalQuery(match, filterSpec, limit, channel = 'fts_claim') {
    if (filterSpec.impossible || limit <= 0) return [];
    const rows = this.store.db.prepare(`
      SELECT v.id, v.rev, bm25(claim_search) AS bm25_rank
      FROM claim_search s
      JOIN current_claim v ON v.id = s.id AND v.rev = s.rev
      LEFT JOIN practice_owner o ON o.id = v.id
      LEFT JOIN practice_choice pc ON pc.id = v.id AND pc.rev = v.rev
      WHERE claim_search MATCH ?${filterSpec.sql}
      ORDER BY bm25_rank ASC, v.id ASC
      LIMIT ?
    `).all(match, ...filterSpec.params, limit);
    return rows.map((r, i) => ({
      id: r.id,
      revision: r.rev,
      rank: i + 1,
      score: Number((-r.bm25_rank).toFixed(4)),
      channel,
    }));
  }

  _lexicalClaimSearch(query, { allowedScopeIds = null, limit = 30, agentId = null, present = [], absent = [] } = {}) {
    const terms = significantTokens(query);
    if (!terms.length) return { active: [], contested: [], outside: [] };
    const match = buildFtsQuery(terms.join(' '), { prefix: false });
    if (!match) return { active: [], contested: [], outside: [] };

    const activeFilter = this._buildDeterministicFilterSql({
      agentId, present, absent, allowedScopeIds,
      statusMode: 'active',
      applicabilityMode: 'exclude_outside',
    });
    const contestedFilter = this._buildDeterministicFilterSql({
      agentId, present, absent, allowedScopeIds,
      statusMode: 'contested',
      applicabilityMode: 'exclude_outside',
    });
    const outsideFilter = this._buildDeterministicFilterSql({
      agentId, present, absent, allowedScopeIds,
      statusMode: 'active',
      applicabilityMode: 'only_outside',
    });

    const active = this._runLexicalQuery(match, activeFilter, limit, 'fts_claim');
    const contested = this._runLexicalQuery(match, contestedFilter, 6, 'fts_claim');
    const outside = this._runLexicalQuery(match, outsideFilter, 4, 'fts_claim');
    return { active, contested, outside };
  }

  _gatherClaimsFromScopes(scopeIds, { allowedScopeIds = null, limit = 25, agentId = null, present = [], absent = [], explicitBrowse = false } = {}) {
    if (!scopeIds.length) return [];
    let targetIds = this.store.topics.getDescendantIds(scopeIds);
    if (allowedScopeIds) {
      const allowedSet = new Set(allowedScopeIds);
      targetIds = targetIds.filter(id => allowedSet.has(id));
    }
    if (!targetIds.length) return [];
    const placeholders = targetIds.map(() => '?').join(',');
    const filterSpec = this._buildDeterministicFilterSql({
      agentId,
      present,
      absent,
      allowedScopeIds: null,
      statusMode: explicitBrowse ? 'active_and_contested' : 'active',
      applicabilityMode: 'exclude_outside',
    });
    if (filterSpec.impossible) return [];
    const rows = this.store.db.prepare(`
      SELECT DISTINCT v.id, v.rev, v.status
      FROM claim_topics ct
      JOIN current_claim v ON v.id = ct.claim_id
      LEFT JOIN practice_owner o ON o.id = v.id
      LEFT JOIN practice_choice pc ON pc.id = v.id AND pc.rev = v.rev
      WHERE ct.scope_id IN (${placeholders})${filterSpec.sql}
      ORDER BY CASE v.status WHEN 'supported' THEN 0 WHEN 'adopted' THEN 1 WHEN 'candidate' THEN 2 ELSE 3 END, v.id ASC
      LIMIT ?
    `).all(...targetIds, ...filterSpec.params, limit);
    return rows.map((r, i) => ({
      id: r.id,
      revision: r.rev,
      rank: i + 1,
      channel: 'scope_gather',
    }));
  }

  async searchScopes({ query, limit = 10, agent_id = null } = {}, overrides = {}) {
    const cfg = { ...this.config, ...overrides };
    const cleanTerms = significantTokens(query);
    const ftsQuery = cleanTerms.join(' ');
    const ftsRes = ftsQuery ? this.store.topics.searchScopes({ query: ftsQuery, limit, agent_id }).items : [];
    const fused = new Map();
    const addScore = (scopeId, channel, rank, score) => {
      const entry = fused.get(scopeId) || { id: scopeId, rrf: 0, channels: [] };
      entry.rrf += 1 / (cfg.rrfK + rank);
      entry.channels.push({ channel, rank, score });
      fused.set(scopeId, entry);
    };
    for (const item of ftsRes) addScore(item.id, 'fts_scope', item.rank, item.score);

    let degraded = false;
    let semanticError = null;
    if (this.provider && cfg.useSemanticClaims) {
      const sem = await this.provider.search(query, { kind: 'scope', limit });
      if (sem.degraded) {
        degraded = true;
        semanticError = sem.error || 'provider_degraded';
      } else {
        const { valid } = this.store.indexSync.validateHits(sem.hits);
        valid.forEach((h, idx) => addScore(h.id, 'semantic_scope', idx + 1, h.score));
      }
    }

    const ranked = [...fused.values()].sort((a, b) => b.rrf - a.rrf || a.id.localeCompare(b.id)).slice(0, limit);
    const items = ranked.map((r, idx) => {
      const desc = this.store.topics.describeScope({ scope_id: r.id, include_children: false, include_summary: false, agent_id });
      return {
        id: desc.id,
        path: desc.path,
        display_name: desc.display_name,
        description: desc.description,
        aliases: desc.aliases,
        claim_count: desc.claim_count,
        rank: idx + 1,
        score: Number(r.rrf.toFixed(6)),
        provider: r.channels.map(c => c.channel).join('+'),
      };
    });
    return { items, degraded, semantic_error: semanticError };
  }

  async recall(input, overrides = {}) {
    const cfg = { ...this.config, ...overrides };
    const {
      agent_id = null,
      query = '',
      present = [],
      absent = [],
      topic_ids,
      topic_hints,
      include_descendants = true,
      format = 'full',
      token_budget,
      include_scope_hints = false,
      offset = 0,
      limit = 5,
      budget_chars = 4000,
    } = input;

    const tStart = performance.now();
    // 1. Validate explicit hard filter & soft hint scope IDs against SQLite
    const allowedScopeIds = this.store.topics.resolveFilterScopeIds(topic_ids, include_descendants);
    const allowedScopeSet = allowedScopeIds ? new Set(allowedScopeIds) : null;
    const explicitHintScopeIds = topic_hints?.length
      ? this.store.topics.resolveSoftScopeIds(topic_hints, include_descendants)
      : [];
    const hasQuery = Boolean(String(query || '').trim());
    const explicitBrowse = !hasQuery && Boolean(allowedScopeIds?.length);
    if (!hasQuery && !explicitBrowse) {
      throw Error('missing_query_or_topic_ids');
    }

    // 2. Scope discovery (lexical + optional semantic) — skipped on explicit hard filter
    const tScopeStart = performance.now();
    let discoveredScopes = [];
    let degraded = false;
    let semanticError = null;
    if (cfg.useScopeRouting && !allowedScopeIds && hasQuery) {
      const scopeSearch = await this.searchScopes({ query, limit: cfg.scopeTopK, agent_id }, cfg);
      discoveredScopes = scopeSearch.items;
      if (scopeSearch.degraded) {
        degraded = true;
        semanticError = scopeSearch.semantic_error;
      }
    }
    const tScopeEnd = performance.now();

    // 3. Direct lexical claim channel (pre-LIMIT deterministic filtering separates active, contested, and diagnostic outside hits)
    const tLexStart = performance.now();
    const lexicalBundles = (hasQuery && cfg.useLexicalClaims && (cfg.useDirectGlobalFallback || allowedScopeIds))
      ? this._lexicalClaimSearch(query, { allowedScopeIds, limit: cfg.channelTopK, agentId: agent_id, present, absent })
      : { active: [], contested: [], outside: [] };
    const lexicalHits = [...lexicalBundles.active, ...lexicalBundles.contested, ...lexicalBundles.outside];
    const tLexEnd = performance.now();

    // 4. Direct semantic claim channel (skipped on query-less topic browse)
    const tSemStart = performance.now();
    let semanticHits = [];
    let semanticRawCount = 0;
    let staleRejected = [];
    if (hasQuery && this.provider && cfg.useSemanticClaims && (cfg.useDirectGlobalFallback || allowedScopeIds)) {
      const sem = await this.provider.search(query, { kind: 'claim', limit: cfg.channelTopK });
      if (sem.degraded) {
        degraded = true;
        semanticError = sem.error || semanticError;
      } else {
        semanticRawCount = Array.isArray(sem.hits) ? sem.hits.length : 0;
        const validated = this.store.indexSync.validateHits(sem.hits);
        staleRejected = validated.rejected;
        semanticHits = validated.valid.map((h, i) => ({
          id: h.id,
          revision: h.revision,
          rank: i + 1,
          score: h.score,
          channel: 'semantic_claim',
        }));
      }
    }
    const tSemEnd = performance.now();

    // 5. Gather claim candidates from likely/hinted scopes (and explicit topic_ids ONLY on query-less browse)
    const tGatherStart = performance.now();
    const routedScopeSeeds = explicitBrowse
      ? [...(allowedScopeIds ? topic_ids : [])]
      : [
        ...explicitHintScopeIds,
        ...discoveredScopes.map(s => s.id),
      ];
    const routedScopeExpanded = routedScopeSeeds.length
      ? new Set(this.store.topics.getDescendantIds(routedScopeSeeds))
      : new Set();

    let scopedGathered = [];
    let gatherCap = cfg.scopedClaimCap;
    if ((cfg.useScopeRouting || explicitBrowse) && routedScopeSeeds.length) {
      gatherCap = explicitBrowse ? Math.max(cfg.scopedClaimCap, offset + limit + 25) : cfg.scopedClaimCap;
      scopedGathered = this._gatherClaimsFromScopes(routedScopeSeeds, {
        allowedScopeIds,
        limit: gatherCap,
        agentId: agent_id,
        present,
        absent,
        explicitBrowse,
      });
    }
    const tGatherEnd = performance.now();

    // 6. Combine candidates by stable claim_id using RRF (transparent, scale-independent)
    const candidateScores = new Map(); // claim_id -> { rrf, channels, topicMatched }
    const addCandidate = (claimId, channel, rank, weight = 1.0) => {
      const entry = candidateScores.get(claimId) || { rrf: 0, channels: [], topicMatched: false };
      entry.rrf += weight * (1 / (cfg.rrfK + rank));
      entry.channels.push({ channel, rank });
      candidateScores.set(claimId, entry);
    };

    for (const h of lexicalHits) addCandidate(h.id, h.channel, h.rank, 1.0);
    for (const h of semanticHits) addCandidate(h.id, h.channel, h.rank, 1.0);
    for (const h of scopedGathered) addCandidate(h.id, h.channel, h.rank, 0.65);

    // 7. Hard filter against SQLite authority (status, ownership, practice lifecycle, applicability, hard topic_ids)
    const tFilterStart = performance.now();
    const surviving = [];
    const unconstrainedScopeFallback = [];
    const contestedList = [];
    const notApplicableList = [];
    const excluded = staleRejected.map(r => ({ claim_id: r.id, version: r.revision, reason: `semantic_${r.reason}` }));

    const stmtClaim = this.store.db.prepare('SELECT * FROM current_claim WHERE id=?');
    const stmtOwner = this.store.db.prepare('SELECT agent FROM practice_owner WHERE id=?');
    const stmtTopics = this.store.db.prepare('SELECT scope_id FROM claim_topics WHERE claim_id=?');

    for (const [claimId, meta] of candidateScores.entries()) {
      const row = stmtClaim.get(claimId);
      if (!row) {
        excluded.push({ claim_id: claimId, version: null, reason: 'missing_in_sqlite' });
        continue;
      }
      if (!['candidate', 'supported', 'adopted', 'contested'].includes(row.status)) {
        excluded.push({ claim_id: row.id, version: row.rev, reason: `inactive_status:${row.status}` });
        continue;
      }
      const body = JSON.parse(row.body);
      // ACL & Ownership MUST run BEFORE any contested or not_applicable collection (zero private leaks!)
      // In isolated mode, ownership in practice_owner governs visibility regardless of current body.kind.
      if (this.store.sharingMode !== 'shared') {
        const owner = stmtOwner.get(row.id);
        if (owner && owner.agent !== (agent_id ?? null)) {
          excluded.push({ claim_id: row.id, version: row.rev, reason: 'agent_owner_mismatch' });
          continue;
        }
      }
      const decision = body.kind === 'practice' ? this.store.practiceChoice(row.id, row.rev) : null;
      if (decision === 'paused' || decision === 'retired') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'inactive_practice' });
        continue;
      }
      const claimScopeIds = stmtTopics.all(row.id).map(r => r.scope_id);
      // Enforce explicit topic_ids hard filter strictly (semantic channel cannot bypass!)
      if (allowedScopeSet && !claimScopeIds.some(sid => allowedScopeSet.has(sid))) {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'outside_explicit_topic_filter' });
        continue;
      }
      const hasDirectHit = meta.channels.some(c => c.channel !== 'scope_gather');
      const fit = applicability(body, { present, absent });
      const hasConstraints = Boolean((body.required && body.required.length > 0) || (body.excluded && body.excluded.length > 0));
      const confirmedApplicable = fit === 'applicable' && hasConstraints;
      if (fit === 'outside') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'outside_applicability' });
        if (!explicitBrowse && hasDirectHit && row.status !== 'contested') {
          notApplicableList.push({
            claim_id: row.id,
            short_ref: this.store.shortRef(row.id),
            version: row.rev,
            status: row.status,
            ...body,
            outside_reason: this.store._outsideReason(body, { present, absent }),
            score: Number(meta.rrf.toFixed(6)),
          });
        }
        continue;
      }
      // Candidates discovered ONLY via broad auto scope gathering (no direct lexical/semantic hit)
      // must have confirmed applicability unless acting as zero-hit vocabulary-mismatch fallback.
      if (!explicitBrowse && !hasDirectHit && fit !== 'applicable') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'scope_only_unknown_applicability' });
        continue;
      }

      const epMeta = this.store._claimEpistemicMeta(row.id, row.rev, row.status);
      if (row.status === 'contested') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'inactive_status:contested' });
        contestedList.push({
          claim_id: row.id,
          short_ref: this.store.shortRef(row.id),
          version: row.rev,
          status: 'contested',
          reason: row.reason,
          latest_why: epMeta.latest_why,
          ...body,
          applicability: fit,
          confirmed_applicable: confirmedApplicable,
          has_direct_hit: hasDirectHit,
          score: Number(meta.rrf.toFixed(6)),
        });
        continue;
      }

      const topicMatch = routedScopeExpanded.size > 0 && claimScopeIds.some(sid => routedScopeExpanded.has(sid));
      const statusWeight = row.status === 'supported' ? 2 : row.status === 'adopted' ? 1 : 0;
      const epistemicDelta = row.status === 'supported'
        ? 0.004
        : row.status === 'adopted'
          ? 0.002
          : epMeta.has_verified_origin
            ? 0.001
            : epMeta.is_hypothesis
              ? -0.002
              : 0;
      // Bounded applicability bonus ONLY when meaningful constraints (required/excluded) are explicitly satisfied;
      // empty predicates (req=[], excl=[]) never gain a vacuous-truth boost over direct-hit unknown claims.
      const applicabilityBonus = confirmedApplicable ? 0.0015 : 0;
      const finalScore = explicitBrowse
        ? statusWeight
        : Number((meta.rrf + (topicMatch ? cfg.topicBoost : 0) + epistemicDelta + applicabilityBonus).toFixed(6));
      const candidateItem = {
        claim_id: row.id,
        short_ref: this.store.shortRef(row.id),
        version: row.rev,
        status: row.status,
        ...body,
        ...epMeta,
        applicability: fit,
        confirmed_applicable: confirmedApplicable,
        has_direct_hit: hasDirectHit,
        practice_decision: decision,
        score: finalScore,
        channels: meta.channels.map(c => c.channel),
      };
      if (!explicitBrowse && !hasDirectHit && !confirmedApplicable) {
        unconstrainedScopeFallback.push(candidateItem);
      } else {
        surviving.push(candidateItem);
      }
    }

    // Use unconstrained scope-only candidates ONLY as vocabulary-mismatch fallback when zero direct or confirmed hits exist
    if (!explicitBrowse && unconstrainedScopeFallback.length) {
      if (surviving.length === 0) {
        surviving.push(...unconstrainedScopeFallback);
      } else {
        for (const item of unconstrainedScopeFallback) {
          excluded.push({ claim_id: item.claim_id, version: item.version, reason: 'scope_only_unconstrained_superseded' });
        }
      }
    }

    // Sort:
    // - explicitBrowse: applicable before unknown, then status tier desc, deterministic claim_id tie-break
    // - search: direct lexical/semantic hits strictly before scope-only rescues, then fused relevance score desc
    const sortSearch = (a, b) =>
      Number(b.has_direct_hit) - Number(a.has_direct_hit) ||
      b.score - a.score ||
      a.claim_id.localeCompare(b.claim_id);
    const sortBrowse = (a, b) =>
      a.applicability.localeCompare(b.applicability) ||
      b.score - a.score ||
      a.claim_id.localeCompare(b.claim_id);

    surviving.sort(explicitBrowse ? sortBrowse : sortSearch);
    contestedList.sort(explicitBrowse ? sortBrowse : sortSearch);
    notApplicableList.sort((a, b) => b.score - a.score || a.claim_id.localeCompare(b.claim_id));
    const topContested = contestedList.slice(0, 3);
    const topNotApplicable = notApplicableList.slice(0, 2);
    const pagedSurviving = offset > 0 ? surviving.slice(offset) : surviving;
    const tFilterEnd = performance.now();

    // 8. Project under budget & emit trace
    const tProjStart = performance.now();
    const mode = explicitBrowse
      ? 'scoped_browse'
      : (this.provider ? (degraded ? 'hybrid_degraded_lite' : 'hybrid') : 'lite_routed');
    const survivingIds = new Set(surviving.map(s => s.claim_id));
    const semanticSurviving = semanticHits.filter(h => survivingIds.has(h.id)).length;
    const semanticDropped = semanticRawCount - semanticSurviving;
    const searchDiagnostics = {
      lexical_active_hits: lexicalBundles.active.length,
      lexical_active_saturated: lexicalBundles.active.length >= cfg.channelTopK,
      lexical_contested_hits: lexicalBundles.contested.length,
      lexical_outside_hits: lexicalBundles.outside.length,
      scope_gather_hits: scopedGathered.length,
      scope_gather_saturated: !explicitBrowse && scopedGathered.length >= gatherCap,
      semantic_raw_hits: semanticRawCount,
      semantic_surviving_hits: semanticSurviving,
      semantic_saturated: Boolean(this.provider && !degraded && semanticRawCount >= cfg.channelTopK && semanticDropped > 0),
    };

    if (format === 'compact') {
      const scope_hints = (include_scope_hints && hasQuery)
        ? (discoveredScopes.length ? discoveredScopes.slice(0, 3) : this.store.topics.searchScopes({ query, limit: 3, agent_id }).items)
        : [];
      const projected = projectCompact(pagedSurviving, {
        token_budget,
        budget_chars,
        limit,
        scope_hints,
        contested: topContested,
        not_applicable: topNotApplicable,
      });
      const metaById = new Map(pagedSurviving.map(s => [s.claim_id, s]));
      const traceSelected = projected.included.map(inc => {
        const s = metaById.get(inc.claim_id);
        return {
          ...inc,
          score: s?.score ?? null,
          channels: s?.channels ?? [],
          confirmed_applicable: s?.confirmed_applicable ?? false,
          has_direct_hit: s?.has_direct_hit ?? false,
        };
      });
      const tEnd = performance.now();
      this.store._emitTrace({
        recall_id: randomUUID(),
        timestamp: new Date().toISOString(),
        mode,
        degraded,
        semantic_error: semanticError,
        format: 'compact',
        query,
        present,
        absent,
        topic_ids: topic_ids ?? null,
        topic_hints: topic_hints ?? null,
        discovered_scopes: discoveredScopes.map(s => ({ id: s.id, path: s.path, score: s.score })),
        candidate_count: surviving.length,
        search_diagnostics: searchDiagnostics,
        excluded,
        selected: traceSelected,
        omitted_for_budget: projected.omitted_for_budget,
        budget: { token_budget: token_budget ?? null, budget_chars },
        response_chars: projected.response_chars,
        token_estimate: projected.token_estimate,
        token_estimator: TOKEN_ESTIMATOR,
        usage: null,
        timings_ms: {
          scope_search: Number((tScopeEnd - tScopeStart).toFixed(3)),
          fts_claim: Number((tLexEnd - tLexStart).toFixed(3)),
          semantic_claim: Number((tSemEnd - tSemStart).toFixed(3)),
          scope_gather: Number((tGatherEnd - tGatherStart).toFixed(3)),
          filter_rank: Number((tFilterEnd - tFilterStart).toFixed(3)),
          project: Number((tEnd - tProjStart).toFixed(3)),
          total: Number((tEnd - tStart).toFixed(3)),
        },
        serialized_response: projected.text,
      });
      return { ...projected, degraded, mode };
    }

    const items = [];
    let omittedForBudget = 0;
    for (const c of pagedSurviving) {
      const { channels, ...rest } = c;
      const item = this.store._enrichItem(rest);
      const serialized = JSON.stringify([...items, item]);
      const fitsChars = serialized.length <= budget_chars;
      const fitsTok = token_budget === undefined || estimateTokens(serialized) <= token_budget;
      if (fitsChars && fitsTok) items.push(item);
      else omittedForBudget++;
      if (items.length === limit) break;
    }
    const tEnd = performance.now();
    const serializedFull = JSON.stringify({ items });
    this.store._emitTrace({
      recall_id: randomUUID(),
      timestamp: new Date().toISOString(),
      mode,
      degraded,
      semantic_error: semanticError,
      format: 'full',
      query,
      present,
      absent,
      topic_ids: topic_ids ?? null,
      topic_hints: topic_hints ?? null,
      discovered_scopes: discoveredScopes.map(s => ({ id: s.id, path: s.path, score: s.score })),
      candidate_count: surviving.length,
      search_diagnostics: searchDiagnostics,
      excluded,
      selected: items.map(i => ({ claim_id: i.claim_id, version: i.version, status: i.status, applicability: i.applicability })),
      omitted_for_budget: omittedForBudget,
      budget: { token_budget: token_budget ?? null, budget_chars },
      response_chars: serializedFull.length,
      token_estimate: estimateTokens(serializedFull),
      token_estimator: TOKEN_ESTIMATOR,
      usage: null,
      timings_ms: {
        scope_search: Number((tScopeEnd - tScopeStart).toFixed(3)),
        fts_claim: Number((tLexEnd - tLexStart).toFixed(3)),
        semantic_claim: Number((tSemEnd - tSemStart).toFixed(3)),
        scope_gather: Number((tGatherEnd - tGatherStart).toFixed(3)),
        filter_rank: Number((tFilterEnd - tFilterStart).toFixed(3)),
        project: Number((tEnd - tProjStart).toFixed(3)),
        total: Number((tEnd - tStart).toFixed(3)),
      },
      serialized_response: serializedFull,
    });
    return { items };
  }
}
