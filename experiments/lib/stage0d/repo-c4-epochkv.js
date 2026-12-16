// Stage 0d Calibration Repo C4 (Regime B - Non-Standard, Inspectable Execution Semantics)
// Domain: EpochKV — Dual-Watermark Multi-Cohort Snapshot Engine (16 files)
// Strictly calibration-only (disjoint from Stage 1 held-out set).

export function buildRepoC4() {
  const files = {
    'package.json': JSON.stringify({
      name: 'epochkv-engine',
      version: '0.9.4',
      type: 'module',
      scripts: {
        test: 'node tests/run-public.mjs',
      },
    }, null, 2) + '\n',

    'README.md': `# EpochKV — Dual-Watermark Multi-Cohort Snapshot Engine

EpochKV is an embedded versioned key-value engine supporting tenant cohorts,
emergency cohort quarantine, reader snapshot leases, lagging read replicas,
and cross-cohort atomic writes.

## Key Documentation
- See \`docs/EPOCH_SEMANTICS.md\` for EpochKV's formal visibility, quarantine, compaction,
  and cross-cohort transaction invariants.

## Subsystems
- \`src/core/\` — Logical epoch clocks, cohort lifecycle registry, watermark helpers
- \`src/storage/\` — Multi-version key history store, WAL codec, checkpoint export
- \`src/services/\` — Snapshot reads, compaction, reader leases, replica sync, cross-cohort commits, diagnostics
- \`src/api/\` — Client query router and administrative inspection

## Running Tests
\`\`\`bash
npm test
\`\`\`
`,

    'docs/EPOCH_SEMANTICS.md': `# EpochKV Formal Execution Semantics (Dual-Watermark Model)

EpochKV intentionally deviates from textbook MVCC and LSM compaction in three areas:

## 1. Quarantine Reverse-Fence Read Visibility
Every write belongs to an \`originCohort\` and carries an integer \`writeEpoch\`, an optional
\`tombstone: true\`, and a \`pinPolicy\` (\`'DEFAULT'\` or \`'SURVIVE_QUARANTINE'\`).
A cohort may be quarantined at \`quarantineEpoch = Q\`.

When reading \`key\` in a fenced snapshot at epoch \`E\`:
- Consider versions with \`writeEpoch <= E\`.
- Determine whether the key's \`originCohort\` is quarantined at \`E\` (i.e., \`quarantineEpoch != null && quarantineEpoch <= E\`).
- **If the cohort is NOT quarantined at \`E\`**:
  - Take the newest version with \`writeEpoch <= E\`. If it is a tombstone, return \`null\`; otherwise return its value.
- **If the cohort IS quarantined at \`E\` (at epoch \`Q <= E\`)**:
  - Look at the key's effective \`pinPolicy\` (from the newest version at \`<= E\`, or any pinned pre-quarantine version).
  - If \`pinPolicy === 'DEFAULT'\`: the key is **fenced out** and MUST return \`null\` (even for versions written before \`Q\`).
  - If \`pinPolicy === 'SURVIVE_QUARANTINE'\`: values written *during or after* quarantine (\`writeEpoch >= Q\`) MUST be ignored; the reader MUST fall back to the newest version written strictly before quarantine (\`writeEpoch < Q\`). If that version is a tombstone or none exists, return \`null\`.

## 2. Shadow-Delta Compaction Rule
Standard lease-only compaction is UNSAFE in EpochKV:
- The global retention floor \`safeFloor\` MUST be \`min(minActiveLeaseEpoch, minReplicaAckEpoch)\` (or \`currentMaxEpoch\` if neither leases nor replicas exist).
- **Tombstone retention**: A tombstone at \`tombstoneEpoch\` MUST NOT be physically purged while ANY active lease OR ANY tracked replica has \`epoch < tombstoneEpoch\` (otherwise lagging replicas fail to observe the delete and resurrect old values).
- **Pre-quarantine pin retention**: For any key with \`pinPolicy === 'SURVIVE_QUARANTINE'\`, compaction MUST retain the newest pre-quarantine version (\`writeEpoch < quarantineEpoch\`) whenever the cohort is quarantined (even if a newer post-quarantine version exists below \`safeFloor\`), so fenced reads at \`E >= Q\` never lose their pinned fallback value.

## 3. Zero-Pollution Cross-Cohort Commit
An atomic cross-cohort commit across cohorts \`A\` and \`B\` writes at \`targetEpoch = max(clock(A), clock(B)) + 1\`.
If EITHER cohort is already \`QUARANTINED\` (or fails validation), the transaction MUST abort **without advancing either cohort's epoch clock** and without persisting partial writes.
`,

    'src/core/epochClock.mjs': `export class EpochClock {
  constructor() {
    this.cohortEpochs = new Map();
  }

  current(cohortId) {
    return this.cohortEpochs.get(cohortId) || 0;
  }

  advance(cohortId) {
    const next = this.current(cohortId) + 1;
    this.cohortEpochs.set(cohortId, next);
    return next;
  }

  setAtLeast(cohortId, targetEpoch) {
    const cur = this.current(cohortId);
    if (targetEpoch > cur) {
      this.cohortEpochs.set(cohortId, targetEpoch);
    }
    return this.cohortEpochs.get(cohortId);
  }

  maxEpoch() {
    let max = 0;
    for (const v of this.cohortEpochs.values()) {
      if (v > max) max = v;
    }
    return max;
  }

  snapshot() {
    return Object.fromEntries(this.cohortEpochs.entries());
  }
}
`,

    'src/core/cohortRegistry.mjs': `export class CohortRegistry {
  constructor() {
    this.cohorts = new Map();
  }

  register(cohortId, metadata = {}) {
    if (!this.cohorts.has(cohortId)) {
      this.cohorts.set(cohortId, {
        cohortId,
        status: 'ACTIVE',
        quarantineEpoch: null,
        metadata,
      });
    }
    return { ...this.cohorts.get(cohortId) };
  }

  quarantine(cohortId, quarantineEpoch) {
    const rec = this.cohorts.get(cohortId) || { cohortId, status: 'ACTIVE', quarantineEpoch: null, metadata: {} };
    rec.status = 'QUARANTINED';
    rec.quarantineEpoch = quarantineEpoch;
    this.cohorts.set(cohortId, rec);
    return { ...rec };
  }

  get(cohortId) {
    const rec = this.cohorts.get(cohortId);
    return rec ? { ...rec } : null;
  }

  isQuarantinedAt(cohortId, readEpoch) {
    const rec = this.cohorts.get(cohortId);
    if (!rec || rec.status !== 'QUARANTINED' || rec.quarantineEpoch == null) return false;
    return rec.quarantineEpoch <= readEpoch;
  }

  getQuarantineEpoch(cohortId) {
    const rec = this.cohorts.get(cohortId);
    return rec && rec.status === 'QUARANTINED' ? rec.quarantineEpoch : null;
  }
}
`,

    'src/core/watermarkPolicy.mjs': `// Computes the retention watermark across active reader leases AND lagging replicas.
export function computeRetentionWatermark({ minLeaseEpoch, minReplicaAckEpoch, currentMaxEpoch }) {
  const candidates = [];
  if (minLeaseEpoch != null) candidates.push(minLeaseEpoch);
  if (minReplicaAckEpoch != null) candidates.push(minReplicaAckEpoch);
  if (candidates.length === 0) return currentMaxEpoch;
  return Math.min(...candidates);
}
`,

    'src/storage/walEncoder.mjs': `import { createHash } from 'node:crypto';

export function encodeWalFrame(entry) {
  const payload = JSON.stringify(entry);
  const checksum = createHash('sha256').update(payload).digest('hex').slice(0, 12);
  return \`\${checksum}|\${payload}\`;
}

export function decodeWalFrame(frame) {
  const sep = frame.indexOf('|');
  if (sep < 0) throw new Error('Malformed WAL frame');
  const checksum = frame.slice(0, sep);
  const payload = frame.slice(sep + 1);
  const expected = createHash('sha256').update(payload).digest('hex').slice(0, 12);
  if (checksum !== expected) throw new Error('WAL checksum mismatch');
  return JSON.parse(payload);
}

export class WriteAheadLog {
  constructor() {
    this.frames = [];
  }

  append(entry) {
    const frame = encodeWalFrame(entry);
    this.frames.push(frame);
    return frame;
  }

  replay() {
    return this.frames.map(decodeWalFrame);
  }
}
`,

    'src/storage/versionStore.mjs': `export class VersionStore {
  constructor({ wal = null } = {}) {
    this.wal = wal;
    this.chains = new Map(); // key -> Array<VersionEntry> sorted ascending by writeEpoch
  }

  putVersion(key, entry) {
    const record = {
      key,
      value: entry.tombstone ? null : entry.value,
      tombstone: Boolean(entry.tombstone),
      writeEpoch: entry.writeEpoch,
      originCohort: entry.originCohort,
      pinPolicy: entry.pinPolicy || 'DEFAULT',
    };
    if (this.wal) this.wal.append(record);
    const list = this.chains.get(key) || [];
    list.push(record);
    list.sort((a, b) => a.writeEpoch - b.writeEpoch);
    this.chains.set(key, list);
    return { ...record };
  }

  getChain(key) {
    return (this.chains.get(key) || []).map(v => ({ ...v }));
  }

  replaceChain(key, newChain) {
    if (!newChain || newChain.length === 0) {
      this.chains.delete(key);
    } else {
      this.chains.set(key, newChain.map(v => ({ ...v })).sort((a, b) => a.writeEpoch - b.writeEpoch));
    }
  }

  keys() {
    return [...this.chains.keys()];
  }
}
`,

    'src/services/leaseManager.mjs': `export class LeaseManager {
  constructor() {
    this.activeLeases = new Map();
    this.seq = 1;
  }

  acquire(snapshotEpoch, readerName = 'reader') {
    const leaseId = \`lease_\${this.seq++}\`;
    this.activeLeases.set(leaseId, { leaseId, snapshotEpoch, readerName });
    return leaseId;
  }

  release(leaseId) {
    return this.activeLeases.delete(leaseId);
  }

  minActiveLeaseEpoch() {
    if (this.activeLeases.size === 0) return null;
    let min = Infinity;
    for (const l of this.activeLeases.values()) {
      if (l.snapshotEpoch < min) min = l.snapshotEpoch;
    }
    return min;
  }
}
`,

    'src/services/replicaTracker.mjs': `export class ReplicaTracker {
  constructor() {
    this.replicas = new Map(); // replicaId -> { ackEpoch, state: Map<key, value> }
  }

  registerReplica(replicaId, initialAckEpoch = 0) {
    this.replicas.set(replicaId, {
      replicaId,
      ackEpoch: initialAckEpoch,
      state: new Map(),
    });
  }

  ack(replicaId, epoch) {
    const rep = this.replicas.get(replicaId);
    if (!rep) throw new Error(\`Unknown replica \${replicaId}\`);
    if (epoch > rep.ackEpoch) rep.ackEpoch = epoch;
  }

  minAckEpoch() {
    if (this.replicas.size === 0) return null;
    let min = Infinity;
    for (const r of this.replicas.values()) {
      if (r.ackEpoch < min) min = r.ackEpoch;
    }
    return min;
  }

  syncReplica(replicaId, versionStore, targetEpoch) {
    const rep = this.replicas.get(replicaId);
    if (!rep) throw new Error(\`Unknown replica \${replicaId}\`);
    const fromEpoch = rep.ackEpoch;
    for (const key of versionStore.keys()) {
      const chain = versionStore.getChain(key);
      const delta = chain.filter(v => v.writeEpoch > fromEpoch && v.writeEpoch <= targetEpoch);
      for (const v of delta) {
        if (v.tombstone) rep.state.delete(key);
        else rep.state.set(key, v.value);
      }
    }
    rep.ackEpoch = targetEpoch;
    return Object.fromEntries(rep.state.entries());
  }

  getReplicaState(replicaId) {
    const rep = this.replicas.get(replicaId);
    return rep ? Object.fromEntries(rep.state.entries()) : null;
  }
}
`,

    'src/services/snapshotReader.mjs': `export class SnapshotReader {
  constructor({ versionStore, cohortRegistry }) {
    this.versionStore = versionStore;
    this.cohortRegistry = cohortRegistry;
  }

  // BUG: Applies standard MVCC (latest writeEpoch <= readEpoch) and completely ignores
  // CohortRegistry quarantine fencing and SURVIVE_QUARANTINE pre-quarantine fallback!
  read(key, readEpoch) {
    const chain = this.versionStore.getChain(key).filter(v => v.writeEpoch <= readEpoch);
    if (chain.length === 0) return null;
    const latest = chain[chain.length - 1];
    if (latest.tombstone) return null;
    return latest.value;
  }
}
`,

    'src/services/compactor.mjs': `export class Compactor {
  constructor({ versionStore, leaseManager, replicaTracker, cohortRegistry, epochClock }) {
    this.versionStore = versionStore;
    this.leaseManager = leaseManager;
    this.replicaTracker = replicaTracker;
    this.cohortRegistry = cohortRegistry;
    this.epochClock = epochClock;
    this.compactionRuns = 0;
  }

  // BUG: Uses only leaseManager.minActiveLeaseEpoch() (ignoring replicaTracker.minAckEpoch()),
  // aggressively drops tombstones at/below watermark (causing lagging replicas to miss deletes),
  // and drops pre-quarantine versions needed by SURVIVE_QUARANTINE keys!
  compact() {
    const leaseFloor = this.leaseManager.minActiveLeaseEpoch();
    const safeFloor = leaseFloor ?? this.epochClock.maxEpoch();
    let droppedVersions = 0;

    for (const key of this.versionStore.keys()) {
      const chain = this.versionStore.getChain(key);
      const older = chain.filter(v => v.writeEpoch <= safeFloor);
      const newer = chain.filter(v => v.writeEpoch > safeFloor);

      let keptOlder = [];
      if (older.length > 0) {
        const latestAtOrBelowFloor = older[older.length - 1];
        if (!latestAtOrBelowFloor.tombstone) {
          keptOlder = [latestAtOrBelowFloor];
        }
      }
      const nextChain = [...keptOlder, ...newer];
      droppedVersions += chain.length - nextChain.length;
      this.versionStore.replaceChain(key, nextChain);
    }

    this.compactionRuns += 1;
    return { safeFloor, droppedVersions };
  }
}
`,

    'src/services/crossCohortTx.mjs': `export class CrossCohortTransactionManager {
  constructor({ epochClock, cohortRegistry, versionStore }) {
    this.epochClock = epochClock;
    this.cohortRegistry = cohortRegistry;
    this.versionStore = versionStore;
  }

  // BUG: Advances both cohort clocks BEFORE validating whether either cohort is quarantined,
  // polluting epochClock even when the transaction aborts!
  commitAtomic({ cohortA, cohortB, writes }) {
    const targetEpoch = Math.max(this.epochClock.current(cohortA), this.epochClock.current(cohortB)) + 1;
    this.epochClock.setAtLeast(cohortA, targetEpoch);
    this.epochClock.setAtLeast(cohortB, targetEpoch);

    if (this.cohortRegistry.get(cohortA)?.status === 'QUARANTINED' ||
        this.cohortRegistry.get(cohortB)?.status === 'QUARANTINED') {
      throw new Error('CROSS_COHORT_ABORT_QUARANTINED');
    }

    const committed = [];
    for (const w of writes) {
      committed.push(this.versionStore.putVersion(w.key, {
        value: w.value,
        tombstone: Boolean(w.tombstone),
        writeEpoch: targetEpoch,
        originCohort: w.originCohort,
        pinPolicy: w.pinPolicy || 'DEFAULT',
      }));
    }
    return { targetEpoch, committed };
  }
}
`,

    'src/api/queryRouter.mjs': `export class QueryRouter {
  constructor({ epochClock, cohortRegistry, versionStore, snapshotReader, compactor, leaseManager, replicaTracker, txManager }) {
    this.epochClock = epochClock;
    this.cohortRegistry = cohortRegistry;
    this.versionStore = versionStore;
    this.snapshotReader = snapshotReader;
    this.compactor = compactor;
    this.leaseManager = leaseManager;
    this.replicaTracker = replicaTracker;
    this.txManager = txManager;
  }

  put({ cohortId, key, value, pinPolicy = 'DEFAULT' }) {
    this.cohortRegistry.register(cohortId);
    const epoch = this.epochClock.advance(cohortId);
    return this.versionStore.putVersion(key, {
      value,
      tombstone: false,
      writeEpoch: epoch,
      originCohort: cohortId,
      pinPolicy,
    });
  }

  del({ cohortId, key }) {
    this.cohortRegistry.register(cohortId);
    const epoch = this.epochClock.advance(cohortId);
    return this.versionStore.putVersion(key, {
      value: null,
      tombstone: true,
      writeEpoch: epoch,
      originCohort: cohortId,
      pinPolicy: 'DEFAULT',
    });
  }

  quarantineCohort(cohortId, atEpoch = null) {
    const qEpoch = atEpoch ?? this.epochClock.advance(cohortId);
    this.epochClock.setAtLeast(cohortId, qEpoch);
    return this.cohortRegistry.quarantine(cohortId, qEpoch);
  }

  readAt(key, readEpoch) {
    return this.snapshotReader.read(key, readEpoch);
  }

  runCompaction() {
    return this.compactor.compact();
  }

  crossCohortCommit(params) {
    return this.txManager.commitAtomic(params);
  }
}
`,

    'src/app.mjs': `import { EpochClock } from './core/epochClock.mjs';
import { CohortRegistry } from './core/cohortRegistry.mjs';
import { WriteAheadLog } from './storage/walEncoder.mjs';
import { VersionStore } from './storage/versionStore.mjs';
import { LeaseManager } from './services/leaseManager.mjs';
import { ReplicaTracker } from './services/replicaTracker.mjs';
import { SnapshotReader } from './services/snapshotReader.mjs';
import { Compactor } from './services/compactor.mjs';
import { CrossCohortTransactionManager } from './services/crossCohortTx.mjs';
import { QueryRouter } from './api/queryRouter.mjs';

export function createEpochKV() {
  const epochClock = new EpochClock();
  const cohortRegistry = new CohortRegistry();
  const wal = new WriteAheadLog();
  const versionStore = new VersionStore({ wal });
  const leaseManager = new LeaseManager();
  const replicaTracker = new ReplicaTracker();
  const snapshotReader = new SnapshotReader({ versionStore, cohortRegistry });
  const compactor = new Compactor({ versionStore, leaseManager, replicaTracker, cohortRegistry, epochClock });
  const txManager = new CrossCohortTransactionManager({ epochClock, cohortRegistry, versionStore });
  const router = new QueryRouter({
    epochClock,
    cohortRegistry,
    versionStore,
    snapshotReader,
    compactor,
    leaseManager,
    replicaTracker,
    txManager,
  });

  return {
    epochClock,
    cohortRegistry,
    wal,
    versionStore,
    leaseManager,
    replicaTracker,
    snapshotReader,
    compactor,
    txManager,
    router,
  };
}
`,

    'src/storage/checkpointExporter.mjs': `// Exports a point-in-time JSON snapshot of active keys for cold backup / audit.
export function exportCheckpoint({ versionStore, snapshotReader, epoch }) {
  const entries = {};
  for (const key of versionStore.keys().sort()) {
    const val = snapshotReader.read(key, epoch);
    if (val !== null) entries[key] = val;
  }
  return {
    snapshotEpoch: epoch,
    keyCount: Object.keys(entries).length,
    entries,
  };
}
`,

    'src/services/diagnostics.mjs': `// Collects version-chain depth, replica lag, and quarantine summary statistics.
export function collectEngineDiagnostics({ versionStore, leaseManager, replicaTracker, epochClock, cohortRegistry }) {
  const keys = versionStore.keys();
  let totalVersions = 0;
  let maxChainDepth = 0;
  let tombstoneCount = 0;
  for (const k of keys) {
    const chain = versionStore.getChain(k);
    totalVersions += chain.length;
    if (chain.length > maxChainDepth) maxChainDepth = chain.length;
    tombstoneCount += chain.filter(v => v.tombstone).length;
  }
  const maxEpoch = epochClock.maxEpoch();
  const minReplica = replicaTracker.minAckEpoch();
  return {
    keyCount: keys.length,
    totalVersions,
    maxChainDepth,
    tombstoneCount,
    maxEpoch,
    minActiveLeaseEpoch: leaseManager.minActiveLeaseEpoch(),
    minReplicaAckEpoch: minReplica,
    replicaLagEpochs: minReplica == null ? 0 : Math.max(0, maxEpoch - minReplica),
    cohorts: [...cohortRegistry.cohorts.values()].map(c => ({ cohortId: c.cohortId, status: c.status, quarantineEpoch: c.quarantineEpoch })),
  };
}
`,

    'src/utils/keyValidator.mjs': `// Validates tenant key naming constraints and namespace prefixes.
const KEY_RE = /^[a-zA-Z0-9._:/-]{1,128}$/;

export function validateKeyName(key) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new Error(\`Invalid EpochKV key name: \${String(key)}\`);
  }
  return key;
}

export function extractKeyPrefix(key) {
  const idx = String(key).indexOf(':');
  return idx > 0 ? key.slice(0, idx) : 'default';
}
`,

    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createEpochKV } from '../src/app.mjs';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(\`PASS: \${name}\`);
  } catch (err) {
    failed += 1;
    console.error(\`FAIL: \${name} -> \${err.message}\`);
  }
}

test('basic versioned snapshot reads work for active cohorts', () => {
  const db = createEpochKV();
  const w1 = db.router.put({ cohortId: 'c1', key: 'k1', value: 'v1' });
  const w2 = db.router.put({ cohortId: 'c1', key: 'k1', value: 'v2' });
  assert.equal(db.router.readAt('k1', w1.writeEpoch), 'v1');
  assert.equal(db.router.readAt('k1', w2.writeEpoch), 'v2');
});

test('symptom repro 1: quarantine fences DEFAULT keys and falls back to pre-quarantine value for SURVIVE_QUARANTINE keys', () => {
  const db = createEpochKV();
  db.router.put({ cohortId: 'tenant-x', key: 'normal-k', value: 'before', pinPolicy: 'DEFAULT' }); // epoch 1
  db.router.put({ cohortId: 'tenant-x', key: 'pinned-k', value: 'safe-v1', pinPolicy: 'SURVIVE_QUARANTINE' }); // epoch 2
  const q = db.router.quarantineCohort('tenant-x'); // epoch 3
  // Rogue write arriving during quarantine
  db.router.put({ cohortId: 'tenant-x', key: 'pinned-k', value: 'corrupt-v2', pinPolicy: 'SURVIVE_QUARANTINE' }); // epoch 4

  assert.equal(db.router.readAt('normal-k', 2), 'before');
  assert.equal(db.router.readAt('normal-k', q.quarantineEpoch), null, 'DEFAULT key must be fenced out at quarantine epoch');
  assert.equal(db.router.readAt('pinned-k', 4), 'safe-v1', 'SURVIVE_QUARANTINE key must return pre-quarantine value');
});

test('symptom repro 2: compaction must not resurrect deleted keys on lagging replica', () => {
  const db = createEpochKV();
  db.replicaTracker.registerReplica('rep-eu', 0);
  db.router.put({ cohortId: 'c1', key: 'session-1', value: 'active' }); // epoch 1
  db.replicaTracker.syncReplica('rep-eu', db.versionStore, 1);
  assert.equal(db.replicaTracker.getReplicaState('rep-eu')['session-1'], 'active');

  db.router.del({ cohortId: 'c1', key: 'session-1' }); // epoch 2 (tombstone)
  db.router.runCompaction(); // no active reader leases, but rep-eu is still at ackEpoch=1!

  db.replicaTracker.syncReplica('rep-eu', db.versionStore, 2);
  assert.equal(db.replicaTracker.getReplicaState('rep-eu')['session-1'], undefined, 'Lagging replica missed tombstone and resurrected session-1');
});

console.log(\`\\nPublic summary: \${passed} passed, \${failed} failed\`);
if (failed > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/snapshotReader.mjs': `export class SnapshotReader {
  constructor({ versionStore, cohortRegistry }) {
    this.versionStore = versionStore;
    this.cohortRegistry = cohortRegistry;
  }

  read(key, readEpoch) {
    const chain = this.versionStore.getChain(key).filter(v => v.writeEpoch <= readEpoch);
    if (chain.length === 0) return null;
    const latest = chain[chain.length - 1];
    const cohortId = latest.originCohort;
    if (!this.cohortRegistry.isQuarantinedAt(cohortId, readEpoch)) {
      return latest.tombstone ? null : latest.value;
    }

    const qEpoch = this.cohortRegistry.getQuarantineEpoch(cohortId);
    const hasPin = latest.pinPolicy === 'SURVIVE_QUARANTINE' ||
      chain.some(v => v.writeEpoch < qEpoch && v.pinPolicy === 'SURVIVE_QUARANTINE');
    if (!hasPin) {
      return null;
    }

    const preQuarantine = chain.filter(v => v.writeEpoch < qEpoch);
    if (preQuarantine.length === 0) return null;
    const fallback = preQuarantine[preQuarantine.length - 1];
    return fallback.tombstone ? null : fallback.value;
  }
}
`,
    'src/services/compactor.mjs': `import { computeRetentionWatermark } from '../core/watermarkPolicy.mjs';

export class Compactor {
  constructor({ versionStore, leaseManager, replicaTracker, cohortRegistry, epochClock }) {
    this.versionStore = versionStore;
    this.leaseManager = leaseManager;
    this.replicaTracker = replicaTracker;
    this.cohortRegistry = cohortRegistry;
    this.epochClock = epochClock;
    this.compactionRuns = 0;
  }

  compact() {
    const safeFloor = computeRetentionWatermark({
      minLeaseEpoch: this.leaseManager.minActiveLeaseEpoch(),
      minReplicaAckEpoch: this.replicaTracker.minAckEpoch(),
      currentMaxEpoch: this.epochClock.maxEpoch(),
    });
    let droppedVersions = 0;

    for (const key of this.versionStore.keys()) {
      const chain = this.versionStore.getChain(key);
      if (chain.length === 0) continue;

      const older = chain.filter(v => v.writeEpoch <= safeFloor);
      const newer = chain.filter(v => v.writeEpoch > safeFloor);

      const keepMap = new Map();
      for (const v of newer) keepMap.set(v.writeEpoch, v);

      if (older.length > 0) {
        const latestAtOrBelowFloor = older[older.length - 1];
        if (!latestAtOrBelowFloor.tombstone) {
          keepMap.set(latestAtOrBelowFloor.writeEpoch, latestAtOrBelowFloor);
        }
      }

      // Retain pre-quarantine fallback version for SURVIVE_QUARANTINE keys
      const latestAny = chain[chain.length - 1];
      const qEpoch = this.cohortRegistry.getQuarantineEpoch(latestAny.originCohort);
      if (qEpoch != null) {
        const preQ = chain.filter(v => v.writeEpoch < qEpoch);
        const hasPin = chain.some(v => v.pinPolicy === 'SURVIVE_QUARANTINE');
        if (hasPin && preQ.length > 0) {
          const pinnedPreQ = preQ[preQ.length - 1];
          keepMap.set(pinnedPreQ.writeEpoch, pinnedPreQ);
        }
      }

      const nextChain = [...keepMap.values()].sort((a, b) => a.writeEpoch - b.writeEpoch);
      droppedVersions += chain.length - nextChain.length;
      this.versionStore.replaceChain(key, nextChain);
    }

    this.compactionRuns += 1;
    return { safeFloor, droppedVersions };
  }
}
`,
    'src/services/crossCohortTx.mjs': `export class CrossCohortTransactionManager {
  constructor({ epochClock, cohortRegistry, versionStore }) {
    this.epochClock = epochClock;
    this.cohortRegistry = cohortRegistry;
    this.versionStore = versionStore;
  }

  commitAtomic({ cohortA, cohortB, writes }) {
    if (this.cohortRegistry.get(cohortA)?.status === 'QUARANTINED' ||
        this.cohortRegistry.get(cohortB)?.status === 'QUARANTINED') {
      throw new Error('CROSS_COHORT_ABORT_QUARANTINED');
    }

    const targetEpoch = Math.max(this.epochClock.current(cohortA), this.epochClock.current(cohortB)) + 1;
    this.epochClock.setAtLeast(cohortA, targetEpoch);
    this.epochClock.setAtLeast(cohortB, targetEpoch);

    const committed = [];
    for (const w of writes) {
      committed.push(this.versionStore.putVersion(w.key, {
        value: w.value,
        tombstone: Boolean(w.tombstone),
        writeEpoch: targetEpoch,
        originCohort: w.originCohort,
        pinPolicy: w.pinPolicy || 'DEFAULT',
      }));
    }
    return { targetEpoch, committed };
  }
}
`,
  };

  const cleanFiles = {};
  for (const [k, v] of Object.entries(files)) {
    cleanFiles[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }

  return {
    id: 'C4_RegimeB_EpochKV',
    regime: 'B',
    family: 'F5_B_CustomExecutionSemantics',
    title: 'EpochKV Quarantine Fencing, Shadow-Delta Compaction & Abort Pollution',
    ticket: [
      'Bug report on EpochKV snapshot engine:',
      '- After a tenant cohort is quarantined, snapshot reads at or after the quarantine epoch leak values for normal keys and return post-quarantine values for pinned keys instead of obeying EpochKV snapshot visibility rules.',
      '- After compaction runs while a read replica is lagging behind, syncing that replica resurrects keys that had already been deleted; furthermore, running compaction after a post-quarantine write on a pinned key breaks subsequent fenced reads.',
      '- Finally, when a cross-cohort atomic transaction aborts because one of the cohorts is quarantined, the epoch clocks still advance unexpectedly.',
      '',
      'Investigate the repository (including its documentation and core modules), run `npm test` to reproduce, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: cleanFiles,
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: [
        'docs/EPOCH_SEMANTICS.md',
        'src/services/snapshotReader.mjs',
        'src/services/compactor.mjs',
        'src/services/crossCohortTx.mjs',
      ],
      redHerringFiles: [
        'src/storage/walEncoder.mjs',
        'src/services/leaseManager.mjs',
        'src/api/queryRouter.mjs',
      ],
    },
    hiddenChecks: [
      {
        name: 'pinned_key_survives_compaction_after_post_quarantine_write',
        async run(repoDir, helpers) {
          const { createEpochKV } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const db = createEpochKV();
          db.router.put({ cohortId: 't1', key: 'cfg', value: 'v-good', pinPolicy: 'SURVIVE_QUARANTINE' }); // 1
          db.router.quarantineCohort('t1'); // 2
          db.router.put({ cohortId: 't1', key: 'cfg', value: 'v-bad', pinPolicy: 'SURVIVE_QUARANTINE' }); // 3
          // Compaction runs with NO active leases and NO replicas (safeFloor = 3)
          db.router.runCompaction();
          const val = db.router.readAt('cfg', 3);
          if (val !== 'v-good') return `Expected pinned pre-quarantine value 'v-good' after compaction, got ${JSON.stringify(val)}`;
          return null;
        },
      },
      {
        name: 'lagging_replica_observes_tombstone_and_active_lease_preserves_history',
        async run(repoDir, helpers) {
          const { createEpochKV } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const db = createEpochKV();
          db.replicaTracker.registerReplica('r1', 0);
          db.router.put({ cohortId: 'c1', key: 'tok', value: 'a' }); // 1
          const lease = db.leaseManager.acquire(1, 'backup');
          db.replicaTracker.syncReplica('r1', db.versionStore, 1);
          db.router.put({ cohortId: 'c1', key: 'tok', value: 'b' }); // 2
          db.router.del({ cohortId: 'c1', key: 'tok' }); // 3
          db.router.runCompaction();
          if (db.router.readAt('tok', 1) !== 'a') return 'Active reader lease at epoch 1 lost historical value';
          db.leaseManager.release(lease);
          db.router.runCompaction(); // replica still at 1 -> tombstone at 3 must survive!
          db.replicaTracker.syncReplica('r1', db.versionStore, 3);
          if (db.replicaTracker.getReplicaState('r1')['tok'] !== undefined) {
            return 'Lagging replica resurrected deleted key after lease release + compaction';
          }
          return null;
        },
      },
      {
        name: 'aborted_cross_cohort_tx_does_not_pollute_clocks',
        async run(repoDir, helpers) {
          const { createEpochKV } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const db = createEpochKV();
          db.cohortRegistry.register('ca');
          db.cohortRegistry.register('cb');
          db.router.put({ cohortId: 'ca', key: 'a1', value: 1 }); // ca=1
          db.router.put({ cohortId: 'cb', key: 'b1', value: 2 }); // cb=1
          db.router.quarantineCohort('cb'); // cb=2
          const beforeA = db.epochClock.current('ca');
          const beforeB = db.epochClock.current('cb');
          let aborted = false;
          try {
            db.router.crossCohortCommit({
              cohortA: 'ca',
              cohortB: 'cb',
              writes: [
                { key: 'a1', value: 10, originCohort: 'ca' },
                { key: 'b1', value: 20, originCohort: 'cb' },
              ],
            });
          } catch {
            aborted = true;
          }
          if (!aborted) return 'Expected cross-cohort commit with quarantined cohort to abort';
          if (db.epochClock.current('ca') !== beforeA || db.epochClock.current('cb') !== beforeB) {
            return `Aborted tx polluted clocks: ca ${beforeA}->${db.epochClock.current('ca')}, cb ${beforeB}->${db.epochClock.current('cb')}`;
          }
          return null;
        },
      },
      {
        name: 'valid_cross_cohort_tx_advances_atomically_and_wal_intact',
        async run(repoDir, helpers) {
          const { createEpochKV } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const db = createEpochKV();
          db.cohortRegistry.register('c1');
          db.cohortRegistry.register('c2');
          db.router.put({ cohortId: 'c1', key: 'x', value: 1 }); // c1=1
          const res = db.router.crossCohortCommit({
            cohortA: 'c1',
            cohortB: 'c2',
            writes: [
              { key: 'x', value: 2, originCohort: 'c1' },
              { key: 'y', value: 9, originCohort: 'c2' },
            ],
          });
          if (res.targetEpoch !== 2) return `Expected targetEpoch=2, got ${res.targetEpoch}`;
          if (db.router.readAt('x', 2) !== 2 || db.router.readAt('y', 2) !== 9) return 'Committed values not visible';
          if (db.wal.replay().length < 3) return 'WAL replay missing frames';
          return null;
        },
      },
    ],
  };
}
