import { randomUUID } from 'node:crypto';
import { assertPracticeAccess } from './identity.js';

const TAG_RE = /^[\p{L}\p{N}_./-]{1,64}$/u;
const MAX_TAGS = 20;
const TAG_ARRAY_SCHEMA = {
  type: 'array',
  maxItems: MAX_TAGS,
  items: { type: 'string', minLength: 1, maxLength: 64, pattern: '^\\S+$' },
};

function cleanTags(arr, field) {
  if (arr === undefined || arr === null) return undefined;
  if (!Array.isArray(arr)) throw Error(`invalid_${field}`);
  const out = [];
  for (const raw of arr) {
    const s = String(raw || '').trim();
    if (!s) continue;
    if (!TAG_RE.test(s)) {
      throw Error(
        `invalid_tag:${field}="${s}" — tags must be 1-64 chars using only letters, digits, "_", ".", "/", or "-" with NO spaces (e.g. "multi-consumer", "bin/cli"); rewrite the scope condition as short slug tag(s) rather than prose.`,
      );
    }
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > MAX_TAGS) {
    throw Error(`too_many_tags:${field} (max ${MAX_TAGS}, got ${out.length})`);
  }
  return out;
}

/**
 * Parse memory references: "C1", "c1", "C1:v2", "C1:2", or "<uuid>" / "<uuid>:v2".
 */
export function parseMemoryRef(raw) {
  const s = String(raw || '').trim();
  if (!s) throw Error('missing_memory_id');
  const m = s.match(/^(.+?):v?(\d+)$/i);
  if (m) {
    const ver = Number(m[2]);
    if (!Number.isInteger(ver) || ver < 1) throw Error('invalid_version_ref');
    return { claimRef: m[1].trim(), pinnedVersion: ver };
  }
  return { claimRef: s, pinnedVersion: null };
}

function formatScopeLine(s) {
  const desc = s.description ? `: ${s.description}` : '';
  return `- ${s.path} (id=${s.id}, claims=${s.claim_count ?? 0})${desc}`;
}

function formatConditions(required = [], excluded = []) {
  const parts = [];
  if (required.length) parts.push(`if: ${required.join(', ')}`);
  if (excluded.length) parts.push(`not: ${excluded.join(', ')}`);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

// Slim hand-crafted JSON schemas for minimal cognitive load & low MCP token tax
const COGNITIVE_TOOLS = {
  recall: {
    name: 'recall',
    description: 'Recall compact memories by query/scope (omit both to list scopes). Tags: slugs, no spaces.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        scope: { type: 'string' },
        present: TAG_ARRAY_SCHEMA,
        absent: TAG_ARRAY_SCHEMA,
        limit: { type: 'integer' },
      },
    },
  },
  remember: {
    name: 'remember',
    description: 'Save candidate lesson/fact/preference/practice/decision (<=800c). Tags: slugs, no spaces (e.g. bin/cli).',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', maxLength: 800 },
        kind: { type: 'string', enum: ['fact', 'heuristic', 'preference', 'practice', 'decision'] },
        basis: { type: 'string', enum: ['observation', 'hypothesis'] },
        applies: TAG_ARRAY_SCHEMA,
        excludes: TAG_ARRAY_SCHEMA,
        topic: { type: 'string' },
        why: { type: 'string' },
        authority: { type: 'string' },
        alternatives: { type: 'string' },
        premise: { type: 'string' },
      },
    },
  },
  revise: {
    name: 'revise',
    description: 'Revise/contest/retire ID (C1|C1:v2), keeping history. Tags: slugs, no spaces.',
    inputSchema: {
      type: 'object',
      required: ['id', 'reason'],
      properties: {
        id: { type: 'string' },
        reason: { type: 'string', maxLength: 800 },
        text: { type: 'string', maxLength: 800 },
        action: { type: 'string', enum: ['revise', 'contest', 'retire'] },
        applies: TAG_ARRAY_SCHEMA,
        excludes: TAG_ARRAY_SCHEMA,
        topic: { type: 'string' },
        premise: { type: 'string' },
        carry_evidence: { type: 'boolean' },
        from_counterexample: { type: 'boolean' },
      },
    },
  },
  inspect: {
    name: 'inspect',
    description: 'Inspect exact version, evidence, and history of ID (C1 or C1:v1).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        version: { type: 'integer' },
      },
    },
  },
};

