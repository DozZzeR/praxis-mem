import { randomUUID } from 'node:crypto';
import { computeContentHash, MAX_INDEX_CHARS } from './provider.js';

export const syncDdl = `
  CREATE TABLE IF NOT EXISTS index_mapping (
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    synced_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (kind, object_id)
  );
  CREATE TABLE IF NOT EXISTS index_outbox (
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    op TEXT NOT NULL,
    desired_revision INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT DEFAULT NULL,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (kind, object_id)
  );
  CREATE TABLE IF NOT EXISTS index_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`;

const ACTIVE_CLAIM_STATUSES = new Set(['candidate', 'supported', 'adopted']);
const INACTIVE_PRACTICE_DECISIONS = new Set(['paused', 'retired']);

export class IndexSync {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec(syncDdl);
  }

  markDirty(kind, objectId, op, desiredRevision) {
    this.db.prepare(`
      INSERT INTO index_outbox(kind, object_id, op, desired_revision, attempts, last_error, updated_at)
      VALUES(?, ?, ?, ?, 0, NULL, CURRENT_TIMESTAMP)
      ON CONFLICT(kind, object_id) DO UPDATE SET
        op = excluded.op,
        desired_revision = CASE WHEN excluded.desired_revision >= index_outbox.desired_revision
          THEN excluded.desired_revision ELSE index_outbox.desired_revision END,
        attempts = 0,
        last_error = NULL,
        updated_at = CURRENT_TIMESTAMP
    `).run(kind, objectId, op, desiredRevision);
  }

  markClaimDirty(claimId) {
    const row = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(claimId);
    if (!row) return;
    const body = JSON.parse(row.body);
    const decision = body.kind === 'practice' ? this.store.practiceChoice(row.id, row.rev) : null;
    const active = ACTIVE_CLAIM_STATUSES.has(row.status) && !INACTIVE_PRACTICE_DECISIONS.has(decision);
    this.markDirty('claim', claimId, active ? 'upsert' : 'delete', row.rev);
  }

  markScopeDirty(scopeId) {
    const row = this.db.prepare('SELECT id, revision, archived FROM topic_scopes WHERE id=?').get(scopeId);
    if (!row) return;
    this.markDirty('scope', scopeId, row.archived ? 'delete' : 'upsert', row.revision);
  }

  buildClaimEntry(claimId) {
    const row = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(claimId);
    if (!row) return null;
    const body = JSON.parse(row.body);
    const decision = body.kind === 'practice' ? this.store.practiceChoice(row.id, row.rev) : null;
    if (!ACTIVE_CLAIM_STATUSES.has(row.status) || INACTIVE_PRACTICE_DECISIONS.has(decision)) {
      return null;
    }
    const topics = this.store.topics.getClaimTopics(claimId).map(t => t.path);
    const parts = [body.statement];
    if (body.required?.length) parts.push(`if: ${body.required.join(' ')}`);
    if (topics.length) parts.push(`topics: ${topics.join(' ')}`);
    const text = parts.join(' | ').slice(0, MAX_INDEX_CHARS - 80);
    return {
      kind: 'claim',
      id: row.id,
      revision: row.rev,
      text,
      contentHash: computeContentHash(text),
    };
  }

  buildScopeEntry(scopeId) {
    const row = this.db.prepare('SELECT * FROM topic_scopes WHERE id=?').get(scopeId);
    if (!row || row.archived) return null;
    const path = this.store.topics.getScopePath(scopeId);
    const aliases = this.store.topics.getAliases(scopeId);
    const parts = [path, row.display_name];
    if (row.description) parts.push(row.description);
    if (aliases.length) parts.push(`aliases: ${aliases.join(', ')}`);
    if (row.summary_text && !row.summary_dirty) parts.push(row.summary_text);
    const text = parts.join(' | ').slice(0, MAX_INDEX_CHARS - 80);
    return {
      kind: 'scope',
      id: row.id,
      revision: row.revision,
      text,
      contentHash: computeContentHash(text),
    };
  }

  buildEntry(kind, objectId) {
    return kind === 'scope' ? this.buildScopeEntry(objectId) : this.buildClaimEntry(objectId);
  }

  acquireLease(ownerId, ttlMs = 30000) {
    const now = Date.now();
    return this.store.transaction(() => {
      const row = this.db.prepare("SELECT value FROM index_meta WHERE key='sync_lease'").get();
      if (row) {
        const lease = JSON.parse(row.value);
        if (lease.owner !== ownerId && lease.expires_at > now) {
          return false;
        }
      }
      this.db.prepare(`
        INSERT INTO index_meta(key, value, updated_at) VALUES('sync_lease', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
      `).run(JSON.stringify({ owner: ownerId, expires_at: now + ttlMs }));
      return true;
    }, true);
  }

  releaseLease(ownerId) {
    this.store.transaction(() => {
      const row = this.db.prepare("SELECT value FROM index_meta WHERE key='sync_lease'").get();
      if (!row) return;
      const lease = JSON.parse(row.value);
      if (lease.owner === ownerId) {
        this.db.prepare("DELETE FROM index_meta WHERE key='sync_lease'").run();
      }
    }, true);
  }

  setMeta(key, value) {
    this.db.prepare(`
      INSERT INTO index_meta(key, value, updated_at) VALUES(?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP
    `).run(key, String(value));
  }

  getMeta(key) {
    return this.db.prepare('SELECT value FROM index_meta WHERE key=?').get(key)?.value ?? null;
  }

  async _findOrphanRemoteId(provider, kind, objectId) {
    if (typeof provider.listEntries !== 'function') return null;
    const entries = await provider.listEntries(kind);
    const matching = entries.filter(e => e.marker && e.marker.kind === kind && e.marker.id === objectId);
    if (!matching.length) return null;
    // Remove duplicate orphans if any, keep the first for update
    for (let i = 1; i < matching.length; i++) {
      await provider.remove(matching[i].remoteId);
    }
    return matching[0].remoteId;
  }

  async flush(provider, { maxItems = 100, maxAttempts = 5, leaseOwner = randomUUID(), leaseTtlMs = 30000, reconcileOrphans = true } = {}) {
    if (!this.acquireLease(leaseOwner, leaseTtlMs)) {
      return { skipped_locked: true, processed: 0, succeeded: 0, failed: 0 };
    }
    const caps = await provider.capabilities();
    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    try {
      const rows = this.db.prepare(`
        SELECT * FROM index_outbox
        WHERE attempts < ?
        ORDER BY updated_at ASC, kind ASC, object_id ASC
        LIMIT ?
      `).all(maxAttempts, maxItems);

      for (const job of rows) {
        processed++;
        const desired = this.buildEntry(job.kind, job.object_id);
        const mapping = this.db.prepare('SELECT * FROM index_mapping WHERE kind=? AND object_id=?').get(job.kind, job.object_id);
        try {
          if (!desired) {
            // Delete from remote index (and recover orphan if crash happened before mapping write)
            let targetRemoteId = mapping?.remote_id ?? null;
            if (!targetRemoteId && reconcileOrphans) {
              targetRemoteId = await this._findOrphanRemoteId(provider, job.kind, job.object_id);
            }
            if (targetRemoteId) await provider.remove(targetRemoteId);
            this.store.transaction(() => {
              this.db.prepare('DELETE FROM index_mapping WHERE kind=? AND object_id=?').run(job.kind, job.object_id);
              // CAS: only clear outbox if desired_revision did not advance while I/O was in flight
              this.db.prepare(
                'DELETE FROM index_outbox WHERE kind=? AND object_id=? AND desired_revision=?',
              ).run(job.kind, job.object_id, job.desired_revision);
            });
            succeeded++;
          } else {
            // Upsert into remote index (recovering orphan on crash between remote write and mapping commit)
            let remoteId = mapping?.remote_id ?? null;
            if (!remoteId && reconcileOrphans) {
              remoteId = await this._findOrphanRemoteId(provider, job.kind, job.object_id);
            }
            // Skip remote write if mapping already matches exact revision & contentHash
            if (mapping && mapping.revision === desired.revision && mapping.content_hash === desired.contentHash) {
              this.store.transaction(() => {
                this.db.prepare(
                  'DELETE FROM index_outbox WHERE kind=? AND object_id=? AND desired_revision=?',
                ).run(job.kind, job.object_id, job.desired_revision);
              });
              succeeded++;
              continue;
            }
            const res = await provider.upsert(desired, remoteId);
            this.store.transaction(() => {
              // Always record mapping for the written revision unless a newer revision is already mapped
              const currentMap = this.db.prepare('SELECT revision FROM index_mapping WHERE kind=? AND object_id=?').get(job.kind, job.object_id);
              if (!currentMap || desired.revision >= currentMap.revision) {
                this.db.prepare(`
                  INSERT INTO index_mapping(kind, object_id, revision, content_hash, remote_id, provider, synced_at)
                  VALUES(?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                  ON CONFLICT(kind, object_id) DO UPDATE SET
                    revision=excluded.revision,
                    content_hash=excluded.content_hash,
                    remote_id=excluded.remote_id,
                    provider=excluded.provider,
                    synced_at=CURRENT_TIMESTAMP
                `).run(job.kind, job.object_id, desired.revision, desired.contentHash, res.remoteId, caps.provider);
              }
              // CAS: only clear outbox if desired_revision did not advance while remote write was in flight!
              this.db.prepare(
                'DELETE FROM index_outbox WHERE kind=? AND object_id=? AND desired_revision=?',
              ).run(job.kind, job.object_id, job.desired_revision);
            });
            succeeded++;
          }
        } catch (err) {
          failed++;
          const safeErr = String(err.message || 'sync_error').slice(0, 160);
          this.store.transaction(() => {
            this.db.prepare(
              'UPDATE index_outbox SET attempts=attempts+1, last_error=?, updated_at=CURRENT_TIMESTAMP WHERE kind=? AND object_id=?',
            ).run(safeErr, job.kind, job.object_id);
          });
        }
      }
      if (succeeded > 0 || processed === 0) {
        this.store.transaction(() => {
          this.setMeta('last_sync_at', new Date().toISOString());
          if (caps.fingerprint) this.setMeta('backend_fingerprint', caps.fingerprint);
        });
      }
      return { skipped_locked: false, processed, succeeded, failed };
    } finally {
      this.releaseLease(leaseOwner);
    }
  }

  async rebuild(provider, { leaseOwner = randomUUID() } = {}) {
    if (!this.acquireLease(leaseOwner, 120000)) {
      throw Error('sync_lease_held');
    }
    let deletedRemote = 0;
    let skippedForeign = 0;
    try {
      // Remove ONLY remote entries bearing TrialMem's TMIDX1 marker — never touch foreign drawers!
      for (const kind of ['claim', 'scope']) {
        const remote = await provider.listEntries(kind);
        for (const item of remote) {
          if (!item.marker) {
            skippedForeign++;
            continue;
          }
          await provider.remove(item.remoteId);
          deletedRemote++;
        }
      }

      // Reset local mapping/outbox and enqueue all current active claims and non-archived scopes
      this.store.transaction(() => {
        this.db.prepare('DELETE FROM index_mapping').run();
        this.db.prepare('DELETE FROM index_outbox').run();
        const claims = this.db.prepare('SELECT id FROM current_claim').all();
        for (const c of claims) {
          const entry = this.buildClaimEntry(c.id);
          if (entry) this.markDirty('claim', c.id, 'upsert', entry.revision);
        }
        const scopes = this.db.prepare('SELECT id FROM topic_scopes WHERE archived=0').all();
        for (const s of scopes) {
          const entry = this.buildScopeEntry(s.id);
          if (entry) this.markDirty('scope', s.id, 'upsert', entry.revision);
        }
      });
    } finally {
      this.releaseLease(leaseOwner);
    }

    const totalPending = this.db.prepare('SELECT count(*) AS n FROM index_outbox').get().n;
    const flushed = await this.flush(provider, { maxItems: Math.max(100, totalPending + 10), reconcileOrphans: false });
    return { deleted_remote: deletedRemote, skipped_foreign: skippedForeign, ...flushed };
  }

  // Strict stale & authority gating against SQLite (ADR-01 / §7.3)
  validateHits(hits) {
    const valid = [];
    const rejected = [];
    const seen = new Set();
    for (const hit of hits) {
      const dedupKey = `${hit.kind}:${hit.id}`;
      if (seen.has(dedupKey)) {
        rejected.push({ kind: hit.kind, id: hit.id, revision: hit.revision, reason: 'duplicate_hit' });
        continue;
      }
      const entry = this.buildEntry(hit.kind, hit.id);
      if (!entry) {
        rejected.push({ kind: hit.kind, id: hit.id, revision: hit.revision, reason: 'missing_or_inactive_in_sqlite' });
        continue;
      }
      if (hit.revision !== entry.revision) {
        rejected.push({ kind: hit.kind, id: hit.id, revision: hit.revision, expected_revision: entry.revision, reason: 'stale_revision' });
        continue;
      }
      if (hit.hashPrefix && !entry.contentHash.startsWith(hit.hashPrefix)) {
        rejected.push({ kind: hit.kind, id: hit.id, revision: hit.revision, reason: 'stale_content_hash' });
        continue;
      }
      seen.add(dedupKey);
      valid.push({ ...hit, authoritative_entry: entry });
    }
    return { valid, rejected };
  }

  status(provider = null) {
    const pending = this.db.prepare('SELECT count(*) AS n FROM index_outbox WHERE attempts = 0').get().n;
    const failed = this.db.prepare('SELECT count(*) AS n FROM index_outbox WHERE attempts > 0').get().n;
    const mapped_claims = this.db.prepare("SELECT count(*) AS n FROM index_mapping WHERE kind='claim'").get().n;
    const mapped_scopes = this.db.prepare("SELECT count(*) AS n FROM index_mapping WHERE kind='scope'").get().n;
    return {
      pending,
      failed,
      mapped_claims,
      mapped_scopes,
      last_sync_at: this.getMeta('last_sync_at'),
      backend_fingerprint: this.getMeta('backend_fingerprint'),
      degraded: provider && typeof provider.isCircuitOpen === 'function' ? provider.isCircuitOpen() : false,
    };
  }
}
