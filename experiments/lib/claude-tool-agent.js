import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

function normalizeRepoPath(rawPath, repoDir) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const normRepo = resolve(repoDir).replace(/\\/g, '/').toLowerCase();
  const normRaw = rawPath.replace(/\\/g, '/');
  if (normRaw.toLowerCase().startsWith(normRepo + '/')) {
    return normRaw.slice(normRepo.length + 1);
  }
  const abs = resolve(repoDir, rawPath);
  const rel = relative(repoDir, abs).replace(/\\/g, '/');
  if (!rel.startsWith('..')) return rel;
  return normRaw;
}

// Computes exact relative weights for Anthropic billing components so cumulative
// per-turn cost sums cleanly to Claude CLI's authoritative resultEvent.total_cost_usd.
function weightedTokenUnits(usage) {
  if (!usage) return 0;
  const uncached = usage.input_tokens || 0;
  const cacheCreate = usage.cache_creation_input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const output = usage.output_tokens || 0;
  // Standard Anthropic pricing ratio: input=1, cache_create=1.25 (or 2.0 for 1h), cache_read=0.1, output=5
  return uncached * 1.0 + cacheCreate * 1.25 + cacheRead * 0.1 + output * 5.0;
}

/**
 * Runs an isolated tool-driven Claude Code CLI agent inside `repoDir` (with optional MCP servers).
 * Captures live per-event millisecond timestamps and per-turn token usage from stream-json,
 * computing objective diagnostic telemetry without relying on model self-report.
 */
