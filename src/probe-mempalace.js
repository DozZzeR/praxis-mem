import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

function parseToolResult(result) {
  if (result.isError) {
    throw Error(result.content?.[0]?.text || 'mcp_tool_error');
  }
  const text = result.content?.find(c => c.type === 'text')?.text ?? '';
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export async function connectMemPalace(config) {
  const client = new Client({ name: 'trialmem-mcp-probe', version: '0.1.0' });
  let transport;
  if (config.transport === 'sse') {
    const headers = config.token ? { Authorization: `Bearer ${config.token}` } : {};
    transport = new SSEClientTransport(new URL(config.url), {
      requestInit: { headers },
      eventSourceInit: {
        fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, ...headers } }),
      },
    });
  } else {
    transport = new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: { ...process.env, ...(config.env ?? {}) },
      stderr: config.stderr || 'ignore',
    });
  }
  const t0 = performance.now();
  await client.connect(transport);
  const connectMs = Number((performance.now() - t0).toFixed(2));
  return {
    client,
    connectMs,
    async call(name, args) {
      const start = performance.now();
      const raw = await client.callTool({ name, arguments: args });
      const ms = Number((performance.now() - start).toFixed(2));
      return { data: parseToolResult(raw), ms, raw };
    },
    async close() {
      await client.close();
    },
  };
}

