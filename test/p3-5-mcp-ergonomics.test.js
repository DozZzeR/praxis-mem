// P3.5 Task A — Reproducing & Regression Tests for MCP Tag Ergonomics (COGNITIVE_TOOLS)
// Verifies machine-checkable JSON Schema constraints, concrete non-mutating error guidance,
// minimal/read-only schema byte compactness, and full backward compatibility (including Unicode slugs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { CognitiveFacade, getCognitiveToolsForProfile } from '../src/cognitive.js';

function makeFacade(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const retriever = new HybridRetriever(store, null);
  return new CognitiveFacade(store, retriever, { agentId: 'agent-ergo', profile: 'minimal', episodeSource: 'test:ergo' });
}

test('TaskA-1: COGNITIVE_TOOLS schemas expose machine-checkable slug constraints and stay compact', () => {
  const minTools = getCognitiveToolsForProfile('minimal');
  const roTools = getCognitiveToolsForProfile('read-only');

  const minBytes = Buffer.byteLength(JSON.stringify(minTools), 'utf8');
  const roBytes = Buffer.byteLength(JSON.stringify(roTools), 'utf8');
  assert.ok(minBytes < 2200, `minimal schema must stay < 2200 bytes, got ${minBytes}`);
  assert.ok(roBytes < 1000, `read-only schema must stay < 1000 bytes, got ${roBytes}`);

  const byName = Object.fromEntries(minTools.map(x => [x.name, x]));
  const tagFields = [
    ['recall', 'present'],
    ['recall', 'absent'],
    ['remember', 'applies'],
    ['remember', 'excludes'],
    ['revise', 'applies'],
    ['revise', 'excludes'],
  ];
  for (const [toolName, field] of tagFields) {
    const prop = byName[toolName].inputSchema.properties[field];
    assert.equal(prop.type, 'array', `${toolName}.${field} must be array`);
    assert.equal(prop.maxItems, 20, `${toolName}.${field} must declare maxItems=20`);
    assert.equal(prop.items.type, 'string');
    assert.equal(prop.items.minLength, 1, `${toolName}.${field}.items must declare minLength=1`);
    assert.equal(prop.items.maxLength, 64, `${toolName}.${field}.items must declare maxLength=64`);
    assert.ok(typeof prop.items.pattern === 'string' && prop.items.pattern.length > 0, `${toolName}.${field}.items must declare pattern`);
    // Ensure pattern compiles cleanly in standard ECMA-262 (without /u flag) and accepts valid Unicode + ASCII slugs while rejecting spaces
    const re = new RegExp(prop.items.pattern);
    assert.equal(re.test('multi-consumer'), true);
    assert.equal(re.test('bin/cli_v1.2'), true);
    assert.equal(re.test('прод/оплата'), true, 'Schema pattern must preserve Unicode slug backward compatibility');
    assert.equal(re.test('multi consumer prose'), false, 'Schema pattern must reject spaces');
  }

  // Tool or property descriptions must clearly explain slug format upfront
  const remSchemaStr = JSON.stringify(byName.remember);
  const revSchemaStr = JSON.stringify(byName.revise);
  assert.match(remSchemaStr, /slug|no spaces/i, 'remember schema must describe slug/no-space format upfront');
  assert.match(revSchemaStr, /slug|no spaces/i, 'revise schema must describe slug/no-space format upfront');
  assert.equal(byName.remember.inputSchema.properties.text.maxLength, 800, 'remember.text must declare maxLength=800');
  assert.equal(byName.revise.inputSchema.properties.text.maxLength, 800, 'revise.text must declare maxLength=800');
  assert.equal(byName.revise.inputSchema.properties.reason.maxLength, 800, 'revise.reason must declare maxLength=800');
});

test('TaskA-2: invalid_tag error explains allowed slug format concretely without mutating or suggesting tag removal', async t => {
  const cog = makeFacade(t);
  await assert.rejects(
    async () => cog.call('remember', {
      text: 'Keep distinct stages in separate modules.',
      kind: 'practice',
      applies: ['multi-consumer service where pricing evolves'],
    }),
    err => {
      assert.match(err.message, /^invalid_tag:/, 'Must retain invalid_tag: prefix for backward compatibility');
      assert.match(err.message, /applies/, 'Must name offending field');
      assert.match(err.message, /no spaces/i, 'Must state spaces are forbidden');
      assert.match(err.message, /1-64/, 'Must state length limit');
      assert.match(err.message, /multi-consumer|bin\/cli/, 'Must provide concrete slug example');
      assert.doesNotMatch(err.message, /omit|drop|remove.*tag/i, 'Must NOT tell model to drop tags');
      return true;
    },
  );

  // Confirm nothing was silently coerced or saved into the store
  const recallRes = await cog.call('recall', { query: 'separate modules' });
  assert.equal(recallRes, 'No matching memories.');
});

test('TaskA-3: backward compatibility preserved for valid ASCII/Unicode slugs, dedup, maxItems, and text_too_long detail', async t => {
  const cog = makeFacade(t);
  const saved = await cog.call('remember', {
    text: 'Keep standalone scripts single-file.',
    kind: 'practice',
    applies: ['bin/cli', 'bin/cli', 'прод_v1.2'],
    excludes: ['multi-consumer'],
  });
  assert.match(saved, /\[C1:v1, candidate\]/);
  assert.match(saved, /if: bin\/cli, прод_v1\.2; not: multi-consumer/);

  const hit = await cog.call('recall', { query: 'standalone scripts', present: ['bin/cli', 'прод_v1.2'], absent: ['multi-consumer'] });
  assert.match(hit, /C1:v1/);

  // > 20 tags rejected cleanly
  await assert.rejects(
    async () => cog.call('remember', {
      text: 'Too many tags check',
      applies: Array.from({ length: 21 }, (_, i) => `tag-${i}`),
    }),
    /too_many_tags:applies/,
  );

  // text_too_long includes concrete limit and actual length
  await assert.rejects(
    async () => cog.call('remember', { text: 'x'.repeat(850) }),
    /text_too_long.*800.*850/,
  );
});
