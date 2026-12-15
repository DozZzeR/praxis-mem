import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runProbe } from '../src/probe-mempalace.js';

const fakeServer = fileURLToPath(new URL('../scripts/fake-mempalace-server.js', import.meta.url));

test('MemPalace MCP probe completes full round-trip over real stdio transport', async () => {
  const report = await runProbe({
    transport: 'stdio',
    command: process.execPath,
    args: [fakeServer],
    wing: 'trialmem_probe_test',
    room: 'index',
  });
  assert.equal(report.passed, true);
  assert.equal(report.required_tools_present, true);
  assert.equal(report.search_returns_drawer_id, false);
  assert.equal(report.round_trip.add.chunks, 1);
  assert.equal(report.round_trip.search_en.marker_matched, true);
  assert.equal(report.round_trip.get.matched_content, true);
  assert.equal(report.round_trip.list.contains_id, true);
  assert.equal(report.round_trip.update.updated_marker_matched, true);
  assert.equal(report.round_trip.update.old_marker_absent, true);
  assert.equal(report.bilingual.ru_marker_matched, true);
  assert.equal(report.round_trip.delete.clean, true);
});