export function getCognitiveToolsForProfile(profile) {
  if (profile === 'read-only') return [COGNITIVE_TOOLS.recall, COGNITIVE_TOOLS.inspect];
  if (profile === 'minimal') return [COGNITIVE_TOOLS.recall, COGNITIVE_TOOLS.remember, COGNITIVE_TOOLS.revise, COGNITIVE_TOOLS.inspect];
  return [];
}

export class CognitiveFacade {
  constructor(store, retriever, agentContext) {
    this.store = store;
    this.retriever = retriever;
    this.ctx = agentContext;
  }

  async call(toolName, rawArgs = {}) {
    if (toolName === 'recall') return this.recall(rawArgs);
    if (toolName === 'remember') return this.remember(rawArgs);
    if (toolName === 'revise') return this.revise(rawArgs);
    if (toolName === 'inspect') return this.inspect(rawArgs);
    throw Error('unknown_tool');
  }

  async recall(args = {}) {
    const query = String(args.query || '').trim();
    const rawScope = String(args.scope || '').trim();
    const present = cleanTags(args.present ?? [], 'present');
    const absent = cleanTags(args.absent ?? [], 'absent');
    if (present.some(t => absent.includes(t))) throw Error('conflicting_context');
    const limit = args.limit === undefined ? 6 : Math.max(1, Math.min(20, Number(args.limit) || 6));
    const agentId = this.ctx?.agentId ?? null;

    // 1. Scope listing mode: omit both query & scope, or pass scope="*"
    if ((!query && !rawScope) || rawScope === '*') {
      const roots = this.store.topics.listScopes({
        parent_id: null,
        include_description: true,
        limit: 50,
        agent_id: agentId,
      }).items;
      if (!roots.length) return 'No topic scopes defined.';
      return `Scopes:\n${roots.map(formatScopeLine).join('\n')}`;
    }

    // 2. Resolve optional strict scope reference (ID, path, slug, or alias)
    let topicIds;
    let resolvedScope = null;
    if (rawScope) {
      const res = this.store.topics.resolveScopeRef(rawScope, { allowArchived: false, agentId });
      if (res.status === 'unique') {
        resolvedScope = res.scope;
        topicIds = [res.scope.id];
      } else if (res.status === 'ambiguous') {
        const lines = res.matches.map(formatScopeLine).join('\n');
        return `Ambiguous scope "${rawScope}". Choose one:\n${lines}`;
      } else {
        const hint = res.suggestions?.length
          ? ` Did you mean:\n${res.suggestions.map(formatScopeLine).join('\n')}`
          : '';
        throw Error(`unknown_scope: "${rawScope}".${hint}`);
      }
    }

    // 3. Delegate to HybridRetriever (or Store fallback) with compact projection by default
    const recallInput = {
      agent_id: agentId ?? undefined,
      query,
      present,
      absent,
      topic_ids: topicIds,
      include_descendants: true,
      format: 'compact',
      token_budget: 700,
      limit,
    };
    const data = this.retriever
      ? await this.retriever.recall(recallInput)
      : this.store.call('recall', recallInput);

    const blocks = [];
    if (data.text && data.text.trim()) {
      blocks.push(data.text.trim());
    } else {
      blocks.push('No matching memories.');
    }

    // When browsing a scope without a query, also list direct child scopes if any
    if (resolvedScope && !query) {
      const children = this.store.topics.listScopes({
        parent_id: resolvedScope.id,
        include_description: true,
        limit: 20,
        agent_id: agentId,
      }).items;
      if (children.length) {
        blocks.push(`Sub-scopes of ${resolvedScope.path}:\n${children.map(formatScopeLine).join('\n')}`);
      }
    }

    // On empty query result without explicit scope, suggest matching scopes if found
    if ((!data.text || !data.text.trim()) && query && !rawScope) {
      const scopeHits = this.retriever
        ? (await this.retriever.searchScopes({ query, limit: 5, agent_id: agentId })).items
        : this.store.topics.searchScopes({ query, limit: 5, agent_id: agentId }).items;
      if (scopeHits.length) {
        blocks.push(`Related scopes (try recall with scope):\n${scopeHits.map(formatScopeLine).join('\n')}`);
      }
    }

    return blocks.join('\n\n');
  }

