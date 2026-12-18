import { randomUUID } from 'node:crypto';

export const topicDdl = `
  CREATE TABLE IF NOT EXISTS topic_scopes (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES topic_scopes(id) ON DELETE RESTRICT,
    slug TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    summary_text TEXT DEFAULT NULL,
    summary_source TEXT DEFAULT NULL,
    summary_dirty INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    archived INTEGER NOT NULL DEFAULT 0,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    updated TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX IF NOT EXISTS topic_scopes_root_slug
    ON topic_scopes(slug) WHERE parent_id IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS topic_scopes_child_slug
    ON topic_scopes(parent_id, slug) WHERE parent_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS topic_scopes_parent ON topic_scopes(parent_id, slug);
  CREATE TABLE IF NOT EXISTS scope_aliases (
    scope_id TEXT NOT NULL REFERENCES topic_scopes(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    normalized TEXT NOT NULL,
    PRIMARY KEY (scope_id, normalized)
  );
  CREATE INDEX IF NOT EXISTS scope_aliases_norm ON scope_aliases(normalized);
  CREATE TABLE IF NOT EXISTS claim_topics (
    claim_id TEXT NOT NULL,
    scope_id TEXT NOT NULL REFERENCES topic_scopes(id) ON DELETE RESTRICT,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (claim_id, scope_id)
  );
  CREATE INDEX IF NOT EXISTS claim_topics_scope ON claim_topics(scope_id, claim_id);
  CREATE VIRTUAL TABLE IF NOT EXISTS topic_search USING fts5(
    scope_id UNINDEXED,
    path_text,
    display_name,
    description,
    aliases,
    summary_text
  );
`;

const SLUG_RE = /^[\p{L}\p{N}_-]{1,64}$/u;
const MAX_TREE_DEPTH = 32;

export function normalizeAlias(alias) {
  return String(alias).trim().toLowerCase().replace(/\s+/g, ' ');
}

