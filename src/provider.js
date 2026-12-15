import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

export const MARKER_PREFIX = 'TMIDX1';
export const MAX_INDEX_CHARS = 750; // Stay strictly below MemPalace 800-char auto-chunking threshold

export function computeContentHash(text) {
  return createHash('sha256').update(String(text || '')).digest('hex');
}

export function encodeMarker({ kind, id, revision, contentHash }) {
  const safeKind = kind === 'scope' ? 'scope' : 'claim';
  const safeId = encodeURIComponent(String(id));
  const hash8 = String(contentHash || '').slice(0, 8);
  return `${MARKER_PREFIX}|${safeKind}|${safeId}|${revision}|${hash8}`;
}

export function parseMarker(text) {
  if (typeof text !== 'string' || !text.startsWith(`${MARKER_PREFIX}|`)) return null;
  const firstLine = text.split('\n', 1)[0].trim();
  const parts = firstLine.split('|');
  if (parts.length !== 5 || parts[0] !== MARKER_PREFIX) return null;
  const [, kind, encodedId, revStr, hashPrefix] = parts;
  if (kind !== 'claim' && kind !== 'scope') return null;
  const revision = Number(revStr);
  if (!Number.isInteger(revision) || revision < 1) return null;
  if (!/^[a-f0-9]{8}$/.test(hashPrefix)) return null;
  try {
    const id = decodeURIComponent(encodedId);
    if (!id) return null;
    return { kind, id, revision, hashPrefix };
  } catch {
    return null;
  }
}

export function formatIndexText(entry) {
  const marker = encodeMarker(entry);
  const maxBody = MAX_INDEX_CHARS - marker.length - 1;
  const cleanBody = String(entry.text || '').replace(/\s+/g, ' ').trim().slice(0, Math.max(0, maxBody));
  return `${marker}\n${cleanBody}`;
}

