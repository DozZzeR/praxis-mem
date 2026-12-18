const VALID_PROFILES = new Set(['full', 'minimal', 'read-only', 'admin']);
const VALID_SHARING_MODES = new Set(['isolated', 'shared']);

export function resolveSharingMode(rawMode) {
  const mode = String(rawMode || 'isolated').trim().toLowerCase();
  if (!VALID_SHARING_MODES.has(mode)) {
    throw Error(`invalid_sharing_mode:${mode}`);
  }
  return mode;
}

const PROFILE_PERMISSIONS = {
  'read-only': ['read', 'inspect'],
  minimal: ['read', 'inspect', 'write', 'revise'],
  full: ['read', 'inspect', 'write', 'revise', 'profile'],
  admin: ['read', 'inspect', 'write', 'revise', 'profile', 'admin'],
};

/**
 * Resolve trusted server-side AgentContext from environment variables.
 * Never accept identity elevation or profile changes from model tool arguments.
 */
export function resolveAgentContext(env = process.env) {
  const rawProfile = String(env.TRIALMEM_MCP_PROFILE || 'full').trim().toLowerCase();
  if (!VALID_PROFILES.has(rawProfile)) {
    throw Error(`invalid_mcp_profile:${rawProfile}`);
  }
  const rawAgent = env.TRIALMEM_DEFAULT_AGENT_ID !== undefined
    ? String(env.TRIALMEM_DEFAULT_AGENT_ID).trim()
    : '';
  const agentId = rawAgent || null;
  const namespace = String(env.TRIALMEM_AGENT_NAMESPACE || 'default').trim() || 'default';
  const projectId = String(env.TRIALMEM_PROJECT_ID || '').trim() || undefined;
  const episodeSource = String(env.TRIALMEM_EPISODE_SOURCE || '').trim() || null;
  const defaultFormat = String(env.TRIALMEM_DEFAULT_FORMAT || '').trim().toLowerCase() === 'compact'
    ? 'compact'
    : 'full';
  const permissions = env.TRIALMEM_AGENT_PERMISSIONS
    ? String(env.TRIALMEM_AGENT_PERMISSIONS).split(',').map(s => s.trim()).filter(Boolean)
    : [...PROFILE_PERMISSIONS[rawProfile]];
  const sharingMode = resolveSharingMode(env.TRIALMEM_SHARING_MODE ?? env.PRAXIS_SHARING_MODE ?? 'isolated');

  return Object.freeze({
    agentId,
    namespace,
    projectId,
    profile: rawProfile,
    sharingMode,
    permissions: Object.freeze(permissions),
    episodeSource,
    defaultFormat,
  });
}

const READ_SCOPED_TOOLS = new Set([
  'recall',
  'recall_batch',
  'list_scopes',
  'search_scopes',
  'describe_scope',
  'get_profile',
]);

/**
 * Enforce trusted server-side agent identity on legacy/full MCP tool calls.
 * - Rejects attempts by the model to spoof a different agent_id when trusted agentId is configured.
 * - Automatically binds trusted agentId to reads, scope navigation, profile queries, and practice writes.
 * - Preserves legacy behavior when trusted agentId is null (unconfigured).
 */
export function enforceIdentityOnToolArgs(toolName, rawArgs, ctx) {
  const args = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};
  if (!ctx?.agentId) return args;

  // 1. Block any attempt to impersonate another agent
  if (args.agent_id !== undefined && args.agent_id !== null && String(args.agent_id).trim() !== '') {
    if (String(args.agent_id).trim() !== ctx.agentId) {
      throw Error('agent_identity_override_forbidden');
    }
  }

  // 2. Automatically supply trusted agentId for all visibility-scoped reads & profiles
  if (READ_SCOPED_TOOLS.has(toolName)) {
    args.agent_id = ctx.agentId;
  }

  // 3. Automatically bind trusted agentId when writing/updating a practice (never bind non-practice shared claims)
  if (toolName === 'commit_experience' && args.claim?.kind === 'practice') {
    args.agent_id = ctx.agentId;
  }
  if (toolName === 'set_practice') {
    args.agent_id = ctx.agentId;
  }

  return args;
}

/**
 * Enforce private-practice visibility on direct claim-ID operations
 * (inspect, revise, propose_revision, add_evidence, set_practice).
 * - In 'shared' mode: personal shared memory across agents; authorship is preserved separately.
 * - In 'isolated' mode: visibility is governed strictly by practice_owner, NEVER by current body.kind
 *   (changing kind from practice -> fact cannot expose historical or current private versions).
 */
export function assertPracticeAccess(store, rawClaimId, ctx) {
  const mode = ctx?.sharingMode ?? store?.sharingMode ?? 'isolated';
  if (mode === 'shared') return;
  if (!ctx?.agentId) return;
  const resolved = store.resolveClaimId(rawClaimId);
  const head = store.db.prepare('SELECT id FROM current_claim WHERE id=?').get(resolved);
  if (!head) return; // let normal unknown_claim handling fire
  const owner = store.db.prepare('SELECT agent FROM practice_owner WHERE id=?').get(resolved);
  if (owner?.agent && owner.agent !== ctx.agentId) {
    throw Error('practice_access_denied');
  }
}

