import { z } from 'zod/v4';

const id = z.string().trim().min(1).max(128);
const short = z.string().trim().min(1).max(800);
const tag = z.string().regex(/^[\p{L}\p{N}_./-]{1,64}$/u);
const tags = z.array(tag).max(20).default([]);
const claim = z.object({
  kind: z.enum(['fact', 'preference', 'heuristic', 'practice', 'decision']),
  statement: short,
  required: tags,
  excluded: tags,
  authority: z.string().trim().min(1).max(200).optional(),
  alternatives: z.string().trim().min(1).max(400).optional(),
  premise: z.string().trim().min(1).max(400).optional(),
}).strict().refine(c => !c.required.some(t => c.excluded.includes(t)), 'Conflicting scopes');
const link = z.object({ episode: id, polarity: z.enum(['pro', 'contra']), why: short }).strict();
const revision = z.number().int().positive();
const observation = z.object({
  text: short,
  source: short,
  derived_from: id.optional(),
  origin: z.enum(['agent_report', 'agent_hypothesis']).optional(),
}).strict();
const context = z.object({present:tags,absent:tags}).strict()
  .refine(v => !v.present.some(t => v.absent.includes(t)), 'Conflicting context');
export const schemas = {
  commit_experience: z.object({
    key: id,
    agent_id: id.optional(),
    episode: observation.optional(),
    claim: claim.optional(),
    adopt_practice: z.boolean().default(false),
    evidence: z.array(link).max(20).default([]),
    topic_ids: z.array(id).max(20).optional(),
    application: z.object({
      claim_id: id, version: revision, action: z.enum(['used', 'skipped']),
      result: z.enum(['unknown', 'helpful', 'harmful']).default('unknown'),
    }).strict().optional(),
  }).strict().refine(v => v.episode || v.claim || v.application, 'Empty commit')
    .refine(v => !v.agent_id || v.claim?.kind === 'practice', 'Owner requires a practice')
    .refine(v => v.claim || !v.evidence.length, 'Evidence needs a claim')
    .refine(v => !v.topic_ids?.length || Boolean(v.claim), 'Topics require a claim')
    .refine(v => !v.adopt_practice || v.claim?.kind === 'practice', 'Only a practice can be adopted'),
  add_evidence: z.object({
    key:id, claim_id:id, expected_revision:revision,
    episode:z.union([id,observation]), polarity:z.enum(['pro','contra']), why:short, context,
  }).strict(),
  set_practice: z.object({
    key:id, claim_id:id, expected_revision:revision,
    agent_id:id.optional(),
    decision:z.enum(['trial','adopted','paused','retired']), reason:short,
  }).strict(),
  propose_revision: z.object({
    key: id, claim_id: id, expected_revision: revision, reason: short,
    episode: observation.optional(),
    claim, evidence: z.array(link).min(1).max(20),
    topic_ids: z.array(id).max(20).optional(),
    action: z.enum(['revise', 'contest', 'retire']).default('revise'),
    carry_evidence: z.boolean().default(false),
    from_counterexample: z.boolean().default(false),
  }).strict(),
  recall: z.object({
    agent_id:id.optional(),
    query: z.string().trim().max(800).default(''),
    present: tags, absent: tags,
    topic_ids: z.array(id).max(20).optional(),
    topic_hints: z.array(id).max(20).optional(),
    include_descendants: z.boolean().default(true),
    format: z.enum(['full', 'compact']).default('full'),
    token_budget: z.number().int().min(16).max(4096).optional(),
    include_scope_hints: z.boolean().default(false),
    offset: z.number().int().min(0).max(1000).default(0),
    limit: z.number().int().min(1).max(20).default(5),
    budget_chars: z.number().int().min(128).max(12000).default(4000),
  }).strict()
    .refine(v => !v.present.some(t => v.absent.includes(t)), 'Conflicting context')
    .refine(
      v => Boolean(v.query) || Boolean(v.topic_ids?.length),
      'Provide a non-empty query or non-empty topic_ids (e.g. {"query":"..."} or {"topic_ids":["sc-id"]}). topic_hints alone cannot replace query.',
    ),
  recall_batch: z.object({
    agent_id: id.optional(),
    cases: z.array(z.object({
      case_id: id,
      query: short,
      present: tags,
      absent: tags,
      topic_ids: z.array(id).max(20).optional(),
      include_descendants: z.boolean().default(true),
      limit: z.number().int().min(1).max(20).default(5),
    }).strict().refine(v => !v.present.some(t => v.absent.includes(t)), 'Conflicting context')).min(1).max(50),
    format: z.enum(['compact', 'full']).default('compact'),
    token_budget: z.number().int().min(32).max(8192).optional(),
    budget_chars: z.number().int().min(128).max(24000).default(8000),
  }).strict(),
  get_profile: z.object({
    agent_id:id,present:tags,absent:tags,limit:z.number().int().min(1).max(12).default(4),
  }).strict().refine(v => !v.present.some(t => v.absent.includes(t)), 'Conflicting context'),
  inspect: z.object({ claim_id: id, version: revision.optional() }).strict(),
  review_queue: z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict(),
  list_scopes: z.object({
    parent_id: id.nullable().optional(),
    include_description: z.boolean().default(false),
    include_archived: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).max(256).optional(),
    agent_id: id.optional(),
  }).strict(),
  search_scopes: z.object({
    query: short,
    limit: z.number().int().min(1).max(50).default(10),
    agent_id: id.optional(),
  }).strict(),
  describe_scope: z.object({
    scope_id: id,
    include_children: z.boolean().default(false),
    include_summary: z.boolean().default(true),
    agent_id: id.optional(),
  }).strict(),
};
