#!/usr/bin/env node
/**
 * Thin CLI wrapper over the frozen TrialMem engine (705b3db) CognitiveFacade
 * for P3.6 retrospective warm-start consolidation & audit.
 *
 * Uses ONLY unmodified src/ engine primitives:
 *   Store + HybridRetriever + resolveAgentContext + CognitiveFacade
 *
 * Usage:
 *   node experiments/p3-6-warmstart/tm-cli.mjs <tool> '<jsonArgs>'
 *   (or --file <path.json> for safe PowerShell JSON passing)
 *
 * Special read-only audit/export helpers (no engine mutation):
 *   node experiments/p3-6-warmstart/tm-cli.mjs --dump-all
 *   node experiments/p3-6-warmstart/tm-cli.mjs --seed-scopes <scopes.json>
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Store } from '../../src/store.js';
import { HybridRetriever } from '../../src/retrieval.js';
import { resolveAgentContext } from '../../src/identity.js';
import { CognitiveFacade } from '../../src/cognitive.js';

function appendLog(entry) {
  const logFile = process.env.TRIALMEM_MCP_LOG_FILE;
  if (!logFile) return;
  mkdirSync(dirname(logFile), { recursive: true });
  appendFileSync(logFile, JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    console.error('Usage: tm-cli.mjs <recall|remember|revise|inspect|--dump-all|--seed-scopes> [json|--file path]');
    process.exit(2);
  }

  const env = {
    ...process.env,
    TRIALMEM_MCP_PROFILE: process.env.TRIALMEM_MCP_PROFILE || 'minimal',
  };
  const ctx = resolveAgentContext(env);
  const store = new Store(process.env.TRIALMEM_DB);
  const retriever = new HybridRetriever(store, null);
  const cognitive = new CognitiveFacade(store, retriever, ctx);

  try {
    const cmd = argv[0];

    if (cmd === '--dump-all') {
      const claims = store.db.prepare(`
        SELECT cc.code, v.id, v.rev, v.status, v.body, v.reason, v.created
        FROM current_claim v
        JOIN claim_code cc ON cc.claim_id = v.id
        ORDER BY cc.code ASC
      `).all();
      const detailed = claims.map(row => store.inspect(`C${row.code}`));
      const episodes = store.db.prepare('SELECT id, source, root, origin, text, created FROM episode ORDER BY created ASC, id ASC').all();
      const scopes = store.topics.listScopes({ parent_id: null, include_description: true, limit: 100, agent_id: ctx.agentId }).items;
      console.log(JSON.stringify({
        db: process.env.TRIALMEM_DB,
        agent_id: ctx.agentId,
        claim_count: detailed.length,
        episode_count: episodes.length,
        scopes,
        claims: detailed,
        episodes,
      }, null, 2));
      return;
    }

    if (cmd === '--seed-scopes') {
      const specPath = argv[1];
      const spec = JSON.parse(readFileSync(specPath, 'utf8'));
      const created = [];
      for (const s of spec) {
        const res = store.topics.createScope({
          slug: s.slug,
          display_name: s.display_name,
          description: s.description || '',
          aliases: s.aliases || [],
        });
        created.push(res);
      }
      console.log(JSON.stringify({ created }, null, 2));
      return;
    }

    if (cmd === '--batch') {
      const batchPath = argv[1];
      const calls = JSON.parse(readFileSync(batchPath, 'utf8'));
      const results = [];
      for (const item of calls) {
        const callCtx = resolveAgentContext({
          ...env,
          TRIALMEM_EPISODE_SOURCE: item.episode_source || env.TRIALMEM_EPISODE_SOURCE || '',
        });
        const callCog = new CognitiveFacade(store, retriever, callCtx);
        if (item.tool === 'NO_WRITE') {
          const rec = {
            tool: 'NO_WRITE',
            episode_source: callCtx.episodeSource,
            agent_id: callCtx.agentId,
            args: item.args || {},
            ok: true,
            output: 'NO_WRITE logged (no DB write)',
          };
          appendLog(rec);
          results.push(rec);
          continue;
        }
        try {
          const output = await callCog.call(item.tool, item.args || {});
          const rec = {
            tool: item.tool,
            episode_source: callCtx.episodeSource,
            agent_id: callCtx.agentId,
            args: item.args || {},
            ok: true,
            output,
          };
          appendLog({
            ...rec,
            output,
            output_chars: typeof output === 'string' ? output.length : null,
            truncated: false,
          });
          results.push(rec);
        } catch (err) {
          const rec = {
            tool: item.tool,
            episode_source: callCtx.episodeSource,
            agent_id: callCtx.agentId,
            args: item.args || {},
            ok: false,
            error: err.message,
          };
          appendLog(rec);
          results.push(rec);
        }
      }
      console.log(JSON.stringify(results, null, 2));
      return;
    }

    if (cmd === 'NO_WRITE') {
      const payload = argv[1] === '--file'
        ? JSON.parse(readFileSync(argv[2], 'utf8'))
        : (argv[1] ? JSON.parse(argv[1]) : {});
      appendLog({
        tool: 'NO_WRITE',
        episode_source: ctx.episodeSource,
        agent_id: ctx.agentId,
        args: payload,
        ok: true,
        output: 'NO_WRITE recorded in consolidation log (no DB write)',
      });
      console.log('NO_WRITE logged.');
      return;
    }

    let args = {};
    if (argv[1] === '--file') {
      args = JSON.parse(readFileSync(argv[2], 'utf8'));
    } else if (argv[1]) {
      args = JSON.parse(argv[1]);
    }

    try {
      const output = await cognitive.call(cmd, args);
      appendLog({
        tool: cmd,
        episode_source: ctx.episodeSource,
        agent_id: ctx.agentId,
        args,
        ok: true,
        output,
        output_chars: typeof output === 'string' ? output.length : null,
        truncated: false,
      });
      console.log(output);
    } catch (err) {
      appendLog({
        tool: cmd,
        episode_source: ctx.episodeSource,
        agent_id: ctx.agentId,
        args,
        ok: false,
        error: err.message,
      });
      console.error(`ERROR: ${err.message}`);
      process.exitCode = 1;
    }
  } finally {
    store.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
