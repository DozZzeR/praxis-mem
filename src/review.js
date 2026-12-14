import { Store } from './store.js';

const [id, rev, decision, reason] = process.argv.slice(2);
if (!id || !rev || !decision || !reason) {
  console.error('Usage: node src/review.js CLAIM_ID VERSION supported|refuted "owner assessment"');
  process.exitCode = 2;
} else {
  const store = new Store();
  try {
    console.log(JSON.stringify(store.review(id, Number(rev), decision, reason)));
  } finally {
    store.close();
  }
}
