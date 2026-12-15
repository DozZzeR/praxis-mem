import { createHash } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const CHUNK_SIZE = Number(process.env.FAKE_MEMPALACE_CHUNK_SIZE || 800);
const DELAY_MS = Number(process.env.FAKE_MEMPALACE_DELAY_MS || 0);
const FAIL_TOOL = process.env.FAKE_MEMPALACE_FAIL_TOOL || '';

const drawers = new Map();
const tokenRegex = /[\p{L}\p{N}_-]+/gu;

function tokenize(text) {
  return (text.toLowerCase().match(tokenRegex) ?? []);
}

function makeBaseId(wing, room, content, seq) {
  const hash = createHash('sha256').update(`${wing}|${room}|${content}|${seq}`).digest('hex').slice(0, 24);
  return `drawer_${wing}_${room}_${hash}`;
}

function chunkText(text, maxLen = CHUNK_SIZE) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  for (let i = 0; i < text.length; i += maxLen) {
    chunks.push(text.slice(i, i + maxLen));
  }
  return chunks;
}

function cosineLikeScore(queryTokens, docTokens) {
  if (!queryTokens.length || !docTokens.length) return 0;
  const qSet = new Set(queryTokens);
  const dSet = new Set(docTokens);
  let overlap = 0;
  for (const t of qSet) {
    if (dSet.has(t)) overlap++;
    else {
      // Simulate lightweight semantic / prefix proximity for bilingual & stem matches
      for (const d of dSet) {
        if (t.length >= 4 && d.length >= 4 && (d.startsWith(t.slice(0, 4)) || t.startsWith(d.slice(0, 4)))) {
          overlap += 0.5;
          break;
        }
      }
    }
  }
  return Math.min(1, overlap / Math.sqrt(qSet.size * Math.min(dSet.size, 25)));
}

let seq = 0;

const tools = [
  {
    name: 'mempalace_status',
    description: 'Palace overview — total drawers, wing and room counts',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'mempalace_add_drawer',
    description: 'File verbatim content into the palace.',
    inputSchema: {
      type: 'object',
      properties: {
        wing: { type: 'string' },
        room: { type: 'string' },
        content: { type: 'string' },
        hall: { type: 'string' },
        source_file: { type: 'string' },
        added_by: { type: 'string' },
      },
      required: ['wing', 'room', 'content'],
    },
  },
  {
    name: 'mempalace_search',
    description: 'Semantic search. Returns verbatim drawer content with similarity scores.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 250 },
        wing: { type: 'string' },
        room: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        max_distance: { type: 'number' },
        context: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'mempalace_get_drawer',
    description: 'Fetch a single drawer by ID — returns full content and metadata.',
    inputSchema: {
      type: 'object',
      properties: { drawer_id: { type: 'string' } },
      required: ['drawer_id'],
    },
  },
  {
    name: 'mempalace_list_drawers',
    description: 'List drawers with pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        wing: { type: 'string' },
        room: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
    },
  },
  {
    name: 'mempalace_update_drawer',
    description: 'Update an existing drawer content and/or metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        drawer_id: { type: 'string' },
        content: { type: 'string' },
        wing: { type: 'string' },
        room: { type: 'string' },
      },
      required: ['drawer_id'],
    },
  },
  {
    name: 'mempalace_delete_drawer',
    description: 'Delete a drawer by ID.',
    inputSchema: {
      type: 'object',
      properties: { drawer_id: { type: 'string' } },
      required: ['drawer_id'],
    },
  },
];