export async function runProbe(config) {
  const wing = config.wing || 'trialmem_probe_isolated';
  const room = config.room || 'index';
  const conn = await connectMemPalace(config);
  const report = {
    transport: config.transport || 'stdio',
    connect_ms: conn.connectMs,
    wing,
    room,
    tools: [],
    required_tools_present: false,
    search_returns_drawer_id: null,
    round_trip: {},
    bilingual: {},
    passed: false,
  };
  let createdIds = [];
  try {
    const listed = await conn.client.listTools();
    report.tools = listed.tools.map(t => t.name);
    const required = [
      'mempalace_add_drawer',
      'mempalace_search',
      'mempalace_get_drawer',
      'mempalace_list_drawers',
      'mempalace_update_drawer',
      'mempalace_delete_drawer',
    ];
    report.required_tools_present = required.every(name => report.tools.includes(name));
    if (!report.required_tools_present) {
      throw Error(`missing_required_tools:${required.filter(n => !report.tools.includes(n)).join(',')}`);
    }

    // 1. Add EN synthetic record with TMIDX1 marker
    const enMarker = 'TMIDX1|claim|C42|1';
    const enContent = `${enMarker}\nDistinguish omitted optional fields from explicit clearing with empty string or null.`;
    const added = await conn.call('mempalace_add_drawer', {
      wing,
      room,
      content: enContent,
      added_by: 'trialmem-probe',
    });
    const primaryId = added.data.chunk_ids?.[0] || added.data.drawer_id;
    createdIds.push(...(added.data.chunk_ids?.length ? added.data.chunk_ids : [primaryId]));
    report.round_trip.add = { ms: added.ms, drawer_id: primaryId, chunks: added.data.chunks ?? 1 };

    // 2. Search EN
    const searchEn = await conn.call('mempalace_search', {
      query: 'omitted optional fields clearing',
      wing,
      room,
      limit: 5,
    });
    const enHits = searchEn.data.results ?? [];
    report.search_returns_drawer_id = enHits.some(h => Boolean(h.drawer_id || h.id));
    report.round_trip.search_en = {
      ms: searchEn.ms,
      hits: enHits.length,
      marker_matched: enHits.some(h => h.text?.startsWith(enMarker)),
    };

    // 3. Get & List
    const fetched = await conn.call('mempalace_get_drawer', { drawer_id: primaryId });
    const listRes = await conn.call('mempalace_list_drawers', { wing, room, limit: 20 });
    report.round_trip.get = { ms: fetched.ms, matched_content: fetched.data.content === enContent };
    report.round_trip.list = {
      ms: listRes.ms,
      count: listRes.data.count ?? listRes.data.drawers?.length ?? 0,
      contains_id: (listRes.data.drawers ?? []).some(d => d.drawer_id === primaryId),
    };

    // 4. Update & re-search
    const updatedMarker = 'TMIDX1|claim|C42|2';
    const updatedContent = `${updatedMarker}\nFor API v2, explicit clearing uses JSON null rather than empty string.`;
    const upd = await conn.call('mempalace_update_drawer', { drawer_id: primaryId, content: updatedContent });
    const searchUpd = await conn.call('mempalace_search', { query: 'API v2 JSON null clearing', wing, room, limit: 5 });
    const updHits = searchUpd.data.results ?? [];
    report.round_trip.update = {
      ms: upd.ms,
      search_ms: searchUpd.ms,
      updated_marker_matched: updHits.some(h => h.text?.startsWith(updatedMarker)),
      old_marker_absent: !updHits.some(h => h.text?.startsWith(enMarker)),
    };

    // 5. Russian term round-trip
    const ruMarker = 'TMIDX1|claim|C99|1';
    const ruContent = `${ruMarker}\nДля SQLite WAL конкурентные записи сериализуются; проверяй блокировки тестом.`;
    const addedRu = await conn.call('mempalace_add_drawer', {
      wing,
      room,
      content: ruContent,
      added_by: 'trialmem-probe',
    });
    const ruId = addedRu.data.chunk_ids?.[0] || addedRu.data.drawer_id;
    createdIds.push(...(addedRu.data.chunk_ids?.length ? addedRu.data.chunk_ids : [ruId]));
    const searchRu = await conn.call('mempalace_search', {
      query: 'конкурентные записи блокировки SQLite',
      wing,
      room,
      limit: 5,
    });
    report.bilingual = {
      add_ms: addedRu.ms,
      search_ms: searchRu.ms,
      ru_hits: (searchRu.data.results ?? []).length,
      ru_marker_matched: (searchRu.data.results ?? []).some(h => h.text?.startsWith(ruMarker)),
    };

    // 6. Delete & verify absence
    const deleted = [];
    for (const id of createdIds) {
      const del = await conn.call('mempalace_delete_drawer', { drawer_id: id });
      deleted.push({ id, ms: del.ms });
    }
    createdIds = [];
    const afterList = await conn.call('mempalace_list_drawers', { wing, room, limit: 20 });
    const remaining = afterList.data.drawers ?? [];
    report.round_trip.delete = {
      deleted_count: deleted.length,
      remaining_in_wing_room: remaining.length,
      clean: !remaining.some(d => d.drawer_id === primaryId || d.drawer_id === ruId),
    };

    report.passed = Boolean(
      report.required_tools_present &&
      report.round_trip.search_en.marker_matched &&
      report.round_trip.get.matched_content &&
      report.round_trip.list.contains_id &&
      report.round_trip.update.updated_marker_matched &&
      report.round_trip.update.old_marker_absent &&
      report.round_trip.delete.clean,
    );
    return report;
  } finally {
    for (const id of createdIds) {
      try { await conn.call('mempalace_delete_drawer', { drawer_id: id }); } catch {}
    }
    await conn.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const flag = name => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const url = flag('--url') || process.env.TRIALMEM_MEMPALACE_URL;
  const cmd = flag('--command') || process.env.TRIALMEM_MEMPALACE_CMD;
  const cmdArgs = flag('--args') ? JSON.parse(flag('--args')) : [];
  if (!url && !cmd) {
    console.error('Usage: node src/probe-mempalace.js --command NODE_OR_PY --args \'["script.js"]\' | --url https://isolated-palace/mcp');
    process.exit(2);
  }
  const report = await runProbe(url
    ? { transport: 'sse', url, token: process.env.TRIALMEM_MEMPALACE_TOKEN }
    : { transport: 'stdio', command: cmd, args: cmdArgs });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
}
