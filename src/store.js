import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { schemas } from './schema.js';
import { applicability, summarize } from './evidence.js';
import { TopicIndex } from './topics.js';
import { IndexSync } from './sync.js';
import { resolveSharingMode } from './identity.js';
import { TOKEN_ESTIMATOR, deduplicateItems, estimateTokens, projectBatch, projectCompact } from './projection.js';

const ddl = `
  CREATE TABLE IF NOT EXISTS episode (
    id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL, root TEXT NOT NULL,
    parent TEXT REFERENCES episode(id), origin TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS version (
    id TEXT, rev INTEGER, body TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id,rev)
  );
  CREATE VIEW IF NOT EXISTS current_claim AS
    SELECT v.* FROM version v WHERE v.rev=(SELECT max(rev) FROM version WHERE id=v.id);
  CREATE TABLE IF NOT EXISTS evidence (
    id TEXT, rev INTEGER, episode TEXT REFERENCES episode(id), polarity TEXT NOT NULL, why TEXT NOT NULL,
    PRIMARY KEY(id,rev,episode,polarity), FOREIGN KEY(id,rev) REFERENCES version(id,rev)
  );
  CREATE TABLE IF NOT EXISTS application (
    id TEXT, rev INTEGER, episode TEXT REFERENCES episode(id), action TEXT, result TEXT,
    created TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(id,rev) REFERENCES version(id,rev)
  );
  CREATE TABLE IF NOT EXISTS request (key TEXT PRIMARY KEY, digest TEXT NOT NULL, response TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS practice_owner (
    id TEXT PRIMARY KEY, agent TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS practice_owner_agent ON practice_owner(agent,id);
  CREATE TABLE IF NOT EXISTS practice_choice (
    id TEXT, rev INTEGER, decision TEXT NOT NULL, PRIMARY KEY(id,rev),
    FOREIGN KEY(id,rev) REFERENCES version(id,rev)
  );
  CREATE TABLE IF NOT EXISTS evidence_context (
    id TEXT, rev INTEGER, episode TEXT, polarity TEXT, context TEXT NOT NULL, fit TEXT NOT NULL,
    PRIMARY KEY(id,rev,episode,polarity),
    FOREIGN KEY(id,rev,episode,polarity) REFERENCES evidence(id,rev,episode,polarity)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS claim_search USING fts5(id UNINDEXED,rev UNINDEXED,words);
  CREATE TABLE IF NOT EXISTS claim_code (
    code INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id TEXT UNIQUE NOT NULL
  );
  CREATE TABLE IF NOT EXISTS version_author (
    id TEXT, rev INTEGER, agent TEXT NOT NULL,
    PRIMARY KEY(id, rev),
    FOREIGN KEY(id, rev) REFERENCES version(id, rev)
  );
`;

export function defaultPath() {
  return process.env.TRIALMEM_DB || '.trialmem/memory.sqlite';
}