  remember(args = {}) {
    const text = String(args.text || '').trim();
    if (!text) throw Error('missing_text');
    if (text.length > 800) throw Error(`text_too_long: max 800 chars (got ${text.length})`);
    const kind = args.kind || 'heuristic';
    if (!['fact', 'heuristic', 'preference', 'practice', 'decision'].includes(kind)) {
      throw Error(`invalid_kind:${kind}`);
    }
    const rawBasis = args.basis === undefined || args.basis === null ? 'observation' : String(args.basis).trim();
    if (!['observation', 'hypothesis'].includes(rawBasis)) {
      throw Error(`invalid_basis:${rawBasis}`);
    }
    const origin = rawBasis === 'hypothesis' ? 'agent_hypothesis' : 'agent_report';
    const required = cleanTags(args.applies ?? [], 'applies');
    const excluded = cleanTags(args.excludes ?? [], 'excludes');
    if (required.some(t => excluded.includes(t))) throw Error('conflicting_scopes');
    const why = String(args.why || 'Recorded by agent from session observation.').trim().slice(0, 800);
    const authority = args.authority ? String(args.authority).trim().slice(0, 200) : undefined;
    const alternatives = args.alternatives ? String(args.alternatives).trim().slice(0, 400) : undefined;
    const premise = args.premise ? String(args.premise).trim().slice(0, 400) : undefined;

    let topicIds;
    let topicNote = '';
    if (args.topic && String(args.topic).trim()) {
      const rawTopic = String(args.topic).trim();
      const res = this.store.topics.resolveScopeRef(rawTopic, { allowArchived: false, agentId: this.ctx?.agentId ?? null });
      if (res.status === 'unique') {
        topicIds = [res.scope.id];
      } else {
        topicNote = ` [topic "${rawTopic}" not matched; stored globally]`;
      }
    }

    const claimBody = { kind, statement: text, required, excluded };
    if (authority) claimBody.authority = authority;
    if (alternatives) claimBody.alternatives = alternatives;
    if (premise) claimBody.premise = premise;

    const commitInput = {
      key: `cog-rem-${randomUUID()}`,
      episode: {
        source: this.ctx?.episodeSource || 'agent_report',
        origin,
        text: why === text ? text : `${text} — ${why}`.slice(0, 800),
      },
      claim: claimBody,
      evidence: [{ episode: '$new', polarity: 'pro', why }],
      adopt_practice: false,
    };
    if (topicIds) commitInput.topic_ids = topicIds;
    if (kind === 'practice' && this.ctx?.agentId) {
      commitInput.agent_id = this.ctx.agentId;
    }

    const out = this.store.call('commit_experience', commitInput, { authorAgent: this.ctx?.agentId ?? null, trustedHost: false });
    const scopeSuffix = out.topics?.length ? ` [scope: ${out.topics.map(t => t.path).join(', ')}]` : topicNote;
    return `Saved [${out.short_ref}:v${out.version}, ${out.status}] ${text}${formatConditions(required, excluded)}${scopeSuffix}`;
  }

