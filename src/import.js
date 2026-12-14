import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from './store.js';

export function readExcerpt(mode, args) {
  let content, source, rootSource;
  const quote = args.at(-1);
  if (!quote?.trim() || quote.length > 800) throw Error('Expected an exact excerpt of 1–800 characters');
  if (mode === 'git' && args.length === 4) {
    const [repo, sha, path] = args;
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Expected a full commit SHA');
    const git = (...cmd) => execFileSync('git',['-C',repo,...cmd],{ encoding:'utf8' });
    if (git('cat-file','-t',sha).trim() !== 'commit') throw Error('Expected a commit');
    const ref = sha + ':' + path;
    content = git('cat-file','blob',ref);
    source = 'git:' + ref;
    rootSource = 'git-blob:' + git('rev-parse',ref).trim();
  } else if (mode === 'file' && args.length === 2) {
    const bytes = readFileSync(args[0]);
    content = bytes.toString('utf8');
    rootSource = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    source = pathToFileURL(resolve(args[0])).href + '#' + rootSource;
  } else throw Error('Usage: import.js git REPO SHA PATH QUOTE | file PATH QUOTE');
  if (!content.includes(quote)) throw Error('excerpt_mismatch');
  return { text:quote, source, rootSource, origin:'verified_excerpt' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const excerpt = readExcerpt(process.argv[2], process.argv.slice(3));
  const store = new Store();
  try { console.log(store.importExcerpt(excerpt)); } finally { store.close(); }
}