const server = new Server({ name: 'fake-mempalace', version: '0.1.0-probe' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { name, arguments: args = {} } = params;
  if (DELAY_MS > 0) await new Promise(r => setTimeout(r, DELAY_MS));
  if (FAIL_TOOL && FAIL_TOOL === name) {
    return { isError: true, content: [{ type: 'text', text: `injected_failure:${name}` }] };
  }
  const ok = payload => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });
  const fail = msg => ({ isError: true, content: [{ type: 'text', text: msg }] });

  if (name === 'mempalace_status') {
    const wings = new Set([...drawers.values()].map(d => d.wing));
    const rooms = new Set([...drawers.values()].map(d => `${d.wing}/${d.room}`));
    return ok({ total_drawers: drawers.size, wings: wings.size, rooms: rooms.size });
  }

  if (name === 'mempalace_add_drawer') {
    const { wing, room, content, hall = 'memory', source_file = '', added_by = 'mcp' } = args;
    if (!wing || !room || !content) return fail('missing_required_fields');
    const chunks = chunkText(content);
    const baseId = makeBaseId(wing, room, content, ++seq);
    const now = new Date().toISOString();
    const chunk_ids = [];
    for (let i = 0; i < chunks.length; i++) {
      const id = chunks.length === 1 ? baseId : `${baseId}_chunk_${String(i).padStart(6, '0')}`;
      chunk_ids.push(id);
      drawers.set(id, {
        drawer_id: id,
        parent_drawer_id: baseId,
        chunk_index: i,
        wing,
        room,
        hall,
        source_file,
        added_by,
        content: chunks[i],
        created_at: now,
      });
    }
    return ok({ success: true, drawer_id: baseId, wing, room, chunks: chunks.length, chunk_ids });
  }

  if (name === 'mempalace_get_drawer') {
    const d = drawers.get(args.drawer_id);
    if (!d) return fail(`drawer_not_found:${args.drawer_id}`);
    return ok({
      drawer_id: d.drawer_id,
      content: d.content,
      wing: d.wing,
      room: d.room,
      hall: d.hall,
      metadata: {
        wing: d.wing,
        room: d.room,
        hall: d.hall,
        added_by: d.added_by,
        source_file: d.source_file,
        parent_drawer_id: d.parent_drawer_id,
        chunk_index: d.chunk_index,
        filed_at: d.created_at,
        id_recipe: 'v2',
      },
    });
  }

  if (name === 'mempalace_list_drawers') {
    const limit = args.limit ?? 20;
    const offset = args.offset ?? 0;
    const matched = [...drawers.values()].filter(d =>
      (!args.wing || d.wing === args.wing) && (!args.room || d.room === args.room),
    );
    const page = matched.slice(offset, offset + limit).map(d => ({
      drawer_id: d.drawer_id,
      wing: d.wing,
      room: d.room,
      hall: d.hall,
      content_preview: d.content.length > 200 ? d.content.slice(0, 200) + '...' : d.content,
    }));
    return ok({ drawers: page, total: matched.length, count: page.length, offset, limit });
  }

  if (name === 'mempalace_update_drawer') {
    const d = drawers.get(args.drawer_id);
    if (!d) return fail(`drawer_not_found:${args.drawer_id}`);
    if (args.content !== undefined) d.content = args.content;
    if (args.wing !== undefined) d.wing = args.wing;
    if (args.room !== undefined) d.room = args.room;
    return ok({ success: true, drawer_id: d.drawer_id, wing: d.wing, room: d.room });
  }

  if (name === 'mempalace_delete_drawer') {
    if (!drawers.has(args.drawer_id)) return fail(`drawer_not_found:${args.drawer_id}`);
    drawers.delete(args.drawer_id);
    return ok({ success: true, deleted: args.drawer_id });
  }

  if (name === 'mempalace_search') {
    const { query, wing = null, room = null, limit = 5, max_distance = 1.5 } = args;
    const qTokens = tokenize(query);
    const pool = [...drawers.values()].filter(d =>
      (!wing || d.wing === wing) && (!room || d.room === room),
    );
    const scored = [];
    for (const d of pool) {
      const sim = cosineLikeScore(qTokens, tokenize(d.content));
      const distance = Number((1 - sim).toFixed(4));
      if (max_distance > 0 && distance > max_distance) continue;
      if (sim <= 0) continue;
      // Intentionally omit drawer_id from search results, matching real MemPalace MCP behavior!
      scored.push({
        text: d.content,
        wing: d.wing,
        room: d.room,
        hall: d.hall,
        source_file: d.source_file,
        created_at: d.created_at,
        similarity: Number(sim.toFixed(3)),
        distance,
        effective_distance: distance,
        closet_boost: 0,
        matched_via: 'drawer',
        bm25_score: Number((sim * 3).toFixed(3)),
      });
    }
    scored.sort((a, b) => a.distance - b.distance || a.text.localeCompare(b.text));
    return ok({
      query,
      filters: { wing, room },
      total_before_filter: pool.length,
      results: scored.slice(0, limit),
    });
  }

  return fail(`unknown_tool:${name}`);
});

await server.connect(new StdioServerTransport());
