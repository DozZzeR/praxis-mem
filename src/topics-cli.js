import { Store } from './store.js';

const [cmd, ...rest] = process.argv.slice(2);

function flag(name) {
  const idx = rest.indexOf(name);
  return idx >= 0 ? rest[idx + 1] : undefined;
}

function flags(name) {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === name && rest[i + 1] !== undefined) out.push(rest[i + 1]);
  }
  return out;
}

function usage() {
  console.error([
    'Usage: node src/topics-cli.js <command> [options]',
    '  create --slug SLUG [--parent ID] [--id ID] [--name NAME] [--desc TEXT] [--alias A]... [--summary TEXT]',
    '  update ID [--name NAME] [--desc TEXT] [--alias A]... [--summary TEXT] [--archive|--unarchive]',
    '  rename ID SLUG [DISPLAY_NAME]',
    '  move ID NEW_PARENT_ID|root',
    '  bind CLAIM_ID SCOPE_ID...',
    '  list [--parent ID] [--limit N] [--cursor C]',
    '  describe ID [--children]',
    '  search QUERY [--limit N]',
  ].join('\n'));
  process.exitCode = 2;
}

if (!cmd) {
  usage();
} else {
  const store = new Store();
  try {
    let out;
    if (cmd === 'create') {
      const slug = flag('--slug');
      if (!slug) throw Error('Missing --slug');
      out = store.createScope({
        id: flag('--id'),
        parent_id: flag('--parent') ?? null,
        slug,
        display_name: flag('--name'),
        description: flag('--desc') ?? '',
        aliases: flags('--alias'),
        summary_text: flag('--summary') ?? null,
        summary_source: flag('--summary') ? 'cli' : null,
      });
    } else if (cmd === 'update') {
      const id = rest[0];
      if (!id) throw Error('Missing scope ID');
      const patch = {};
      if (flag('--name') !== undefined) patch.display_name = flag('--name');
      if (flag('--desc') !== undefined) patch.description = flag('--desc');
      if (flags('--alias').length) patch.aliases = flags('--alias');
      if (flag('--summary') !== undefined) {
        patch.summary_text = flag('--summary');
        patch.summary_source = 'cli';
      }
      if (rest.includes('--archive')) patch.archived = true;
      if (rest.includes('--unarchive')) patch.archived = false;
      out = store.updateScope(id, patch);
    } else if (cmd === 'rename') {
      const [id, slug, displayName] = rest;
      if (!id || !slug) throw Error('Usage: rename ID SLUG [DISPLAY_NAME]');
      out = store.renameScope(id, slug, displayName);
    } else if (cmd === 'move') {
      const [id, target] = rest;
      if (!id || !target) throw Error('Usage: move ID NEW_PARENT_ID|root');
      out = store.moveScope(id, target === 'root' ? null : target);
    } else if (cmd === 'bind') {
      const [claimId, ...scopeIds] = rest;
      if (!claimId) throw Error('Usage: bind CLAIM_ID SCOPE_ID...');
      out = store.setClaimTopics(claimId, scopeIds);
    } else if (cmd === 'list') {
      out = store.call('list_scopes', {
        parent_id: flag('--parent') ?? null,
        include_description: true,
        limit: flag('--limit') ? Number(flag('--limit')) : 20,
        cursor: flag('--cursor'),
      });
    } else if (cmd === 'describe') {
      const id = rest[0];
      if (!id) throw Error('Missing scope ID');
      out = store.call('describe_scope', {
        scope_id: id,
        include_children: rest.includes('--children'),
        include_summary: true,
      });
    } else if (cmd === 'search') {
      const query = rest[0];
      if (!query) throw Error('Missing search query');
      out = store.call('search_scopes', {
        query,
        limit: flag('--limit') ? Number(flag('--limit')) : 10,
      });
    } else {
      usage();
    }
    if (out !== undefined) console.log(JSON.stringify(out, null, 2));
  } finally {
    store.close();
  }
}
