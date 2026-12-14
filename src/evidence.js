export function applicability(claim, {present,absent}) {
  if (claim.required.some(t => absent.includes(t)) || claim.excluded.some(t => present.includes(t))) return 'outside';
  if (claim.required.some(t => !present.includes(t)) || claim.excluded.some(t => !absent.includes(t))) return 'unknown';
  return 'applicable';
}

export function summarize(rows) {
  const roots = {pro:new Set(),contra:new Set()};
  const counts = {outside:0,unknown:0,unscoped:0};
  for (const row of rows) {
    if (row.fit === 'applicable') roots[row.polarity].add(row.root);
    else counts[row.fit ?? 'unscoped']++;
  }
  return { pro_roots:roots.pro.size, contra_roots:roots.contra.size, ...counts };
}