function withTimeout(promise, ms, label = 'provider_timeout') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(`${label}:${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function parseMcpPayload(result) {
  if (result.isError) throw Error(result.content?.[0]?.text || 'mcp_tool_error');
  const text = result.content?.find(c => c.type === 'text')?.text ?? '';
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export class MemPalaceProvider {
  constructor(config = {}) {
    this.transportType = config.transport || 'stdio';
    this.command = config.command;
    this.args = config.args ?? [];
    this.env = config.env ?? {};
    this.url = config.url;
    this.token = config.token;
    this.wingPrefix = config.wingPrefix || 'trialmem_idx';
    this.room = config.room || 'index';
    this.timeoutMs = config.timeoutMs ?? 5000;
    this.maxFailures = config.maxFailures ?? 3;
    this.cooldownMs = config.cooldownMs ?? 30000;
    this.fingerprint = config.fingerprint || `mempalace:${this.transportType}:${this.wingPrefix}`;

    this.client = null;
    this.transport = null;
    this.connecting = null;
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
  }

  wingFor(kind) {
    return kind === 'scope' ? `${this.wingPrefix}_scopes` : `${this.wingPrefix}_claims`;
  }

  isCircuitOpen() {
    return Date.now() < this.circuitOpenUntil;
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
  }

  recordFailure() {
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.maxFailures) {
      this.circuitOpenUntil = Date.now() + this.cooldownMs;
    }
  }

  async ensureConnected() {
    if (this.isCircuitOpen()) throw Error('circuit_open');
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const client = new Client({ name: 'trialmem-mempalace-adapter', version: '0.1.0' });
      let transport;
      if (this.transportType === 'sse') {
        if (!this.url) throw Error('missing_mempalace_url');
        const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
        transport = new SSEClientTransport(new URL(this.url), {
          requestInit: { headers },
          eventSourceInit: {
            fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, ...headers } }),
          },
        });
      } else {
        if (!this.command) throw Error('missing_mempalace_command');
        transport = new StdioClientTransport({
          command: this.command,
          args: this.args,
          env: { ...process.env, ...this.env },
          stderr: this.stderr || 'ignore',
        });
      }
      try {
        await withTimeout(client.connect(transport), this.timeoutMs, 'connect_timeout');
      } catch (err) {
        try { await client.close(); } catch {}
        try { await transport.close(); } catch {}
        throw err;
      }
      this.client = client;
      this.transport = transport;
      return client;
    })();
    try {
      const c = await this.connecting;
      this.recordSuccess();
      return c;
    } catch (err) {
      this.recordFailure();
      throw err;
    } finally {
      this.connecting = null;
    }
  }

  async callTool(name, args) {
    const client = await this.ensureConnected();
    try {
      const raw = await withTimeout(client.callTool({ name, arguments: args }), this.timeoutMs, `tool_timeout:${name}`);
      const data = parseMcpPayload(raw);
      this.recordSuccess();
      return data;
    } catch (err) {
      this.recordFailure();
      throw err;
    }
  }

  async capabilities() {
    return {
      provider: 'mempalace',
      mode: 'semantic',
      fingerprint: this.fingerprint,
      supportsWingRoom: true,
      searchReturnsId: false,
      maxIndexChars: MAX_INDEX_CHARS,
      circuitOpen: this.isCircuitOpen(),
    };
  }

  async upsert(entry, existingRemoteId = null) {
    const wing = this.wingFor(entry.kind);
    const content = formatIndexText(entry);
    if (existingRemoteId) {
      try {
        await this.callTool('mempalace_update_drawer', {
          drawer_id: existingRemoteId,
          content,
          wing,
          room: this.room,
        });
        return { remoteId: existingRemoteId };
      } catch (err) {
        if (!/not_found|not found/i.test(err.message)) throw err;
      }
    }
    const added = await this.callTool('mempalace_add_drawer', {
      wing,
      room: this.room,
      content,
      added_by: 'trialmem-sync',
    });
    const remoteId = added.chunk_ids?.[0] || added.drawer_id;
    if (!remoteId) throw Error('mempalace_missing_drawer_id');
    return { remoteId };
  }

  async remove(remoteId) {
    if (!remoteId) return;
    try {
      await this.callTool('mempalace_delete_drawer', { drawer_id: remoteId });
    } catch (err) {
      if (/not_found|not found/i.test(err.message)) return;
      throw err;
    }
  }

  async listEntries(kind) {
    const wing = this.wingFor(kind);
    const all = [];
    let offset = 0;
    const limit = 100;
    while (true) {
      const page = await this.callTool('mempalace_list_drawers', { wing, room: this.room, limit, offset });
      const rows = page.drawers ?? [];
      for (const row of rows) {
        const marker = parseMarker(row.content_preview || '');
        all.push({ remoteId: row.drawer_id, marker, preview: row.content_preview || '' });
      }
      if (rows.length < limit || all.length >= (page.total ?? 0)) break;
      offset += limit;
    }
    return all;
  }

  async search(query, { kind = 'claim', limit = 20, max_distance = 1.5 } = {}) {
    if (this.isCircuitOpen()) {
      return { degraded: true, error: 'circuit_open', hits: [] };
    }
    const cleanQuery = String(query || '').trim().slice(0, 250);
    if (!cleanQuery) return { degraded: false, hits: [] };
    try {
      const res = await this.callTool('mempalace_search', {
        query: cleanQuery,
        wing: this.wingFor(kind),
        room: this.room,
        limit,
        max_distance,
      });
      const hits = [];
      let rank = 0;
      for (const r of res.results ?? []) {
        const parsed = parseMarker(r.text);
        if (!parsed || parsed.kind !== kind) continue;
        rank++;
        hits.push({
          kind: parsed.kind,
          id: parsed.id,
          revision: parsed.revision,
          hashPrefix: parsed.hashPrefix,
          provider: 'mempalace',
          rank,
          score: typeof r.similarity === 'number' ? r.similarity : undefined,
          distance: typeof r.distance === 'number' ? r.distance : undefined,
        });
      }
      return { degraded: false, hits };
    } catch (err) {
      return { degraded: true, error: String(err.message || 'provider_error').slice(0, 120), hits: [] };
    }
  }

  async close() {
    const c = this.client;
    const t = this.transport;
    this.client = null;
    this.transport = null;
    if (c) try { await c.close(); } catch {}
    if (t) try { await t.close(); } catch {}
  }
}

// Fast deterministic semantic-like provider (char 3-grams + normalized tokens + cosine similarity)
// for unit tests and local retrieval ablations without requiring Python/network.
export class InMemorySemanticProvider {
  constructor(options = {}) {
    this.entries = new Map(); // remoteId -> { kind, content, vec }
    this.seq = 0;
    this.failMode = options.failMode || null;
    this.fingerprint = options.fingerprint || 'inmemory-ngram-cosine-v1';
    this.synonyms = options.synonyms || new Map();
  }

  _vectorize(text) {
    const clean = String(text || '').toLowerCase();
    const tokens = clean.match(/[\p{L}\p{N}]+/gu) ?? [];
    const vec = new Map();
    const add = (k, w) => vec.set(k, (vec.get(k) || 0) + w);
    for (const tok of tokens) {
      add(`w:${tok}`, 2.0);
      const mapped = this.synonyms.get(tok);
      if (mapped) {
        for (const syn of mapped) add(`w:${syn}`, 1.5);
      }
      if (tok.length >= 4) {
        for (let i = 0; i <= tok.length - 3; i++) {
          add(`g:${tok.slice(i, i + 3)}`, 0.45);
        }
      }
    }
    return vec;
  }

  _cosine(a, b) {
    if (!a.size || !b.size) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (const [k, v] of a) {
      na += v * v;
      const bv = b.get(k);
      if (bv) dot += v * bv;
    }
    for (const v of b.values()) nb += v * v;
    return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
  }

  async capabilities() {
    return {
      provider: 'inmemory_semantic',
      mode: 'semantic',
      fingerprint: this.fingerprint,
      supportsWingRoom: true,
      searchReturnsId: false,
      maxIndexChars: MAX_INDEX_CHARS,
      circuitOpen: false,
    };
  }

  async upsert(entry, existingRemoteId = null) {
    if (this.failMode === 'upsert') throw Error('injected_upsert_error');
    const remoteId = existingRemoteId && this.entries.has(existingRemoteId)
      ? existingRemoteId
      : `mem_${entry.kind}_${++this.seq}`;
    const content = formatIndexText(entry);
    const body = content.split('\n').slice(1).join('\n');
    this.entries.set(remoteId, { kind: entry.kind, content, vec: this._vectorize(body) });
    return { remoteId };
  }

  async remove(remoteId) {
    if (this.failMode === 'remove') throw Error('injected_remove_error');
    this.entries.delete(remoteId);
  }

  async listEntries(kind) {
    const out = [];
    for (const [remoteId, row] of this.entries) {
      if (row.kind !== kind) continue;
      out.push({ remoteId, marker: parseMarker(row.content), preview: row.content.slice(0, 200) });
    }
    return out;
  }

  injectRaw(kind, remoteId, content) {
    this.entries.set(remoteId, { kind, content, vec: this._vectorize(content) });
  }

  async search(query, { kind = 'claim', limit = 20, minScore = 0.05 } = {}) {
    if (this.failMode === 'search') {
      return { degraded: true, error: 'injected_search_error', hits: [] };
    }
    const qVec = this._vectorize(query);
    const scored = [];
    for (const [, row] of this.entries) {
      if (row.kind !== kind) continue;
      const parsed = parseMarker(row.content);
      if (!parsed || parsed.kind !== kind) continue;
      const sim = this._cosine(qVec, row.vec);
      if (sim < minScore) continue;
      scored.push({
        kind: parsed.kind,
        id: parsed.id,
        revision: parsed.revision,
        hashPrefix: parsed.hashPrefix,
        provider: 'inmemory_semantic',
        score: Number(sim.toFixed(4)),
        distance: Number((1 - sim).toFixed(4)),
      });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return {
      degraded: false,
      hits: scored.slice(0, limit).map((h, i) => ({ ...h, rank: i + 1 })),
    };
  }

  async close() {}
}
