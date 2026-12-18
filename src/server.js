import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import { schemas } from './schema.js';
import { Store } from './store.js';
import { MemPalaceProvider } from './provider.js';
import { HybridRetriever } from './retrieval.js';
import { assertPracticeAccess, enforceIdentityOnToolArgs, resolveAgentContext } from './identity.js';
import { CognitiveFacade, getCognitiveToolsForProfile } from './cognitive.js';

function appendMcpAuditLog(entry) {
  const logFile = process.env.TRIALMEM_MCP_LOG_FILE;
  if (!logFile) return;
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, JSON.stringify({
      timestamp: new Date().toISOString(),
      session_id: process.env.TRIALMEM_SESSION_ID || null,
      ...entry,
    }) + '\n', 'utf8');
  } catch {}
}

function createOptionalProvider() {
  const url = process.env.TRIALMEM_MEMPALACE_URL;
  const command = process.env.TRIALMEM_MEMPALACE_CMD;
  if (!url && !command) return null;
  const args = process.env.TRIALMEM_MEMPALACE_ARGS ? JSON.parse(process.env.TRIALMEM_MEMPALACE_ARGS) : [];
  return new MemPalaceProvider({
    transport: url ? 'sse' : 'stdio',
    url,
    token: process.env.TRIALMEM_MEMPALACE_TOKEN,
    command,
    args,
    wingPrefix: process.env.TRIALMEM_MEMPALACE_WING_PREFIX || 'trialmem_idx',
    timeoutMs: Number(process.env.TRIALMEM_MEMPALACE_TIMEOUT_MS || 5000),
  });
}

const descriptions = {
  get_profile: 'At session start and on topic changes, replace the active profile with these applicable practices for the requested agent. At most one trial. The user request takes precedence.',
  set_practice: 'Record a behavioral choice for a practice independently of its evidence. Paused and retired practices are omitted from recall.',
  add_evidence: 'Append scoped evidence to the current claim snapshot. Supply an episode ID or a new agent observation, its context, polarity and reason. Earlier evidence is retained. An applicable counterexample contests the claim.',
  commit_experience: 'Atomically record an agent-reported episode, candidate claim or practice, or application. Reference the bundled episode as $new in evidence. Reuse key on retry.',
  propose_revision: 'Append an immutable revision based on new evidence. Supply the complete replacement claim and its evidence. Use expected_revision from inspect.',
  recall: 'Search by words and/or browse explicit topic_ids (query may be omitted only when topic_ids is non-empty). Supply known present and absent applicability scopes. Supports format="full" (JSON) or format="compact" (plain bullets under token_budget).',
  recall_batch: 'Recall for multiple cases with deduplication across cases by (claim_id, version) under a shared budget.',
  inspect: 'Read an exact version, its evidence, recorded roots, topics, applications and revision history.',
  review_queue: 'List current candidate and contested claims for review.',
  list_scopes: 'List root topic scopes or direct children of parent_id with active claim counts and cursor pagination. Does not dump claims.',
  search_scopes: 'Search topic scopes by path, display name, description, aliases and summary.',
  describe_scope: 'Describe one topic scope, including its path, aliases, claim counts, optional summary and optional direct children.',
};

const agentContext = resolveAgentContext(process.env);
const store = new Store(undefined, { sharingMode: agentContext.sharingMode });
const semanticProvider = createOptionalProvider();
// Scoped Lite is provisional default (P1.6.3); set TRIALMEM_RETRIEVAL_MODE=p0 for legacy flat P0 recall.
const useRoutedRetrieval = process.env.TRIALMEM_RETRIEVAL_MODE !== 'p0';
const retriever = useRoutedRetrieval ? new HybridRetriever(store, semanticProvider) : null;
const isCognitiveProfile = agentContext.profile === 'minimal' || agentContext.profile === 'read-only';
const cognitive = isCognitiveProfile ? new CognitiveFacade(store, retriever, agentContext) : null;
const allowedCognitiveNames = new Set(getCognitiveToolsForProfile(agentContext.profile).map(t => t.name));

const server = new Server({ name: 'trialmem', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, () => {
  if (isCognitiveProfile) {
    return { tools: getCognitiveToolsForProfile(agentContext.profile) };
  }
  return {
    tools: Object.entries(schemas).map(([name, schema]) => ({
      name,
      description: descriptions[name],
      inputSchema: z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }),
    })),
  };
});

const DIRECT_CLAIM_TOOLS = new Set(['inspect', 'propose_revision', 'add_evidence', 'set_practice']);

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const t0 = performance.now();
  try {
    let text;
    if (isCognitiveProfile) {
      if (!allowedCognitiveNames.has(params.name)) throw Error('unknown_tool');
      text = await cognitive.call(params.name, params.arguments ?? {});
    } else {
      if (!Object.hasOwn(schemas, params.name)) throw Error('unknown_tool');
      const guardedArgs = enforceIdentityOnToolArgs(params.name, params.arguments ?? {}, agentContext);
      if (DIRECT_CLAIM_TOOLS.has(params.name) && guardedArgs.claim_id) {
        assertPracticeAccess(store, guardedArgs.claim_id, agentContext);
      }
      if (params.name === 'recall' && guardedArgs.format === undefined && agentContext.defaultFormat === 'compact') {
        guardedArgs.format = 'compact';
      }

      let data;
      if (retriever && params.name === 'recall') {
        const args = schemas.recall.parse(guardedArgs);
        data = await retriever.recall(args);
      } else if (retriever && params.name === 'search_scopes') {
        const args = schemas.search_scopes.parse(guardedArgs);
        const { items } = await retriever.searchScopes(args);
        data = { items };
      } else if (params.name === 'review_queue' && agentContext.agentId && agentContext.sharingMode !== 'shared') {
        const args = schemas.review_queue.parse(guardedArgs);
        data = store.db.prepare(`
          SELECT v.id, v.rev, v.status, json_extract(v.body,'$.statement') statement
          FROM current_claim v
          LEFT JOIN practice_owner o ON o.id = v.id
          WHERE v.status IN ('candidate','contested')
            AND (o.agent IS NULL OR o.agent = ?)
          ORDER BY v.created, v.id
          LIMIT ?
        `).all(agentContext.agentId, args.limit);
      } else {
        data = store.call(params.name, guardedArgs, {
          authorAgent: agentContext.agentId ?? null,
          trustedHost: false,
        });
      }
      text = ((params.name === 'recall' || params.name === 'recall_batch') && (data.format === 'compact' || data.format === 'compact_batch'))
        ? data.text
        : JSON.stringify(data);
    }

    appendMcpAuditLog({
      profile: agentContext.profile,
      tool: params.name,
      arguments: params.arguments ?? {},
      isError: false,
      result_chars: text.length,
      latency_ms: Number((performance.now() - t0).toFixed(2)),
    });
    return { content: [{ type: 'text', text }] };
  } catch (error) {
    appendMcpAuditLog({
      profile: agentContext.profile,
      tool: params.name,
      arguments: params.arguments ?? {},
      isError: true,
      error: error.message,
      latency_ms: Number((performance.now() - t0).toFixed(2)),
    });
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
});

server.onclose = async () => {
  if (semanticProvider) await semanticProvider.close();
  store.close();
};
await server.connect(new StdioServerTransport());
