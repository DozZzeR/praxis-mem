import { Store } from './store.js';
import { MemPalaceProvider } from './provider.js';

const [cmd] = process.argv.slice(2);

function makeProviderFromEnv() {
  const url = process.env.TRIALMEM_MEMPALACE_URL;
  const command = process.env.TRIALMEM_MEMPALACE_CMD;
  if (!url && !command) return null;
  const args = process.env.TRIALMEM_MEMPALACE_ARGS ? JSON.parse(process.env.TRIALMEM_MEMPALACE_ARGS) : [];
  return new MemPalaceProvider({
    transport: url ? 'sse' : 'stdio',
    url,
    token: process.env.TRIALMEM_MEMPALACE_TOKEN,
    command,
    args,
    wingPrefix: process.env.TRIALMEM_MEMPALACE_WING_PREFIX || 'trialmem_idx',
    timeoutMs: Number(process.env.TRIALMEM_MEMPALACE_TIMEOUT_MS || 5000),
  });
}

if (!cmd || !['status', 'sync', 'rebuild'].includes(cmd)) {
  console.error('Usage: node src/index-cli.js status | sync | rebuild');
  process.exitCode = 2;
} else {
  const store = new Store();
  const provider = makeProviderFromEnv();
  try {
    if (cmd === 'status') {
      console.log(JSON.stringify(store.indexSync.status(provider), null, 2));
    } else if (cmd === 'sync') {
      if (!provider) throw Error('Configure TRIALMEM_MEMPALACE_CMD or TRIALMEM_MEMPALACE_URL for semantic sync');
      const res = await store.indexSync.flush(provider);
      console.log(JSON.stringify({ ...res, status: store.indexSync.status(provider) }, null, 2));
    } else if (cmd === 'rebuild') {
      if (!provider) throw Error('Configure TRIALMEM_MEMPALACE_CMD or TRIALMEM_MEMPALACE_URL for semantic rebuild');
      const res = await store.indexSync.rebuild(provider);
      console.log(JSON.stringify({ ...res, status: store.indexSync.status(provider) }, null, 2));
    }
  } finally {
    await provider?.close();
    store.close();
  }
}