export class Store {
  constructor(path = defaultPath(), options = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.sharingMode = resolveSharingMode(
      options.sharingMode ?? process.env.TRIALMEM_SHARING_MODE ?? process.env.PRAXIS_SHARING_MODE ?? 'isolated',
    );
    this._nextId = typeof options.idGenerator === 'function' ? options.idGenerator : randomUUID;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    this.db.exec(ddl);
    this._backfillClaimCodes();
    this.topics = new TopicIndex(this.db, {
      onScopeChanged: id => this.indexSync?.markScopeDirty(id),
      onClaimTopicsChanged: id => this.indexSync?.markClaimDirty(id),
      sharingMode: this.sharingMode,
    });
    this.indexSync = new IndexSync(this);
    this.traceSink = options.traceSink ?? (process.env.TRIALMEM_TRACE_FILE
      ? event => {
        const file = process.env.TRIALMEM_TRACE_FILE;
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, JSON.stringify(event) + '\n', 'utf8');
      }
      : null);
  }
  close() { this.db.close(); }
  _backfillClaimCodes() {
    const missing = this.db.prepare(`
      SELECT DISTINCT v.id FROM version v
      LEFT JOIN claim_code cc ON cc.claim_id = v.id
      WHERE cc.claim_id IS NULL
      ORDER BY v.id ASC
    `).all();
    const ins = this.db.prepare('INSERT OR IGNORE INTO claim_code(claim_id) VALUES(?)');
    for (const row of missing) ins.run(row.id);
  }
  ensureClaimCode(claimId) {
    const existing = this.db.prepare('SELECT code FROM claim_code WHERE claim_id=?').get(claimId);
    if (existing) return `C${existing.code}`;
    const info = this.db.prepare('INSERT INTO claim_code(claim_id) VALUES(?)').run(claimId);
    return `C${info.lastInsertRowid}`;
  }
  shortRef(claimId) {
    const row = this.db.prepare('SELECT code FROM claim_code WHERE claim_id=?').get(claimId);
    return row ? `C${row.code}` : claimId;
  }
  resolveClaimId(ref) {
    if (typeof ref === 'string' && /^C([1-9]\d*)$/.test(ref)) {
      const code = Number(ref.slice(1));
      const row = this.db.prepare('SELECT claim_id FROM claim_code WHERE code=?').get(code);
      if (!row) throw Error('unknown_claim');
      return row.claim_id;
    }
    return ref;
  }
  // Admin scope operations (not exposed via MCP tools directly)
  createScope(opts) { return this.transaction(() => this.topics.createScope(opts)); }
  updateScope(scopeId, patch) { return this.transaction(() => this.topics.updateScope(scopeId, patch)); }
  renameScope(scopeId, slug, displayName) { return this.transaction(() => this.topics.renameScope(scopeId, slug, displayName)); }
  moveScope(scopeId, newParentId) { return this.transaction(() => this.topics.moveScope(scopeId, newParentId)); }
  setClaimTopics(claimId, topicIds) { return this.transaction(() => this.topics.setClaimTopics(this.resolveClaimId(claimId), topicIds)); }
  transaction(fn, write = true) {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  call(tool, input, meta = {}) {
    const args = schemas[tool].parse(input);
    const writeMeta = {
      authorAgent: meta?.authorAgent ? String(meta.authorAgent).trim() : null,
      trustedHost: meta?.trustedHost !== false,
    };
    return this.transaction(() => {
      if (tool === 'inspect') return this.inspect(args.claim_id, args.version);
      if (tool === 'recall') return this.recall(args);
      if (tool === 'recall_batch') return this.recallBatch(args);
      if (tool === 'get_profile') return this.profile(args);
      if (tool === 'list_scopes') return this.topics.listScopes(args);
      if (tool === 'search_scopes') return this.topics.searchScopes(args);
      if (tool === 'describe_scope') return this.topics.describeScope(args);
      if (tool === 'review_queue') return this.db.prepare(
        "SELECT id,rev,status,json_extract(body,'$.statement') statement FROM current_claim WHERE status IN ('candidate','contested') ORDER BY created,id LIMIT ?"
      ).all(args.limit);
      const digest = createHash('sha256').update(JSON.stringify([tool,args])).digest('hex');
      const prior = this.db.prepare('SELECT * FROM request WHERE key=?').get(args.key);
      if (prior) {
        if (prior.digest !== digest) throw Error('idempotency_conflict');
        return JSON.parse(prior.response);
      }
      const writers = {commit_experience:this.commit, propose_revision:this.revise,
        add_evidence:this.appendEvidence, set_practice:this.setPractice};
      const result = writers[tool].call(this, args, writeMeta);
      this.db.prepare('INSERT INTO request VALUES(?,?,?)').run(args.key, digest, JSON.stringify(result));
      return result;
    }, Boolean(args.key));
  }
  _assertEvidenceLinkIntegrity(targetClaimId, episodeIds, { trustedHost = true } = {}) {
    const seen = new Set();
    const stmtOrigin = this.db.prepare('SELECT origin FROM episode WHERE id=?');
    const stmtClaims = this.db.prepare('SELECT DISTINCT id FROM evidence WHERE episode=?');
    for (const epId of episodeIds) {
      if (!epId || seen.has(epId)) continue;
      seen.add(epId);
      const epRow = stmtOrigin.get(epId);
      if (!epRow) continue;
      if (epRow.origin === 'owner_review') {
        throw Error('owner_review_not_transferable');
      }
      if (epRow.origin === 'verified_check') {
        if (!trustedHost) {
          throw Error('verified_check_requires_trusted_host');
        }
        const linked = stmtClaims.all(epId);
        if (linked.some(r => r.id !== targetClaimId)) {
          throw Error('verified_check_not_transferable');
        }
      }
    }
  }
  addEpisode(text, source, parent = null, origin = 'agent_report') {
    const id = this._nextId();
    let root = createHash('sha256').update(JSON.stringify([origin,source])).digest('hex');
    if (parent) {
      const row = this.db.prepare('SELECT root FROM episode WHERE id=?').get(parent);
      if (!row) throw Error('unknown_parent_episode');
      root = row.root;
    }
    this.db.prepare('INSERT INTO episode(id,text,source,root,parent,origin) VALUES(?,?,?,?,?,?)')
      .run(id, text, source, root, parent, origin);
    return id;
  }
  importExcerpt({text, source, rootSource, origin}) {
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT id FROM episode WHERE text=? AND source=? AND origin=?')
        .get(text,source,origin);
      if (prior) return prior.id;
      const id = this.addEpisode(text,source,null,origin);
      this.db.prepare('UPDATE episode SET root=? WHERE id=?')
        .run(createHash('sha256').update(rootSource).digest('hex'),id);
      return id;
    });
  }
  addVersion(id, rev, body, status, reason, links, decision, authorAgent = null) {
    this.db.prepare('INSERT INTO version(id,rev,body,status,reason) VALUES(?,?,?,?,?)')
      .run(id, rev, JSON.stringify(body), status, reason);
    if (authorAgent) {
      this.db.prepare('INSERT OR REPLACE INTO version_author(id,rev,agent) VALUES(?,?,?)').run(id, rev, authorAgent);
    }
    if (body.kind === 'practice') {
      const choice = decision ?? this.practiceChoice(id,rev-1);
      this.db.prepare('INSERT INTO practice_choice VALUES(?,?,?)').run(id,rev,choice);
    }
    const indexedWords = [
      body.statement,
      ...(body.required || []),
      body.premise || '',
      body.alternatives || '',
      body.authority || '',
    ].filter(Boolean).join(' ');
    this.db.prepare('INSERT INTO claim_search VALUES(?,?,?)').run(id, rev, indexedWords);
    const insert = this.db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?)');
    for (const e of links) {
      insert.run(id, rev, e.episode, e.polarity, e.why);
      if (e.context) this.db.prepare('INSERT INTO evidence_context VALUES(?,?,?,?,?,?)')
        .run(id,rev,e.episode,e.polarity,e.context,e.fit);
    }
    this.topics.markClaimScopesDirty(id);
    this.indexSync.markClaimDirty(id);
    const short_ref = this.ensureClaimCode(id);
    return { claim_id: id, short_ref, version: rev, status };
  }
  commit(args, meta = {}) {
    const authorAgent = typeof meta === 'string' ? meta : (meta?.authorAgent ?? null);
    const trustedHost = typeof meta === 'object' ? meta?.trustedHost !== false : true;
    const result = {};
    if (args.episode) {
      const e = args.episode;
      result.episode = this.addEpisode(e.text, e.source, e.derived_from, e.origin ?? 'agent_report');
    }
    if (args.claim) {
      const links = args.evidence.map(e => ({
        ...e, episode: e.episode === '$new' ? result.episode : e.episode,
      }));
      this._assertEvidenceLinkIntegrity(null, links.map(e => e.episode), { trustedHost });
      const status = args.adopt_practice ? 'adopted' : 'candidate';
      const versionAuthor = authorAgent ?? args.agent_id ?? null;
      Object.assign(result, this.addVersion(this._nextId(), 1, args.claim, status, 'created', links,
        args.adopt_practice ? 'adopted' : 'trial', versionAuthor));
      if (args.agent_id) this.bindOwner(result.claim_id, args.agent_id);
      if (args.topic_ids?.length) result.topics = this.topics.setClaimTopics(result.claim_id, args.topic_ids);
    }
    if (args.application) {
      if (!result.episode) throw Error('application_requires_episode');
      const a = args.application;
      const targetId = this.resolveClaimId(a.claim_id);
      this.db.prepare('INSERT INTO application(id,rev,episode,action,result) VALUES(?,?,?,?,?)')
        .run(targetId, a.version, result.episode, a.action, a.result);
    }
    return result;
  }
  head(id, expected) {
    const resolved = this.resolveClaimId(id);
    const head = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(resolved);
    if (!head) throw Error('unknown_claim');
    if (head.rev !== expected) throw Error('revision_conflict');
    return head;
  }
  links(id, rev) {
    return this.db.prepare(`SELECT e.episode,e.polarity,e.why,p.root,p.origin,c.context,c.fit FROM evidence e
      JOIN episode p ON p.id=e.episode LEFT JOIN evidence_context c
      ON c.id=e.id AND c.rev=e.rev AND c.episode=e.episode AND c.polarity=e.polarity
      WHERE e.id=? AND e.rev=? ORDER BY e.rowid`).all(id,rev);
  }
  practiceChoice(id,rev) {
    const saved = this.db.prepare('SELECT decision FROM practice_choice WHERE id=? AND rev=?').get(id,rev);
    if (saved) return saved.decision;
    // P0 databases recorded adoption only in the status column.
    const previous = this.db.prepare(`SELECT status FROM version WHERE id=? AND rev<=?
      AND (status='adopted' OR json_extract(body,'$.kind')!='practice') ORDER BY rev DESC LIMIT 1`).get(id,rev);
    return previous?.status === 'adopted' ? 'adopted' : 'trial';
  }
  setPractice(args, meta = {}) {
    const authorAgent = typeof meta === 'string' ? meta : (meta?.authorAgent ?? null);
    const head = this.head(args.claim_id,args.expected_revision);
    const body = JSON.parse(head.body);
    if (body.kind !== 'practice') throw Error('expected_practice');
    if (args.agent_id) {
      if (this.sharingMode === 'shared') {
        this.db.prepare('INSERT INTO practice_owner VALUES(?,?) ON CONFLICT(id) DO NOTHING').run(head.id, args.agent_id);
      } else {
        this.bindOwner(head.id, args.agent_id);
      }
    }
    const effectiveAuthor = authorAgent ?? args.agent_id ?? null;
    return {...this.addVersion(head.id,head.rev+1,body,head.status,args.reason,
      this.links(head.id,head.rev),args.decision,effectiveAuthor), practice_decision:args.decision};
  }
  bindOwner(id,agent) {
    this.db.prepare('INSERT INTO practice_owner VALUES(?,?) ON CONFLICT(id) DO NOTHING').run(id,agent);
    if (this.db.prepare('SELECT agent FROM practice_owner WHERE id=?').get(id).agent !== agent) {
      throw Error('practice_owner_conflict');
    }
  }
  profile({agent_id,present,absent,limit}) {
    const rows = this.sharingMode === 'shared'
      ? this.db.prepare(`SELECT v.*, o.agent AS owner_agent FROM current_claim v
          LEFT JOIN practice_owner o ON o.id=v.id
          WHERE v.status IN ('candidate','supported','adopted')
          AND json_extract(v.body,'$.kind')='practice' ORDER BY v.id`).all()
      : this.db.prepare(`SELECT v.*, o.agent AS owner_agent FROM practice_owner o JOIN current_claim v ON o.id=v.id
          WHERE o.agent=? AND v.status IN ('candidate','supported','adopted')
          AND json_extract(v.body,'$.kind')='practice' ORDER BY v.id`).all(agent_id);
    const adopted = [], trials = [];
    for (const row of rows) {
      const body = JSON.parse(row.body);
      if (applicability(body,{present,absent}) !== 'applicable') continue;
      const decision = this.practiceChoice(row.id,row.rev);
      const item = {claim_id:row.id,version:row.rev,statement:body.statement,
        required:body.required,excluded:body.excluded,decision,
        ...(this.sharingMode === 'shared' ? { author_agent: row.owner_agent ?? null } : {})};
      if (decision === 'adopted') adopted.push(item);
      if (decision === 'trial') trials.push(item);
    }
    // Within each tier prefer the most specific applicable practice; ID breaks ties.
    const specificity = item => new Set(item.required).size + new Set(item.excluded).size;
    const byScope = (a,b) => specificity(b)-specificity(a);
    return {agent_id,items:[...adopted.sort(byScope),...trials.sort(byScope).slice(0,1)].slice(0,limit)};
  }
  appendEvidence(args, meta = {}) {
    const authorAgent = typeof meta === 'string' ? meta : (meta?.authorAgent ?? null);
    const trustedHost = typeof meta === 'object' ? meta?.trustedHost !== false : true;
    const head = this.head(args.claim_id,args.expected_revision);
    if (['retired','refuted'].includes(head.status)) throw Error('inactive_claim');
    const body = JSON.parse(head.body);
    const episode = typeof args.episode === 'string' ? args.episode
      : this.addEpisode(args.episode.text, args.episode.source, args.episode.derived_from, args.episode.origin ?? 'agent_report');
    if (typeof args.episode === 'string') {
      this._assertEvidenceLinkIntegrity(head.id, [episode], { trustedHost });
    }
    const links = this.links(head.id,head.rev);
    if (links.some(e => e.episode === episode && e.polarity === args.polarity)) throw Error('evidence_already_linked');
    const fit = applicability(body,args.context);
    links.push({episode, polarity:args.polarity, why:args.why, context:JSON.stringify(args.context), fit});
    const status = fit === 'applicable' && args.polarity === 'contra' ? 'contested' : head.status;
    return {...this.addVersion(head.id,head.rev+1,body,status,args.why,links,undefined,authorAgent),episode,fit};
  }
  revise(args, meta = {}) {
    const authorAgent = typeof meta === 'string' ? meta : (meta?.authorAgent ?? null);
    const trustedHost = typeof meta === 'object' ? meta?.trustedHost !== false : true;
    const head = this.head(args.claim_id, args.expected_revision);
    const status = { revise: 'candidate', contest: 'contested', retire: 'retired' }[args.action];
    if (args.action === 'contest' && !args.evidence.some(e => e.polarity === 'contra')) {
      throw Error('contest_requires_counterevidence');
    }
    if (args.action !== 'revise' && JSON.stringify(args.claim) !== head.body) {
      throw Error('status_change_requires_same_claim');
    }
    let bundledEpisode = null;
    if (args.episode) {
      const e = args.episode;
      bundledEpisode = this.addEpisode(e.text, e.source, e.derived_from, e.origin ?? 'agent_report');
    }
    const resolvedEvidence = args.evidence.map(e => ({
      ...e,
      episode: e.episode === '$new' ? bundledEpisode : e.episode,
    }));
    if (resolvedEvidence.some(e => !e.episode)) {
      throw Error('missing_bundled_episode');
    }
    const previous = this.links(head.id,head.rev);
    this._assertEvidenceLinkIntegrity(head.id, resolvedEvidence.map(e => e.episode), { trustedHost });
    const mapLink = e => {
      const old = previous.find(p => p.episode === e.episode && p.polarity === e.polarity);
      if (!old?.context) return e;
      return {...e, context:old.context, fit:applicability(args.claim,JSON.parse(old.context))};
    };
    const nextLinks = resolvedEvidence.map(mapLink);
    if (args.action === 'revise' && args.from_counterexample) {
      if (args.carry_evidence) {
        throw Error('carry_evidence_with_counterexample_forbidden');
      }
      if (!args.evidence.some(e => e.polarity === 'contra')) {
        throw Error('counterexample_revise_requires_contra_evidence');
      }
      // Atomic two-step append: counterexample targets the OLD proposition as an immutable
      // contested snapshot, and the revised child is appended as a clean candidate response
      // without false contra or automatic positive evidence on the child.
      const parentBody = JSON.parse(head.body);
      const contraLinks = nextLinks.map(e => ({ episode: e.episode, polarity: e.polarity, why: e.why }));
      this.addVersion(head.id, head.rev + 1, parentBody, 'contested', args.reason, contraLinks, undefined, authorAgent);

      const out = this.addVersion(head.id, head.rev + 2, args.claim, 'candidate', args.reason, [], undefined, authorAgent);
      out.contested_parent_version = head.rev + 1;
      if (args.topic_ids !== undefined) out.topics = this.topics.setClaimTopics(head.id, args.topic_ids);
      return out;
    }
    let links = nextLinks;
    if (args.carry_evidence && args.action === 'revise') {
      // Lineage does NOT inherit owner approval or version-specific verification checks.
      const nonInheritableOrigins = new Set(['owner_review', 'verified_check']);
      const merged = [];
      const seen = new Set();
      for (const old of previous) {
        if (nonInheritableOrigins.has(old.origin)) continue;
        const key = `${old.episode}:${old.polarity}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(old.context
          ? { episode: old.episode, polarity: old.polarity, why: old.why, context: old.context, fit: applicability(args.claim, JSON.parse(old.context)) }
          : { episode: old.episode, polarity: old.polarity, why: old.why });
      }
      for (const e of nextLinks) {
        const key = `${e.episode}:${e.polarity}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(e);
      }
      links = merged;
    }
    const out = this.addVersion(head.id, head.rev + 1, args.claim, status, args.reason, links, undefined, authorAgent);
    if (args.topic_ids !== undefined) out.topics = this.topics.setClaimTopics(head.id, args.topic_ids);
    return out;
  }
  // Trusted host entry point for externally verified check/reproduction outcomes (absent from MCP).
  recordVerifiedCheck(text, source, parent = null) {
    if (!String(text || '').trim() || !String(source || '').trim()) throw Error('invalid_verified_check');
    return this.transaction(() => this.addEpisode(String(text).trim().slice(0, 800), String(source).trim().slice(0, 800), parent, 'verified_check'));
  }
  // Owner entry point, intentionally absent from MCP. Approval applies to the exact snapshot.
  review(id, expected, decision, reason) {
    if (!['supported','refuted'].includes(decision) || !reason?.trim()) throw Error('invalid_review');
    return this.transaction(() => {
      const head = this.head(id, expected);
      if (head.status === 'retired') throw Error('retired_claim');
      const episode = this.addEpisode(reason, 'local owner review', null, 'owner_review');
      const prior = this.links(head.id, expected);
      return this.addVersion(head.id, expected + 1, JSON.parse(head.body), decision, reason,
        [...prior, { episode, polarity: decision === 'supported' ? 'pro' : 'contra', why: reason }]);
    });
  }
  _computeProvenance(claimId, rev) {
    const rows = this.db.prepare(`
      SELECT v.rev, v.status, e.polarity, p.root, p.origin, p.source, c.fit
      FROM version v
      JOIN evidence e ON e.id = v.id AND e.rev = v.rev
      JOIN episode p ON p.id = e.episode
      LEFT JOIN evidence_context c
        ON c.id = e.id AND c.rev = e.rev AND c.episode = e.episode AND c.polarity = e.polarity
      WHERE v.id = ? AND v.rev <= ?
      ORDER BY v.rev ASC, e.rowid ASC
    `).all(claimId, rev);

    const isApplicable = r => r.fit === null || r.fit === undefined || r.fit === 'applicable';
    const isUnknownSource = r => !r.source || String(r.source).trim() === '' || String(r.source).trim().toLowerCase() === 'unknown';
    const isEmpiricalOrigin = r => r.origin === 'agent_report' || r.origin === 'verified_check';
    const isSupportingOrigin = r => r.origin === 'agent_report' || r.origin === 'verified_check' || r.origin === 'owner_review';

    const curSupport = new Set();
    const curContra = new Set();
    const curHyp = new Set();
    let curEvidenceCount = 0;
    let curOwnerApproved = false;
    let curVerifiedCheck = false;

    const linEmpirical = new Set();
    const linSupport = new Set();
    const linContra = new Set();
    const linHyp = new Set();
    let unknownOriginCount = 0;
    const ownerApprovedRevs = new Set();
    const verifiedRevs = new Set();

    for (const r of rows) {
      const app = isApplicable(r);
      const unk = isUnknownSource(r);
      if (unk) unknownOriginCount++;

      if (r.origin === 'agent_hypothesis') {
        linHyp.add(r.root);
        if (r.rev === rev) curHyp.add(r.root);
      } else {
        if (!unk && isEmpiricalOrigin(r)) linEmpirical.add(r.root);
        if (r.polarity === 'pro' && app && isSupportingOrigin(r) && !unk) {
          linSupport.add(r.root);
          if (r.rev === rev) curSupport.add(r.root);
        }
        if (r.polarity === 'contra' && app && !unk) {
          linContra.add(r.root);
          if (r.rev === rev) curContra.add(r.root);
        }
        if (r.polarity === 'pro' && app && r.origin === 'owner_review' && r.status === 'supported') {
          ownerApprovedRevs.add(r.rev);
          if (r.rev === rev) curOwnerApproved = true;
        }
        if (r.polarity === 'pro' && app && r.origin === 'verified_check') {
          verifiedRevs.add(r.rev);
          if (r.rev === rev) curVerifiedCheck = true;
        }
      }
      if (r.rev === rev) curEvidenceCount++;
    }

    let mixedCount = 0;
    for (const root of linSupport) {
      if (linContra.has(root)) mixedCount++;
    }

    return {
      current_version: {
        evidence_count: curEvidenceCount,
        supporting_roots: curSupport.size,
        counterexample_roots: curContra.size,
        hypothesis_roots: curHyp.size,
        owner_approved: curOwnerApproved,
        verified_check: curVerifiedCheck,
      },
      lineage: {
        distinct_episode_roots: linEmpirical.size,
        supporting_roots: linSupport.size,
        historical_counterexample_roots: linContra.size,
        hypothesis_roots: linHyp.size,
        mixed_polarity_roots: mixedCount,
        unknown_origin_episodes: unknownOriginCount,
        historical_owner_approved_versions: [...ownerApprovedRevs].sort((a, b) => a - b),
        historical_verified_versions: [...verifiedRevs].sort((a, b) => a - b),
      },
    };
  }
  inspect(rawId, revision) {
    const id = this.resolveClaimId(rawId);
    const head = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(id);
    if (!head) throw Error('unknown_claim');
    const rev = revision ?? head.rev;
    const row = this.db.prepare('SELECT * FROM version WHERE id=? AND rev=?').get(id, rev);
    if (!row) throw Error('unknown_version');
    const evidence = this.db.prepare(`SELECT e.polarity,e.why,p.*,c.context,c.fit FROM evidence e JOIN episode p
      ON p.id=e.episode LEFT JOIN evidence_context c ON c.id=e.id AND c.rev=e.rev AND c.episode=e.episode
      AND c.polarity=e.polarity WHERE e.id=? AND e.rev=? ORDER BY e.rowid`).all(id, rev)
      .map(e => ({...e,context:JSON.parse(e.context)}));
    const body = JSON.parse(row.body);
    const owner = this.db.prepare('SELECT agent FROM practice_owner WHERE id=?').get(id);
    const authorRows = this.db.prepare('SELECT rev, agent FROM version_author WHERE id=?').all(id);
    const authorByRev = new Map(authorRows.map(r => [r.rev, r.agent]));
    const createdBy = authorByRev.get(1) ?? owner?.agent ?? null;
    const authorAgent = authorByRev.get(rev) ?? (rev === 1 ? createdBy : null);
    const history = this.db.prepare('SELECT rev,status,reason FROM version WHERE id=? ORDER BY rev').all(id)
      .map(h => ({ ...h, author_agent: authorByRev.get(h.rev) ?? (h.rev === 1 ? (owner?.agent ?? null) : null) }));
    return { claim_id: id, short_ref: this.shortRef(id), version: rev, current: rev === head.rev, status: row.status,
      agent_id: owner?.agent ?? null, created_by: createdBy, author_agent: authorAgent,
      ...body, practice_decision:body.kind === 'practice' ? this.practiceChoice(id,rev) : null,
      topics: this.topics.getClaimTopics(id),
      evidence, support:summarize(evidence), recorded_roots: new Set(evidence.map(e => e.root)).size,
      provenance: this._computeProvenance(id, rev),
      history,
      applications: this.db.prepare('SELECT episode,action,result FROM application WHERE id=? AND rev=? ORDER BY rowid').all(id,rev),
    };
  }
  _claimEpistemicMeta(claimId, rev, status) {
    const rows = this.db.prepare(`
      SELECT e.polarity, e.why, p.origin, c.fit
      FROM evidence e
      JOIN episode p ON p.id = e.episode
      LEFT JOIN evidence_context c
        ON c.id = e.id AND c.rev = e.rev AND c.episode = e.episode AND c.polarity = e.polarity
      WHERE e.id = ? AND e.rev = ?
      ORDER BY e.rowid ASC
    `).all(claimId, rev);
    const isApplicable = r => r.fit === null || r.fit === undefined || r.fit === 'applicable';
    const proRows = rows.filter(r => r.polarity === 'pro');
    const is_hypothesis = status === 'candidate'
      && proRows.length > 0
      && proRows.every(r => r.origin === 'agent_hypothesis');
    const has_verified_origin = proRows.some(r =>
      isApplicable(r) && (r.origin === 'verified_check' || (r.origin === 'owner_review' && status === 'supported')),
    );
    const primaryPro = proRows[0];
    const latest_why = primaryPro?.why ?? rows[0]?.why ?? null;
    return { is_hypothesis, has_verified_origin, latest_why };
  }
  _outsideReason(body, { present = [], absent = [] }) {
    const hitExcl = (body.excluded || []).filter(t => present.includes(t));
    const hitReq = (body.required || []).filter(t => absent.includes(t));
    const parts = [];
    if (hitExcl.length) parts.push(`excluded by ${hitExcl.join(', ')}`);
    if (hitReq.length) parts.push(`missing required ${hitReq.join(', ')}`);
    return parts.join('; ') || 'context mismatch';
  }
  _retrieveLiteCandidates({ agent_id, query = '', present, absent, topic_ids, include_descendants = true }) {
    const t0 = performance.now();
    const scopeFilter = this.topics.resolveFilterScopeIds(topic_ids, include_descendants);
    const terms = new Set(String(query || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    const candidates = [];
    const contested = [];
    const not_applicable = [];
    const excluded = [];
    const explicitBrowse = !terms.size && Boolean(scopeFilter?.length);
    if (!terms.size && !explicitBrowse) {
      return { candidates, contested, not_applicable, excluded, timings: { fts: 0, filter: 0 } };
    }

    let rows;
    const ownerFilter = this.sharingMode === 'shared' ? '' : ' AND (o.agent IS NULL OR o.agent=?)';
    if (explicitBrowse) {
      const placeholders = scopeFilter.map(() => '?').join(',');
      const params = this.sharingMode === 'shared' ? [...scopeFilter] : [...scopeFilter, agent_id ?? null];
      rows = this.db.prepare(`SELECT DISTINCT v.* FROM claim_topics ct JOIN current_claim v
        ON v.id=ct.claim_id LEFT JOIN practice_owner o ON o.id=v.id
        WHERE ct.scope_id IN (${placeholders})${ownerFilter}
          AND v.status IN ('candidate','supported','adopted','contested')`).all(...params);
    } else {
      const match = [...terms].map(word => '"' + word + '"').join(' OR ');
      const scopeClause = scopeFilter
        ? ` AND EXISTS (SELECT 1 FROM claim_topics ct WHERE ct.claim_id=v.id AND ct.scope_id IN (${scopeFilter.map(() => '?').join(',')}))`
        : '';
      const params = this.sharingMode === 'shared'
        ? (scopeFilter ? [match, ...scopeFilter] : [match])
        : (scopeFilter ? [match, agent_id ?? null, ...scopeFilter] : [match, agent_id ?? null]);
      rows = this.db.prepare(`SELECT v.* FROM claim_search s JOIN current_claim v
        ON v.id=s.id AND v.rev=s.rev LEFT JOIN practice_owner o ON o.id=v.id WHERE claim_search MATCH ?${ownerFilter}
        AND v.status IN ('candidate','supported','adopted','contested')${scopeClause}`).all(...params);
    }
    const tFts = performance.now();
    const statusRank = s => (s === 'supported' ? 2 : s === 'adopted' ? 1 : 0);
    for (const row of rows) {
      const body = JSON.parse(row.body);
      const decision = body.kind === 'practice' ? this.practiceChoice(row.id, row.rev) : null;
      if (decision === 'paused' || decision === 'retired') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'inactive_practice' });
        continue;
      }
      let score;
      if (explicitBrowse) {
        score = statusRank(row.status);
      } else {
        const indexedText = [body.statement, ...(body.required || []), body.premise || '', body.alternatives || '', body.authority || ''].join(' ');
        const words = new Set(indexedText.toLowerCase().match(/[\p{L}\p{N}]+/gu));
        score = [...terms].filter(w => words.has(w)).length;
        if (!score) {
          excluded.push({ claim_id: row.id, version: row.rev, reason: 'no_term_overlap' });
          continue;
        }
      }
      const fit = applicability(body, { present, absent });
      if (fit === 'outside') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'outside_applicability' });
        if (!explicitBrowse && row.status !== 'contested') {
          not_applicable.push({
            claim_id: row.id,
            short_ref: this.shortRef(row.id),
            version: row.rev,
            status: row.status,
            ...body,
            outside_reason: this._outsideReason(body, { present, absent }),
            score,
          });
        }
        continue;
      }
      const meta = this._claimEpistemicMeta(row.id, row.rev, row.status);
      if (row.status === 'contested') {
        excluded.push({ claim_id: row.id, version: row.rev, reason: 'inactive_status:contested' });
        contested.push({
          claim_id: row.id,
          short_ref: this.shortRef(row.id),
          version: row.rev,
          status: 'contested',
          reason: row.reason,
          latest_why: meta.latest_why,
          ...body,
          applicability: fit,
          score,
        });
        continue;
      }
      const hasConstraints = Boolean((body.required && body.required.length > 0) || (body.excluded && body.excluded.length > 0));
      const confirmedApplicable = fit === 'applicable' && hasConstraints;
      const epBonus = explicitBrowse
        ? 0
        : (row.status === 'supported' ? 0.25 : row.status === 'adopted' ? 0.12 : meta.has_verified_origin ? 0.06 : meta.is_hypothesis ? -0.12 : 0) +
          (confirmedApplicable ? 0.2 : 0);
      candidates.push({
        claim_id: row.id,
        short_ref: this.shortRef(row.id),
        version: row.rev,
        status: row.status,
        ...body,
        ...meta,
        applicability: fit,
        confirmed_applicable: confirmedApplicable,
        practice_decision: decision,
        score: score + epBonus,
      });
    }
    const deduped = deduplicateItems(candidates);
    const sortBrowse = (a, b) => a.applicability.localeCompare(b.applicability) || b.score - a.score || a.claim_id.localeCompare(b.claim_id);
    const sortSearch = (a, b) => b.score - a.score || a.claim_id.localeCompare(b.claim_id);
    deduped.sort(explicitBrowse ? sortBrowse : sortSearch);
    const dedupContested = deduplicateItems(contested)
      .sort(explicitBrowse ? sortBrowse : sortSearch)
      .slice(0, 3);
    const dedupNA = deduplicateItems(not_applicable)
      .sort((a, b) => b.score - a.score || a.claim_id.localeCompare(b.claim_id))
      .slice(0, 2);
    const tFilter = performance.now();
    return {
      candidates: deduped,
      contested: dedupContested,
      not_applicable: dedupNA,
      excluded,
      timings: {
        fts: Number((tFts - t0).toFixed(3)),
        filter: Number((tFilter - tFts).toFixed(3)),
      },
    };
  }
  _enrichItem(c) {
    const basis = this.db.prepare(`SELECT e.polarity,p.origin,count(DISTINCT p.root) AS roots
      FROM evidence e JOIN episode p ON p.id=e.episode
      WHERE e.id=? AND e.rev=? GROUP BY e.polarity,p.origin ORDER BY e.polarity,p.origin`).all(c.claim_id, c.version);
    return { ...c, basis, support: summarize(this.links(c.claim_id, c.version)) };
  }
  _emitTrace(event) {
    if (this.traceSink) this.traceSink(event);
  }
  recall({
    agent_id,
    query = '',
    present,
    absent,
    limit,
    offset = 0,
    budget_chars,
    topic_ids,
    include_descendants = true,
    format = 'full',
    token_budget,
    include_scope_hints = false,
  }) {
    const tStart = performance.now();
    const { candidates: allCandidates, contested, not_applicable, excluded, timings } = this._retrieveLiteCandidates({
      agent_id,
      query,
      present,
      absent,
      topic_ids,
      include_descendants,
    });
    const candidates = offset > 0 ? allCandidates.slice(offset) : allCandidates;
    const tProjStart = performance.now();
    if (format === 'compact') {
      const scope_hints = (include_scope_hints && query) ? this.topics.searchScopes({ query, limit: 3, agent_id }).items : [];
      const projected = projectCompact(candidates, {
        token_budget,
        budget_chars,
        limit,
        scope_hints,
        contested,
        not_applicable,
      });
      const tEnd = performance.now();
      this._emitTrace({
        recall_id: randomUUID(),
        timestamp: new Date().toISOString(),
        mode: 'lite',
        format: 'compact',
        query,
        present,
        absent,
        topic_ids: topic_ids ?? null,
        candidate_count: candidates.length,
        excluded,
        selected: projected.included,
        omitted_for_budget: projected.omitted_for_budget,
        budget: { token_budget: token_budget ?? null, budget_chars },
        response_chars: projected.response_chars,
        token_estimate: projected.token_estimate,
        token_estimator: TOKEN_ESTIMATOR,
        usage: null,
        timings_ms: {
          ...timings,
          project: Number((tEnd - tProjStart).toFixed(3)),
          total: Number((tEnd - tStart).toFixed(3)),
        },
        serialized_response: projected.text,
      });
      return projected;
    }

    const items = [];
    let omittedForBudget = 0;
    for (const c of candidates) {
      const item = this._enrichItem(c);
      const serialized = JSON.stringify([...items, item]);
      const fitsChars = serialized.length <= budget_chars;
      const fitsTok = token_budget === undefined || estimateTokens(serialized) <= token_budget;
      if (fitsChars && fitsTok) items.push(item);
      else omittedForBudget++;
      if (items.length === limit) break;
    }
    const tEnd = performance.now();
    const serializedFull = JSON.stringify({ items });
    this._emitTrace({
      recall_id: randomUUID(),
      timestamp: new Date().toISOString(),
      mode: 'lite',
      format: 'full',
      query,
      present,
      absent,
      topic_ids: topic_ids ?? null,
      candidate_count: candidates.length,
      excluded,
      selected: items.map(i => ({ claim_id: i.claim_id, version: i.version, status: i.status, applicability: i.applicability })),
      omitted_for_budget: omittedForBudget,
      budget: { token_budget: token_budget ?? null, budget_chars },
      response_chars: serializedFull.length,
      token_estimate: estimateTokens(serializedFull),
      token_estimator: TOKEN_ESTIMATOR,
      usage: null,
      timings_ms: {
        ...timings,
        project: Number((tEnd - tProjStart).toFixed(3)),
        total: Number((tEnd - tStart).toFixed(3)),
      },
      serialized_response: serializedFull,
    });
    return { items };
  }
  recallBatch({ agent_id, cases, format = 'compact', token_budget, budget_chars = 8000 }) {
    const tStart = performance.now();
    const perCase = cases.map(c => {
      const { candidates, contested, not_applicable } = this._retrieveLiteCandidates({
        agent_id,
        query: c.query,
        present: c.present,
        absent: c.absent,
        topic_ids: c.topic_ids,
        include_descendants: c.include_descendants,
      });
      return { case_id: c.case_id, items: candidates.slice(0, c.limit), contested, not_applicable };
    });
    if (format === 'compact') {
      const result = projectBatch(perCase, { token_budget, budget_chars });
      this._emitTrace({
        recall_id: randomUUID(),
        timestamp: new Date().toISOString(),
        mode: 'lite_batch',
        format: 'compact_batch',
        case_count: cases.length,
        unique_claims: result.unique_claims,
        selected: result.included,
        omitted_for_budget: result.omitted_for_budget,
        budget: { token_budget: token_budget ?? null, budget_chars },
        response_chars: result.response_chars,
        token_estimate: result.token_estimate,
        token_estimator: TOKEN_ESTIMATOR,
        usage: null,
        timings_ms: { total: Number((performance.now() - tStart).toFixed(3)) },
        serialized_response: result.text,
      });
      return result;
    }
    const allNotes = new Map();
    for (const entry of perCase) {
      for (const c of entry.items) {
        const key = `${c.claim_id}:v${c.version}`;
        if (!allNotes.has(key)) {
          const enriched = this._enrichItem(c);
          // Separate shared claim definition from per-case applicability
          const { applicability: _caseApp, ...sharedNote } = enriched;
          allNotes.set(key, sharedNote);
        }
      }
    }
    const notes = {};
    let omittedForBudget = 0;
    const buildPayload = curNotes => {
      const mappedCases = perCase.map(entry => {
        const keptItems = [];
        const seen = new Set();
        for (const c of entry.items) {
          const key = `${c.claim_id}:v${c.version}`;
          if (!curNotes[key] || seen.has(key)) continue;
          seen.add(key);
          keptItems.push({ ref: key, claim_id: c.claim_id, version: c.version, applicability: c.applicability });
        }
        return {
          case_id: entry.case_id,
          refs: keptItems.map(x => x.ref),
          items: keptItems,
          contested: entry.contested.map(x => ({ claim_id: x.claim_id, short_ref: x.short_ref, version: x.version, reason: x.reason ?? null })),
          not_applicable: entry.not_applicable.map(x => ({ claim_id: x.claim_id, short_ref: x.short_ref, version: x.version, outside_reason: x.outside_reason ?? null })),
        };
      });
      return { format: 'full_batch', notes: curNotes, cases: mappedCases };
    };
    for (const [key, note] of allNotes.entries()) {
      const trial = { ...notes, [key]: note };
      const serialized = JSON.stringify(buildPayload(trial));
      const fitsChars = serialized.length <= budget_chars;
      const fitsTok = token_budget === undefined || estimateTokens(serialized) <= token_budget;
      if (fitsChars && fitsTok) notes[key] = note;
      else omittedForBudget++;
    }
    return { ...buildPayload(notes), omitted_for_budget: omittedForBudget };
  }
}