export async function runClaudeToolAgent({
  repoDir,
  prompt,
  systemPrompt = null,
  model = 'haiku',
  effort = 'low',
  mcpServers = null,
  extraAllowedTools = [],
  maxBudgetUsd = 0.35,
  timeoutMs = 180_000,
  telemetrySpec = { rootCauseFiles: [], redHerringFiles: [] },
  serverLogPath = null,
  traceDir = null,
  onEvent = null,
}) {
  const baseTools = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'];
  const allowedTools = [...baseTools, ...extraAllowedTools];
  const args = [
    '-p',
    '--model', model,
    '--effort', effort,
    '--no-session-persistence',
    '--disable-slash-commands',
    '--setting-sources', '',
    '--tools', baseTools.join(','),
    '--strict-mcp-config',
    '--permission-mode', 'dontAsk',
    '--allowedTools', ...allowedTools,
    '--max-budget-usd', String(maxBudgetUsd),
    '--output-format', 'stream-json',
    '--verbose',
  ];
  if (systemPrompt) {
    args.push('--system-prompt', systemPrompt);
  }
  let mcpConfigPath = null;
  if (mcpServers && Object.keys(mcpServers).length > 0) {
    // Store mcp.json outside repoDir (in traceDir or parent) so agent cannot stumble on it in repo
    const cfgBase = traceDir || resolve(repoDir, '..');
    mkdirSync(cfgBase, { recursive: true });
    mcpConfigPath = join(cfgBase, `mcp-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
    writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers }, null, 2), 'utf8');
    args.push('--mcp-config', mcpConfigPath);
  }

  const t0 = performance.now();
  const stampedEvents = [];
  let stderrText = '';
  let timedOut = false;

  const exitCode = await new Promise((resolveExit, rejectExit) => {
    const proc = spawn('claude.exe', args, {
      cwd: repoDir,
      windowsHide: true,
      env: {
        ...process.env,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill('SIGKILL'); } catch {}
    }, timeoutMs);

    let buf = '';
    proc.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ts_ms = Number((performance.now() - t0).toFixed(1));
        try {
          const parsed = JSON.parse(line);
          stampedEvents.push({ ts_ms, ev: parsed });
          if (onEvent) onEvent(ts_ms, parsed);
        } catch {
          stampedEvents.push({ ts_ms, ev: { type: 'unparsed', raw: line } });
        }
      }
    });
    proc.stderr.on('data', c => { stderrText += c.toString('utf8'); });
    proc.on('error', err => { clearTimeout(timer); rejectExit(err); });
    proc.on('close', code => {
      clearTimeout(timer);
      if (buf.trim()) {
        const ts_ms = Number((performance.now() - t0).toFixed(1));
        try { stampedEvents.push({ ts_ms, ev: JSON.parse(buf.trim()) }); } catch {}
      }
      resolveExit(code);
    });
    proc.stdin.end(prompt);
  });

  const wallMs = Number((performance.now() - t0).toFixed(1));

  // Parse structured events & deduplicate assistant messages by message.id for per-turn cost attribution
  const initEvent = stampedEvents.find(x => x.ev.type === 'system' && x.ev.subtype === 'init')?.ev || null;
  const resultStamped = [...stampedEvents].reverse().find(x => x.ev.type === 'result') || null;
  const resultEvent = resultStamped?.ev || null;

  const messageUsageMap = new Map(); // msgId -> { turnIndex, firstTsMs, usage }
  const toolUseById = new Map();
  const toolTimeline = [];
  let turnCounter = 0;

  for (const { ts_ms, ev } of stampedEvents) {
    if (ev.type === 'assistant' && ev.message) {
      const msgId = ev.message.id || `anon_${turnCounter}`;
      if (!messageUsageMap.has(msgId)) {
        turnCounter += 1;
        messageUsageMap.set(msgId, { turnIndex: turnCounter, firstTsMs: ts_ms, usage: ev.message.usage || null });
      } else if (ev.message.usage) {
        messageUsageMap.get(msgId).usage = ev.message.usage;
      }
      const turnIndex = messageUsageMap.get(msgId).turnIndex;
      if (Array.isArray(ev.message.content)) {
        for (const blk of ev.message.content) {
          if (blk.type === 'tool_use') {
            const rec = {
              id: blk.id,
              turnIndex,
              msgId,
              ts_ms,
              name: blk.name,
              input: blk.input || {},
              is_error: null,
              result_bytes: 0,
              result_lines: 0,
              result_preview: null,
            };
            toolUseById.set(blk.id, rec);
            toolTimeline.push(rec);
          }
        }
      }
    } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const blk of ev.message.content) {
        if (blk.type === 'tool_result' && toolUseById.has(blk.tool_use_id)) {
          const rec = toolUseById.get(blk.tool_use_id);
          rec.is_error = Boolean(blk.is_error);
          rec.result_ts_ms = ts_ms;
          const txt = typeof blk.content === 'string'
            ? blk.content
            : Array.isArray(blk.content)
              ? blk.content.map(c => c.text ?? JSON.stringify(c)).join('\n')
              : JSON.stringify(blk.content || '');
          rec.result_bytes = Buffer.byteLength(txt, 'utf8');
          rec.result_lines = txt ? txt.split(/\r?\n/).length : 0;
          rec.result_preview = txt.slice(0, 400);
        }
      }
    }
  }

  // Compute cumulative cost per turn normalized to authoritative resultEvent.total_cost_usd
  const totalCostUsd = resultEvent?.total_cost_usd ?? 0;
  const turnsOrdered = [...messageUsageMap.values()].sort((a, b) => a.turnIndex - b.turnIndex);
  const totalWeightedUnits = turnsOrdered.reduce((acc, t) => acc + weightedTokenUnits(t.usage), 0);
  const cumCostByTurn = new Map();
  let runningUnits = 0;
  for (const t of turnsOrdered) {
    runningUnits += weightedTokenUnits(t.usage);
    const estCost = totalWeightedUnits > 0 ? totalCostUsd * (runningUnits / totalWeightedUnits) : 0;
    cumCostByTurn.set(t.turnIndex, Number(estCost.toFixed(6)));
  }

  // Compute objective diagnostic telemetry from toolTimeline (tracks BOTH native Read/Grep/Glob AND Bash cat/head/find/grep!)
  const rootSet = new Set((telemetrySpec.rootCauseFiles || []).map(p => p.replace(/\\/g, '/').toLowerCase()));
  const redHerringSet = new Set((telemetrySpec.redHerringFiles || []).map(p => p.replace(/\\/g, '/').toLowerCase()));
  const knownFiles = (telemetrySpec.knownRepoFiles || []).map(p => p.replace(/\\/g, '/'));

  const filesReadList = [];
  const uniqueFilesRead = new Set();
  const redHerringsRead = new Set();
  const redHerringsReadBeforeRootEdit = new Set();
  const redHerringEdits = [];
  let codeBytesRead = 0;
  let codeLinesRead = 0;
  let grepCount = 0;
  let globCount = 0;
  let bashSearchCount = 0;
  let bashFileReadOps = 0;
  let bashTotalCount = 0;
  let diagnosticRunCount = 0;
  let editCount = 0;
  let rootCauseEditCount = 0;
  let mcpCallCount = 0;
  let firstEditHappened = false;
  let failedPostEditTestRuns = 0;

  let firstRootRead = null;
  let firstRootEdit = null;

  const recordFileRead = (rel, tc, bytes, lines) => {
    filesReadList.push({ file: rel, ts_ms: tc.ts_ms, turn: tc.turnIndex, via: tc.name, bytes });
    uniqueFilesRead.add(rel);
    const low = rel.toLowerCase();
    if (rootSet.has(low) && !firstRootRead) {
      firstRootRead = {
        file: rel,
        ts_ms: tc.ts_ms,
        turn: tc.turnIndex,
        cost_usd: cumCostByTurn.get(tc.turnIndex) ?? null,
      };
    }
    if (redHerringSet.has(low)) {
      redHerringsRead.add(rel);
      if (!firstRootEdit) redHerringsReadBeforeRootEdit.add(rel);
    }
    codeBytesRead += bytes;
    codeLinesRead += lines;
  };

  for (const tc of toolTimeline) {
    if (tc.name === 'Read') {
      const rel = normalizeRepoPath(tc.input.file_path, repoDir);
      if (rel) {
        recordFileRead(rel, tc, tc.result_bytes, tc.result_lines);
      } else {
        codeBytesRead += tc.result_bytes;
        codeLinesRead += tc.result_lines;
      }
    } else if (tc.name === 'Grep') {
      grepCount += 1;
    } else if (tc.name === 'Glob') {
      globCount += 1;
    } else if (tc.name === 'Edit' || tc.name === 'Write') {
      editCount += 1;
      firstEditHappened = true;
      const rel = normalizeRepoPath(tc.input.file_path, repoDir);
      const low = rel ? rel.toLowerCase() : '';
      if (rootSet.has(low)) {
        rootCauseEditCount += 1;
        if (!firstRootEdit) {
          firstRootEdit = {
            file: rel,
            ts_ms: tc.ts_ms,
            turn: tc.turnIndex,
            cost_usd: cumCostByTurn.get(tc.turnIndex) ?? null,
          };
        }
      } else if (redHerringSet.has(low)) {
        redHerringEdits.push({ file: rel, ts_ms: tc.ts_ms, turn: tc.turnIndex });
      }
    } else if (tc.name === 'Bash') {
      bashTotalCount += 1;
      const cmd = String(tc.input.command || '');
      const cmdNorm = cmd.replace(/\\/g, '/');
      const isSearch = /\b(find|grep|rg|ls|dir|tree)\b/i.test(cmdNorm);
      const isFileWrite = /(?:>|>>|\btee\b|writeFileSync)/.test(cmdNorm);
      const isFileRead = /\b(cat|head|tail|nl|sed|awk|more|less)\b/i.test(cmdNorm) && !/^\s*cat\s*>/m.test(cmdNorm);
      const isTestOrNode = /\b(npm\s+test|npm\s+run|node\s+)\b/i.test(cmdNorm);

      if (isSearch) bashSearchCount += 1;
      if (isFileWrite) {
        const writtenFiles = knownFiles.filter(kf => {
          const shortKf = kf.replace(/^src\//i, '');
          const escFull = kf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const escShort = shortKf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`(?:>\\s*|>>\\s*|tee\\s+|['"])(?:${escFull}|${escShort})(?:['"\\s]|$)`, 'i').test(cmdNorm);
        });
        for (const wf of writtenFiles) {
          editCount += 1;
          firstEditHappened = true;
          const low = wf.toLowerCase();
          if (rootSet.has(low)) {
            rootCauseEditCount += 1;
            if (!firstRootEdit) {
              firstRootEdit = {
                file: wf,
                ts_ms: tc.ts_ms,
                turn: tc.turnIndex,
                cost_usd: cumCostByTurn.get(tc.turnIndex) ?? null,
              };
            }
          } else if (redHerringSet.has(low)) {
            redHerringEdits.push({ file: wf, ts_ms: tc.ts_ms, turn: tc.turnIndex });
          }
        }
      }
      if (isTestOrNode) {
        diagnosticRunCount += 1;
        if (firstEditHappened && tc.is_error) {
          failedPostEditTestRuns += 1;
        }
      }
      if (isFileRead) {
        // Detect every known repo file explicitly named in the shell read command (with or without leading src/)
        const cmdLow = cmdNorm.toLowerCase();
        const matched = knownFiles.filter(kf => {
          const fullLow = kf.toLowerCase();
          const shortLow = fullLow.replace(/^src\//, '');
          return cmdLow.includes(fullLow) || (shortLow.includes('/') && cmdLow.includes(shortLow));
        });
        if (matched.length > 0) {
          bashFileReadOps += matched.length;
          const perFileBytes = Math.round(tc.result_bytes / matched.length);
          const perFileLines = Math.round(tc.result_lines / matched.length);
          for (const kf of matched) {
            recordFileRead(kf, tc, perFileBytes, perFileLines);
          }
        }
      }
    } else if (tc.name.startsWith('mcp__')) {
      mcpCallCount += 1;
    }
  }

  let serverMcpLog = [];
  if (serverLogPath && existsSync(serverLogPath)) {
    const raw = readFileSync(serverLogPath, 'utf8').trim();
    if (raw) {
      serverMcpLog = raw.split(/\r?\n/).filter(Boolean).map(l => {
        try { return JSON.parse(l); } catch { return { raw: l }; }
      });
    }
  }

  const usage = resultEvent?.usage || {};
  const modelUsage = resultEvent?.modelUsage || {};
  const resolvedModelId = Object.keys(modelUsage)[0] || initEvent?.model || model;
  const inputTokensTotal = (usage.input_tokens || 0)
    + (usage.cache_read_input_tokens || 0)
    + (usage.cache_creation_input_tokens || 0);

  const telemetry = {
    files_read_total: filesReadList.length,
    files_read_unique: uniqueFilesRead.size,
    files_read_unique_list: [...uniqueFilesRead],
    bash_file_read_ops: bashFileReadOps,
    code_bytes_read: codeBytesRead,
    code_lines_read: codeLinesRead,
    search_queries_count: grepCount + globCount + bashSearchCount,
    grep_count: grepCount,
    glob_count: globCount,
    bash_search_count: bashSearchCount,
    bash_total_count: bashTotalCount,
    diagnostic_runs_count: diagnosticRunCount,
    edit_attempts_count: editCount,
    root_cause_edits_count: rootCauseEditCount,
    mcp_calls_count: mcpCallCount,
    false_hypotheses: {
      red_herring_files_read_count: redHerringsRead.size,
      red_herring_files_read: [...redHerringsRead],
      red_herring_files_before_root_edit_count: redHerringsReadBeforeRootEdit.size,
      red_herring_edits_count: redHerringEdits.length,
      failed_post_edit_test_runs: failedPostEditTestRuns,
      total_false_hypothesis_signals: redHerringsRead.size + redHerringEdits.length + failedPostEditTestRuns,
    },
    localization: {
      first_root_cause_read: firstRootRead,
      first_root_cause_edit: firstRootEdit,
      time_to_root_cause_read_ms: firstRootRead?.ts_ms ?? null,
      cost_to_root_cause_read_usd: firstRootRead?.cost_usd ?? null,
      time_to_root_cause_edit_ms: firstRootEdit?.ts_ms ?? null,
      cost_to_root_cause_edit_usd: firstRootEdit?.cost_usd ?? null,
    },
  };

  const result = {
    ok: exitCode === 0 && !timedOut && !resultEvent?.is_error,
    timed_out: timedOut,
    exit_code: exitCode,
    stderr: stderrText.slice(0, 600),
    cli_version: initEvent?.claude_code_version ?? null,
    model_requested: model,
    model_resolved: resolvedModelId,
    available_tools: initEvent?.tools ?? [],
    mcp_servers_connected: initEvent?.mcp_servers ?? [],
    final_text: resultEvent?.result ?? '',
    stop_reason: resultEvent?.stop_reason ?? resultEvent?.subtype ?? null,
    num_turns: resultEvent?.num_turns ?? turnsOrdered.length,
    wall_ms: wallMs,
    usage: {
      input_tokens_total: inputTokensTotal,
      input_tokens_uncached: usage.input_tokens ?? 0,
      cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      total_cost_usd: totalCostUsd,
    },
    telemetry,
    tool_calls: toolTimeline,
    server_mcp_log: serverMcpLog,
  };

  if (traceDir) {
    mkdirSync(traceDir, { recursive: true });
    writeFileSync(join(traceDir, 'agent_result.json'), JSON.stringify(result, null, 2), 'utf8');
    writeFileSync(join(traceDir, 'tool_timeline.jsonl'), toolTimeline.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  }

  return result;
}
