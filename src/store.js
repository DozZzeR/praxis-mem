import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { schemas } from './schema.js';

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
  CREATE VIRTUAL TABLE IF NOT EXISTS claim_search USING fts5(id UNINDEXED,rev UNINDEXED,words);
`;

export function defaultPath() {
  return process.env.TRIALMEM_DB || '.trialmem/memory.sqlite';
}

export class Store {
  constructor(path = defaultPath()) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    this.db.exec(ddl);
  }
  close() { this.db.close(); }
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
  call(tool, input) {
    const args = schemas[tool].parse(input);
    return this.transaction(() => {
      if (tool === 'inspect') return this.inspect(args.claim_id, args.version);
      if (tool === 'recall') return this.recall(args);
      if (tool === 'review_queue') return this.db.prepare(
        "SELECT id,rev,status,json_extract(body,'$.statement') statement FROM current_claim WHERE status IN ('candidate','contested') ORDER BY created,id LIMIT ?"
      ).all(args.limit);
      const digest = createHash('sha256').update(JSON.stringify([tool,args])).digest('hex');
      const prior = this.db.prepare('SELECT * FROM request WHERE key=?').get(args.key);
      if (prior) {
        if (prior.digest !== digest) throw Error('idempotency_conflict');
        return JSON.parse(prior.response);
      }
      const result = tool === 'commit_experience' ? this.commit(args) : this.revise(args);
      this.db.prepare('INSERT INTO request VALUES(?,?,?)').run(args.key, digest, JSON.stringify(result));
      return result;
    }, Boolean(args.key));
  }
  addEpisode(text, source, parent = null, origin = 'agent_report') {
    const id = randomUUID();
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
  addVersion(id, rev, body, status, reason, links) {
    this.db.prepare('INSERT INTO version(id,rev,body,status,reason) VALUES(?,?,?,?,?)')
      .run(id, rev, JSON.stringify(body), status, reason);
    this.db.prepare('INSERT INTO claim_search VALUES(?,?,?)').run(id,rev,[body.statement,...body.required].join(' '));
    const insert = this.db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?)');
    for (const e of links) insert.run(id, rev, e.episode, e.polarity, e.why);
    return { claim_id: id, version: rev, status };
  }
  commit(args) {
    const result = {};
    if (args.episode) {
      const e = args.episode;
      result.episode = this.addEpisode(e.text, e.source, e.derived_from);
    }
    if (args.claim) {
      const links = args.evidence.map(e => ({
        ...e, episode: e.episode === '$new' ? result.episode : e.episode,
      }));
      const status = args.adopt_practice ? 'adopted' : 'candidate';
      Object.assign(result, this.addVersion(randomUUID(), 1, args.claim, status, 'created', links));
    }
    if (args.application) {
      if (!result.episode) throw Error('application_requires_episode');
      const a = args.application;
      this.db.prepare('INSERT INTO application(id,rev,episode,action,result) VALUES(?,?,?,?,?)')
        .run(a.claim_id, a.version, result.episode, a.action, a.result);
    }
    return result;
  }
  head(id, expected) {
    const head = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(id);
    if (!head) throw Error('unknown_claim');
    if (head.rev !== expected) throw Error('revision_conflict');
    return head;
  }
  revise(args) {
    const head = this.head(args.claim_id, args.expected_revision);
    const status = { revise: 'candidate', contest: 'contested', retire: 'retired' }[args.action];
    if (args.action === 'contest' && !args.evidence.some(e => e.polarity === 'contra')) {
      throw Error('contest_requires_counterevidence');
    }
    if (args.action !== 'revise' && JSON.stringify(args.claim) !== head.body) {
      throw Error('status_change_requires_same_claim');
    }
    return this.addVersion(head.id, head.rev + 1, args.claim, status, args.reason, args.evidence);
  }
  // Owner entry point, intentionally absent from MCP. Approval applies to the exact snapshot.
  review(id, expected, decision, reason) {
    if (!['supported','refuted'].includes(decision) || !reason?.trim()) throw Error('invalid_review');
    return this.transaction(() => {
      const head = this.head(id, expected);
      if (head.status === 'retired') throw Error('retired_claim');
      const episode = this.addEpisode(reason, 'local owner review', null, 'owner_review');
      const prior = this.db.prepare('SELECT episode,polarity,why FROM evidence WHERE id=? AND rev=?').all(id, expected);
      return this.addVersion(id, expected + 1, JSON.parse(head.body), decision, reason,
        [...prior, { episode, polarity: decision === 'supported' ? 'pro' : 'contra', why: reason }]);
    });
  }
  inspect(id, revision) {
    const head = this.db.prepare('SELECT * FROM current_claim WHERE id=?').get(id);
    if (!head) throw Error('unknown_claim');
    const rev = revision ?? head.rev;
    const row = this.db.prepare('SELECT * FROM version WHERE id=? AND rev=?').get(id, rev);
    if (!row) throw Error('unknown_version');
    const evidence = this.db.prepare(`SELECT e.polarity,e.why,p.* FROM evidence e JOIN episode p
      ON p.id=e.episode WHERE e.id=? AND e.rev=? ORDER BY p.id,e.polarity`).all(id, rev);
    return { claim_id: id, version: rev, current: rev === head.rev, status: row.status,
      ...JSON.parse(row.body), evidence, recorded_roots: new Set(evidence.map(e => e.root)).size,
      history: this.db.prepare('SELECT rev,status,reason FROM version WHERE id=? ORDER BY rev').all(id),
      applications: this.db.prepare('SELECT episode,action,result FROM application WHERE id=? AND rev=? ORDER BY rowid').all(id,rev),
    };
  }
  recall({query,present,absent,limit,budget_chars}) {
    const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    const candidates = [];
    if (!terms.size) return { items: [] };
    const match = [...terms].map(word => '"' + word + '"').join(' OR ');
    const rows = this.db.prepare(`SELECT v.* FROM claim_search s JOIN current_claim v
      ON v.id=s.id AND v.rev=s.rev WHERE claim_search MATCH ?
      AND v.status IN ('candidate','supported','adopted')`).iterate(match);
    for (const row of rows) {
      const body = JSON.parse(row.body);
      if (body.required.some(t => absent.includes(t)) || body.excluded.some(t => present.includes(t))) continue;
      const words = new Set([body.statement, ...body.required].join(' ').toLowerCase().match(/[\p{L}\p{N}]+/gu));
      const score = [...terms].filter(w => words.has(w)).length;
      if (!score) continue;
      const unknown = body.required.some(t => !present.includes(t)) || body.excluded.some(t => !absent.includes(t));
      candidates.push({ claim_id: row.id, version: row.rev, status: row.status, ...body,
        applicability: unknown ? 'unknown' : 'applicable', score });
    }
    candidates.sort((a,b) => a.applicability.localeCompare(b.applicability) || b.score-a.score || a.claim_id.localeCompare(b.claim_id));
    const items = [];
    for (const c of candidates) {
      const basis = this.db.prepare(`SELECT e.polarity,p.origin,count(DISTINCT p.root) AS roots
        FROM evidence e JOIN episode p ON p.id=e.episode
        WHERE e.id=? AND e.rev=? GROUP BY e.polarity,p.origin ORDER BY e.polarity,p.origin`).all(c.claim_id,c.version);
      const item = {...c,basis};
      if (JSON.stringify([...items,item]).length <= budget_chars) items.push(item);
      if (items.length === limit) break;
    }
    return { items };
  }
}