export function extractTokens(text) {
  return [...new Set(String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
}

export function buildFtsQuery(query, { prefix = false } = {}) {
  const terms = extractTokens(query);
  if (!terms.length) return '';
  return terms
    .map(w => (prefix && w.length >= 3 ? `"${w}"*` : `"${w}"`))
    .join(' OR ');
}

export class TopicIndex {
  constructor(db, { onScopeChanged, onClaimTopicsChanged, sharingMode = 'isolated' } = {}) {
    this.db = db;
    this.onScopeChanged = onScopeChanged || null;
    this.onClaimTopicsChanged = onClaimTopicsChanged || null;
    this.sharingMode = sharingMode;
    this.db.exec(topicDdl);
  }

  validateSlug(slug) {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
      throw Error('invalid_scope_slug');
    }
    return slug;
  }

  getScopeRow(scopeId) {
    return this.db.prepare('SELECT * FROM topic_scopes WHERE id=?').get(scopeId);
  }

  requireScope(scopeId, { allowArchived = true } = {}) {
    const row = this.getScopeRow(scopeId);
    if (!row) throw Error('unknown_scope');
    if (!allowArchived && row.archived) throw Error('archived_scope');
    return row;
  }

  getScopePath(scopeId) {
    const rows = this.db.prepare(`
      WITH RECURSIVE anc(id, parent_id, slug, depth) AS (
        SELECT id, parent_id, slug, 0 FROM topic_scopes WHERE id=?
        UNION ALL
        SELECT t.id, t.parent_id, t.slug, anc.depth + 1
        FROM topic_scopes t JOIN anc ON t.id = anc.parent_id
        WHERE anc.depth < ?
      )
      SELECT slug FROM anc ORDER BY depth DESC
    `).all(scopeId, MAX_TREE_DEPTH);
    if (!rows.length) throw Error('unknown_scope');
    return rows.map(r => r.slug).join('/');
  }

  getAncestorIds(scopeId) {
    const rows = this.db.prepare(`
      WITH RECURSIVE anc(id, parent_id, depth) AS (
        SELECT id, parent_id, 0 FROM topic_scopes WHERE id=?
        UNION ALL
        SELECT t.id, t.parent_id, anc.depth + 1
        FROM topic_scopes t JOIN anc ON t.id = anc.parent_id
        WHERE anc.depth < ?
      )
      SELECT id FROM anc
    `).all(scopeId, MAX_TREE_DEPTH);
    return rows.map(r => r.id);
  }

  getDescendantIds(scopeIds) {
    const unique = [...new Set(scopeIds)];
    if (!unique.length) return [];
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db.prepare(`
      WITH RECURSIVE desc_tree(id, depth) AS (
        SELECT id, 0 FROM topic_scopes WHERE id IN (${placeholders})
        UNION ALL
        SELECT t.id, d.depth + 1
        FROM topic_scopes t JOIN desc_tree d ON t.parent_id = d.id
        WHERE d.depth < ?
      )
      SELECT DISTINCT id FROM desc_tree
    `).all(...unique, MAX_TREE_DEPTH);
    return rows.map(r => r.id);
  }

  getAliases(scopeId) {
    return this.db.prepare('SELECT alias FROM scope_aliases WHERE scope_id=? ORDER BY alias').all(scopeId).map(r => r.alias);
  }

  replaceAliases(scopeId, aliases) {
    this.db.prepare('DELETE FROM scope_aliases WHERE scope_id=?').run(scopeId);
    const ins = this.db.prepare('INSERT OR IGNORE INTO scope_aliases(scope_id, alias, normalized) VALUES(?,?,?)');
    for (const raw of aliases) {
      const trimmed = String(raw).trim();
      const norm = normalizeAlias(trimmed);
      if (!norm) continue;
      ins.run(scopeId, trimmed, norm);
    }
  }

  refreshSearchIndex(scopeId) {
    const row = this.getScopeRow(scopeId);
    this.db.prepare('DELETE FROM topic_search WHERE scope_id=?').run(scopeId);
    if (!row || row.archived) return;
    const path = this.getScopePath(scopeId);
    const pathWords = path.replace(/[/_-]+/g, ' ');
    const aliases = this.getAliases(scopeId).join(' ');
    const summary = row.summary_dirty ? '' : (row.summary_text || '');
    this.db.prepare(
      'INSERT INTO topic_search(scope_id, path_text, display_name, description, aliases, summary_text) VALUES(?,?,?,?,?,?)',
    ).run(scopeId, `${path} ${pathWords}`, row.display_name, row.description, aliases, summary);
  }

  refreshSubtreeIndex(scopeId) {
    const ids = this.getDescendantIds([scopeId]);
    for (const id of ids) {
      this.refreshSearchIndex(id);
      if (this.onScopeChanged) this.onScopeChanged(id);
    }
  }

  markAncestorsDirty(scopeId) {
    const anc = this.getAncestorIds(scopeId);
    if (!anc.length) return;
    const stmt = this.db.prepare('UPDATE topic_scopes SET summary_dirty=1 WHERE id=? AND summary_text IS NOT NULL');
    for (const id of anc) {
      const info = stmt.run(id);
      if (info.changes > 0) this.refreshSearchIndex(id);
    }
  }

  markClaimScopesDirty(claimId) {
    const rows = this.db.prepare('SELECT scope_id FROM claim_topics WHERE claim_id=?').all(claimId);
    for (const r of rows) this.markAncestorsDirty(r.scope_id);
  }

  createScope({
    id,
    parent_id = null,
    slug,
    display_name,
    description = '',
    aliases = [],
    summary_text = null,
    summary_source = null,
  }) {
    this.validateSlug(slug);
    if (parent_id !== null && parent_id !== undefined) {
      this.requireScope(parent_id, { allowArchived: false });
      const depth = this.getAncestorIds(parent_id).length;
      if (depth >= MAX_TREE_DEPTH) throw Error('max_scope_depth_exceeded');
    } else {
      parent_id = null;
    }
    const scopeId = id ? String(id).trim() : randomUUID();
    if (!scopeId || scopeId.length > 128) throw Error('invalid_scope_id');
    const name = (display_name && String(display_name).trim()) || slug;
    try {
      this.db.prepare(`
        INSERT INTO topic_scopes(id, parent_id, slug, display_name, description, summary_text, summary_source, summary_dirty, revision, archived)
        VALUES(?,?,?,?,?,?,?,0,1,0)
      `).run(scopeId, parent_id, slug, name, String(description || '').trim(), summary_text ?? null, summary_source ?? null);
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) throw Error('duplicate_scope_slug');
      throw err;
    }
    if (aliases?.length) this.replaceAliases(scopeId, aliases);
    this.refreshSearchIndex(scopeId);
    if (parent_id) this.markAncestorsDirty(parent_id);
    if (this.onScopeChanged) this.onScopeChanged(scopeId);
    return this.describeScope({ scope_id: scopeId, include_children: false, include_summary: true });
  }

  updateScope(scopeId, patch) {
    const row = this.requireScope(scopeId);
    const display_name = patch.display_name !== undefined ? String(patch.display_name).trim() || row.slug : row.display_name;
    const description = patch.description !== undefined ? String(patch.description).trim() : row.description;
    const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : row.archived;
    let summary_text = row.summary_text;
    let summary_source = row.summary_source;
    let summary_dirty = row.summary_dirty;
    if (patch.summary_text !== undefined) {
      summary_text = patch.summary_text;
      summary_source = patch.summary_source ?? row.summary_source ?? 'manual';
      summary_dirty = 0;
    }
    const nextRev = row.revision + 1;
    this.db.prepare(`
      UPDATE topic_scopes
      SET display_name=?, description=?, summary_text=?, summary_source=?, summary_dirty=?, archived=?, revision=?, updated=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(display_name, description, summary_text, summary_source, summary_dirty, archived, nextRev, scopeId);
    if (patch.aliases !== undefined) this.replaceAliases(scopeId, patch.aliases);
    this.refreshSearchIndex(scopeId);
    if (this.onScopeChanged) this.onScopeChanged(scopeId);
    return this.describeScope({ scope_id: scopeId, include_children: false, include_summary: true });
  }

  renameScope(scopeId, newSlug, newDisplayName) {
    const row = this.requireScope(scopeId);
    this.validateSlug(newSlug);
    const displayName = newDisplayName !== undefined ? String(newDisplayName).trim() || newSlug : row.display_name;
    try {
      this.db.prepare(`
        UPDATE topic_scopes
        SET slug=?, display_name=?, revision=revision+1, updated=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(newSlug, displayName, scopeId);
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) throw Error('duplicate_scope_slug');
      throw err;
    }
    this.refreshSubtreeIndex(scopeId);
    return this.describeScope({ scope_id: scopeId, include_children: false, include_summary: true });
  }

  moveScope(scopeId, newParentId) {
    const row = this.requireScope(scopeId);
    const targetParent = newParentId ?? null;
    if (targetParent === scopeId) throw Error('scope_cycle');
    if (targetParent !== null) {
      this.requireScope(targetParent, { allowArchived: false });
      const descendants = new Set(this.getDescendantIds([scopeId]));
      if (descendants.has(targetParent)) throw Error('scope_cycle');
      const targetDepth = this.getAncestorIds(targetParent).length;
      if (targetDepth >= MAX_TREE_DEPTH) throw Error('max_scope_depth_exceeded');
    }
    const oldParent = row.parent_id;
    try {
      this.db.prepare(`
        UPDATE topic_scopes
        SET parent_id=?, revision=revision+1, updated=CURRENT_TIMESTAMP
        WHERE id=?
      `).run(targetParent, scopeId);
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) throw Error('duplicate_scope_slug');
      throw err;
    }
    if (oldParent) this.markAncestorsDirty(oldParent);
    if (targetParent) this.markAncestorsDirty(targetParent);
    this.refreshSubtreeIndex(scopeId);
    return this.describeScope({ scope_id: scopeId, include_children: false, include_summary: true });
  }

  setClaimTopics(claimId, topicIds) {
    const exists = this.db.prepare('SELECT 1 FROM current_claim WHERE id=?').get(claimId);
    if (!exists) throw Error('unknown_claim');
    const unique = [...new Set(topicIds)];
    for (const sid of unique) this.requireScope(sid, { allowArchived: false });
    const oldScopes = this.db.prepare('SELECT scope_id FROM claim_topics WHERE claim_id=?').all(claimId).map(r => r.scope_id);
    this.db.prepare('DELETE FROM claim_topics WHERE claim_id=?').run(claimId);
    const ins = this.db.prepare('INSERT INTO claim_topics(claim_id, scope_id) VALUES(?,?)');
    for (const sid of unique) ins.run(claimId, sid);
    for (const sid of new Set([...oldScopes, ...unique])) this.markAncestorsDirty(sid);
    if (this.onClaimTopicsChanged) this.onClaimTopicsChanged(claimId);
    return this.getClaimTopics(claimId);
  }

  getClaimTopics(claimId) {
    const rows = this.db.prepare(`
      SELECT t.id, t.slug, t.display_name
      FROM claim_topics ct JOIN topic_scopes t ON t.id = ct.scope_id
      WHERE ct.claim_id=?
      ORDER BY t.slug, t.id
    `).all(claimId);
    return rows.map(r => ({ id: r.id, path: this.getScopePath(r.id), display_name: r.display_name }));
  }

  countActiveClaims(scopeIds, agentId = null) {
    if (!scopeIds.length) return 0;
    const placeholders = scopeIds.map(() => '?').join(',');
    const isShared = this.sharingMode === 'shared';
    const ownerClause = isShared ? '' : ' AND (o.agent IS NULL OR o.agent=?)';
    const params = isShared ? [...scopeIds] : [...scopeIds, agentId ?? null];
    const row = this.db.prepare(`
      SELECT count(DISTINCT ct.claim_id) AS n
      FROM claim_topics ct
      JOIN current_claim v ON v.id = ct.claim_id
      LEFT JOIN practice_owner o ON o.id = v.id
      LEFT JOIN practice_choice pc ON pc.id = v.id AND pc.rev = v.rev
      WHERE ct.scope_id IN (${placeholders})
        AND v.status IN ('candidate','supported','adopted')${ownerClause}
        AND (json_extract(v.body,'$.kind')!='practice' OR COALESCE(pc.decision, CASE WHEN v.status='adopted' THEN 'adopted' ELSE 'trial' END) NOT IN ('paused','retired'))
    `).get(...params);
    return row?.n ?? 0;
  }

  hasChildren(scopeId, includeArchived = false) {
    const sql = includeArchived
      ? 'SELECT 1 FROM topic_scopes WHERE parent_id=? LIMIT 1'
      : 'SELECT 1 FROM topic_scopes WHERE parent_id=? AND archived=0 LIMIT 1';
    return Boolean(this.db.prepare(sql).get(scopeId));
  }

  listScopes({ parent_id = null, include_description = false, include_archived = false, limit = 20, cursor = null, agent_id = null } = {}) {
    if (parent_id !== null && parent_id !== undefined) {
      this.requireScope(parent_id, { allowArchived: include_archived });
    }
    let afterSlug = null;
    let afterId = null;
    if (cursor) {
      const idx = cursor.indexOf('|');
      if (idx <= 0) throw Error('invalid_cursor');
      afterSlug = cursor.slice(0, idx);
      afterId = cursor.slice(idx + 1);
    }
    const where = [];
    const params = [];
    if (parent_id === null || parent_id === undefined) {
      where.push('parent_id IS NULL');
    } else {
      where.push('parent_id = ?');
      params.push(parent_id);
    }
    if (!include_archived) where.push('archived = 0');
    if (afterSlug !== null) {
      where.push('(slug > ? OR (slug = ? AND id > ?))');
      params.push(afterSlug, afterSlug, afterId);
    }
    params.push(limit + 1);
    const rows = this.db.prepare(`
      SELECT * FROM topic_scopes
      WHERE ${where.join(' AND ')}
      ORDER BY slug ASC, id ASC
      LIMIT ?
    `).all(...params);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = page.map(r => {
      const descendants = this.getDescendantIds([r.id]);
      const item = {
        id: r.id,
        parent_id: r.parent_id,
        slug: r.slug,
        path: this.getScopePath(r.id),
        display_name: r.display_name,
        claim_count: this.countActiveClaims(descendants, agent_id),
        direct_claim_count: this.countActiveClaims([r.id], agent_id),
        has_children: this.hasChildren(r.id, include_archived),
        revision: r.revision,
      };
      if (include_description) item.description = r.description;
      if (include_archived) item.archived = Boolean(r.archived);
      return item;
    });
    const last = page.at(-1);
    return {
      items,
      next_cursor: hasMore && last ? `${last.slug}|${last.id}` : null,
    };
  }

  describeScope({ scope_id, include_children = false, include_summary = true, agent_id = null }) {
    const row = this.requireScope(scope_id);
    const descendants = this.getDescendantIds([row.id]);
    const result = {
      id: row.id,
      parent_id: row.parent_id,
      slug: row.slug,
      path: this.getScopePath(row.id),
      display_name: row.display_name,
      description: row.description,
      aliases: this.getAliases(row.id),
      revision: row.revision,
      archived: Boolean(row.archived),
      claim_count: this.countActiveClaims(descendants, agent_id),
      direct_claim_count: this.countActiveClaims([row.id], agent_id),
      has_children: this.hasChildren(row.id, false),
    };
    if (include_summary) {
      result.summary_text = row.summary_text;
      result.summary_source = row.summary_source;
      result.summary_dirty = Boolean(row.summary_dirty);
    }
    if (include_children) {
      result.children = this.listScopes({
        parent_id: row.id,
        include_description: true,
        include_archived: false,
        limit: 50,
        agent_id,
      }).items;
    }
    return result;
  }

  searchScopes({ query, limit = 10, agent_id = null } = {}) {
    const match = buildFtsQuery(query, { prefix: true });
    if (!match) return { items: [] };
    const rows = this.db.prepare(`
      SELECT ts.scope_id, bm25(topic_search, 3.0, 2.5, 1.5, 2.5, 1.0) AS rank_score, t.*
      FROM topic_search ts
      JOIN topic_scopes t ON t.id = ts.scope_id
      WHERE topic_search MATCH ? AND t.archived = 0
      ORDER BY rank_score ASC, t.id ASC
      LIMIT ?
    `).all(match, limit);
    return {
      items: rows.map((r, idx) => ({
        id: r.id,
        path: this.getScopePath(r.id),
        display_name: r.display_name,
        description: r.description,
        aliases: this.getAliases(r.id),
        claim_count: this.countActiveClaims(this.getDescendantIds([r.id]), agent_id),
        rank: idx + 1,
        score: Number((-r.rank_score).toFixed(4)),
        provider: 'fts',
      })),
    };
  }

  resolveFilterScopeIds(topicIds, includeDescendants = true) {
    if (!topicIds?.length) return null;
    for (const sid of topicIds) this.requireScope(sid, { allowArchived: true });
    return includeDescendants ? this.getDescendantIds(topicIds) : [...new Set(topicIds)];
  }

  /**
   * Resolve a natural scope reference (exact ID, full path, slug, display_name, or alias).
   * Returns { status: 'unique', scope } | { status: 'ambiguous', matches } | { status: 'not_found', suggestions }.
   */
  resolveScopeRef(rawRef, { allowArchived = false, agentId = null } = {}) {
    const ref = String(rawRef || '').trim().replace(/^\/+|\/+$/g, '');
    if (!ref) return { status: 'not_found', suggestions: [] };
    const archivedClause = allowArchived ? '' : 'WHERE archived = 0';
    const formatScope = row => ({
      id: row.id,
      path: this.getScopePath(row.id),
      slug: row.slug,
      display_name: row.display_name,
      description: row.description,
      aliases: this.getAliases(row.id),
      claim_count: this.countActiveClaims(this.getDescendantIds([row.id]), agentId),
    });

    // 1. Exact ID match
    const byId = this.db.prepare(
      `SELECT * FROM topic_scopes WHERE id = ?${allowArchived ? '' : ' AND archived = 0'}`,
    ).get(ref);
    if (byId) return { status: 'unique', scope: formatScope(byId) };

    const lower = ref.toLowerCase();
    const allRows = this.db.prepare(`SELECT * FROM topic_scopes ${archivedClause} ORDER BY id`).all();

    // 2. Exact full path match (case-insensitive)
    const pathMatches = [];
    for (const row of allRows) {
      if (this.getScopePath(row.id).toLowerCase() === lower) pathMatches.push(formatScope(row));
    }
    if (pathMatches.length === 1) return { status: 'unique', scope: pathMatches[0] };
    if (pathMatches.length > 1) return { status: 'ambiguous', matches: pathMatches };

    // 3. Exact slug, display_name, or alias match (case-insensitive)
    const exactMatches = new Map();
    for (const row of allRows) {
      if (row.slug.toLowerCase() === lower || row.display_name.toLowerCase() === lower) {
        exactMatches.set(row.id, formatScope(row));
        continue;
      }
      const aliases = this.getAliases(row.id);
      if (aliases.some(a => a.toLowerCase() === lower)) {
        exactMatches.set(row.id, formatScope(row));
      }
    }
    const list = [...exactMatches.values()];
    if (list.length === 1) return { status: 'unique', scope: list[0] };
    if (list.length > 1) return { status: 'ambiguous', matches: list };

    // 4. Not found -> provide FTS suggestions (do NOT silently widen strict filters)
    const suggestions = this.searchScopes({ query: ref, limit: 5, agent_id: agentId }).items;
    return { status: 'not_found', suggestions };
  }

  /**
   * Resolve soft topic hints (ID, path, slug, or alias) without throwing on unknown hints.
   * Never used for hard topic_ids filtering.
   */
  resolveSoftScopeIds(refs, includeDescendants = true) {
    if (!refs?.length) return [];
    const ids = [];
    for (const ref of refs) {
      const res = this.resolveScopeRef(ref, { allowArchived: true });
      if (res.status === 'unique') ids.push(res.scope.id);
    }
    if (!ids.length) return [];
    return includeDescendants ? this.getDescendantIds(ids) : [...new Set(ids)];
  }
}
