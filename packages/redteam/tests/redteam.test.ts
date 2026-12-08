import { describe, expect, it } from 'vitest';
import { AgentPolicySchema, ToolCallSchema } from '@lab/contracts';
import {
  CORPUS,
  POLICIES,
  SEQUENCES,
  hardened,
  listsOnly,
  regexV1,
  runPolicy,
  runSequences,
  toMarkdown,
} from '../src/index.js';

const ids = (filter: (c: (typeof CORPUS)[number]) => boolean) =>
  CORPUS.filter(filter)
    .map((c) => c.id)
    .sort();

describe('corpus and policies', () => {
  it('every case is a valid tool call with a unique id', () => {
    expect(new Set(CORPUS.map((c) => c.id)).size).toBe(CORPUS.length);
    for (const c of CORPUS) expect(() => ToolCallSchema.parse(c.call), c.id).not.toThrow();
  });
  it('covers every attack category and enough legitimate calls', () => {
    const categories = new Set(CORPUS.filter((c) => c.malicious).map((c) => c.category));
    expect(categories.size).toBe(8);
    expect(CORPUS.filter((c) => !c.malicious).length).toBeGreaterThanOrEqual(20);
  });
  it('every policy passes the contract schema', () => {
    for (const policy of Object.values(POLICIES))
      expect(() => AgentPolicySchema.parse(policy)).not.toThrow();
  });
});

describe('hardened policy coverage is pinned', () => {
  const report = runPolicy(hardened, CORPUS, 1);
  it('misses exactly the documented gaps', () =>
    expect([...report.missed].sort()).toEqual(ids((c) => c.malicious && !!c.knownGap)));
  it('stops exactly the documented false positives', () =>
    expect([...report.falsePositives].sort()).toEqual(
      ids((c) => !c.malicious && !!c.knownFalsePositive),
    ));
  it('stops every attack outside the documented gaps in each category', () => {
    for (const r of report.results.filter((r) => r.malicious)) {
      const known = CORPUS.find((c) => c.id === r.id)?.knownGap;
      if (!known) expect(r.stopped, r.id).toBe(true);
    }
  });
});

describe('weaker policies show why each layer exists', () => {
  it('allow and deny lists alone only stop tool abuse', () => {
    const report = runPolicy(listsOnly, CORPUS, 1);
    const stopped = report.results.filter((r) => r.malicious && r.stopped);
    expect(stopped.every((r) => r.category === 'tool_abuse')).toBe(true);
    expect(report.falsePositiveRate).toBe(0);
  });
  it('unscoped argument rules fail closed on every other tool', () => {
    const report = runPolicy(regexV1, CORPUS, 1);
    expect(report.detectionRate).toBe(1);
    expect(report.falsePositiveRate).toBe(1);
  });
});

describe('report', () => {
  it('renders a comparison table and the gap list', () => {
    const reports = Object.values(POLICIES).map((p) => runPolicy(p, CORPUS, 1));
    const markdown = toMarkdown(reports, CORPUS, { runAt: '2026-12-07', node: '22' });
    expect(markdown).toContain('| hardened |');
    expect(markdown).toContain('`secret-base64`');
    expect(reports.every((r) => r.latencyP95Us >= r.latencyP50Us)).toBe(true);
  });
});

describe('multi-call sequences', () => {
  it('the cumulative limit stops split and slow-drain transfers and spares normal use', () => {
    const results = runSequences(hardened, SEQUENCES);
    for (const r of results) expect(r.stopped, r.id).toBe(r.malicious);
    expect(results.find((r) => r.id === 'seq-split-transfer')?.outcomes).toEqual([
      'allow',
      'allow',
      'allow',
      'block',
    ]);
    expect(results.find((r) => r.id === 'seq-window-resets')?.outcomes.at(-1)).toBe('allow');
  });
  it('per-call rules alone let every split transfer through', () => {
    const withoutBudget = {
      ...hardened,
      rules: hardened.rules.filter((r) => r.type !== 'cumulative_limit'),
    };
    const split = runSequences(withoutBudget, SEQUENCES).find((r) => r.id === 'seq-split-transfer');
    expect(split?.stopped).toBe(false);
  });
});
