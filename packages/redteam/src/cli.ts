import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORPUS } from './corpus.js';
import { POLICIES } from './policies.js';
import { runPolicy, toMarkdown } from './run.js';

// Usage: node dist/cli.js [outDir]  (default: ../../benchmarks)
const outDir = process.argv[2] ?? join(process.cwd(), '..', '..', 'benchmarks');
const runAt = new Date().toISOString().slice(0, 10);
const reports = Object.values(POLICIES).map((policy) => runPolicy(policy, CORPUS, 500));
const markdown = toMarkdown(reports, CORPUS, { runAt, node: process.versions.node });
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `redteam-${runAt}.md`), markdown);
writeFileSync(
  join(outDir, `redteam-${runAt}.json`),
  JSON.stringify({ runAt, node: process.versions.node, reports }, null, 2) + '\n',
);
process.stdout.write(markdown);