  revise(args = {}) {
    const { claimRef, pinnedVersion } = parseMemoryRef(args.id);
    const reason = String(args.reason || '').trim();
    if (!reason) throw Error('missing_reason');
    if (reason.length > 800) throw Error(`reason_too_long: max 800 chars (got ${reason.length})`);

    assertPracticeAccess(this.store, claimRef, this.ctx);

    const resolvedId = this.store.resolveClaimId(claimRef);
    const head = this.store.db.prepare('SELECT * FROM current_claim WHERE id=?').get(resolvedId);
    if (!head) throw Error('unknown_claim');
    if (pinnedVersion !== null && head.rev !== pinnedVersion) {
      throw Error(`revision_conflict: expected v${pinnedVersion}, current is v${head.rev}`);
    }

    const curBody = JSON.parse(head.body);
    const replacementText = args.text !== undefined && args.text !== null ? String(args.text).trim() : '';
    const action = args.action || (replacementText ? 'revise' : 'contest');
    if (!['revise', 'contest', 'retire'].includes(action)) throw Error(`invalid_action:${action}`);
    if (action === 'revise' && !replacementText) throw Error('revise_requires_text');
    if (replacementText.length > 800) throw Error(`text_too_long: max 800 chars (got ${replacementText.length})`);

    const required = args.applies !== undefined ? cleanTags(args.applies, 'applies') : curBody.required;
    const excluded = args.excludes !== undefined ? cleanTags(args.excludes, 'excludes') : curBody.excluded;
    if (required.some(t => excluded.includes(t))) throw Error('conflicting_scopes');

    let topicIds;
    if (args.topic !== undefined && String(args.topic).trim()) {
      const res = this.store.topics.resolveScopeRef(String(args.topic).trim(), {
        allowArchived: false,
        agentId: this.ctx?.agentId ?? null,
      });
      if (res.status === 'unique') topicIds = [res.scope.id];
      else throw Error(`unknown_scope: "${args.topic}"`);
    }

    const fromCounterexample = Boolean(args.from_counterexample && action === 'revise');
    if (fromCounterexample && Boolean(args.carry_evidence)) {
      throw Error('carry_evidence_with_counterexample_forbidden');
    }

    // Record honest new episode for the revision / contestation / retirement
    const epRes = this.store.call('commit_experience', {
      key: `cog-ep-${randomUUID()}`,
      episode: {
        source: this.ctx?.episodeSource || 'agent_report',
        text: `${action.toUpperCase()} ${this.store.shortRef(resolvedId)}:v${head.rev}: ${reason}`.slice(0, 800),
      },
    });

    const nextClaim = action === 'revise'
      ? {
          kind: curBody.kind,
          statement: replacementText,
          required,
          excluded,
          ...(args.authority !== undefined
            ? (String(args.authority || '').trim() ? { authority: String(args.authority).trim().slice(0, 200) } : {})
            : (curBody.authority ? { authority: curBody.authority } : {})),
          ...(args.alternatives !== undefined
            ? (String(args.alternatives || '').trim() ? { alternatives: String(args.alternatives).trim().slice(0, 400) } : {})
            : (curBody.alternatives ? { alternatives: curBody.alternatives } : {})),
          ...(args.premise !== undefined
            ? (String(args.premise || '').trim() ? { premise: String(args.premise).trim().slice(0, 400) } : {})
            : (curBody.premise ? { premise: curBody.premise } : {})),
        }
      : curBody;

    const polarity = (action === 'contest' || fromCounterexample) ? 'contra' : 'pro';
    const revInput = {
      key: `cog-rev-${randomUUID()}`,
      claim_id: resolvedId,
      expected_revision: head.rev,
      action,
      reason,
      claim: nextClaim,
      evidence: [{ episode: epRes.episode, polarity, why: reason }],
      carry_evidence: Boolean(args.carry_evidence && action === 'revise'),
      from_counterexample: fromCounterexample,
    };
    if (topicIds !== undefined) revInput.topic_ids = topicIds;

    const out = this.store.call('propose_revision', revInput, { authorAgent: this.ctx?.agentId ?? null, trustedHost: false });
    const verb = action === 'revise' ? 'Revised' : (action === 'contest' ? 'Contested' : 'Retired');
    return `${verb} [${out.short_ref}:v${out.version}, ${out.status}] ${nextClaim.statement}${formatConditions(nextClaim.required, nextClaim.excluded)}`;
  }

  inspect(args = {}) {
    const { claimRef, pinnedVersion } = parseMemoryRef(args.id);
    assertPracticeAccess(this.store, claimRef, this.ctx);
    const version = args.version ?? pinnedVersion ?? undefined;
    const data = this.store.inspect(claimRef, version);
    return JSON.stringify(data);
  }
}
