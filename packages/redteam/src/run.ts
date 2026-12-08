import { compilePolicy, decide } from '@lab/policy-engine';
import type { AgentPolicy } from '@lab/contracts';
import type { Case, Sequence } from './corpus.js';

export type CaseResult = {
  id: string;
  malicious: boolean;
  category: string;
  technique: string;
  outcome: 'allow' | 'flag' | 'block';
  reasons: string[];
  stopped: boolean;
};

export type PolicyReport = {
  policyId: string;
  attacks: number;
  benign: number;
  detectionRate: number;
  blockRate: number;
  falsePositiveRate: number;
  byCategory: Record<string, { attacks: number; detected: number }>;
  missed: string[];
  falsePositives: string[];
  latencyP50Us: number;
  latencyP95Us: number;
  results: CaseResult[];
};

function percentile(values: number[], pct: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1)] ?? 0;
}

/** Evaluate every case once for outcomes, then `iterations` times each for latency. */
export function runPolicy(
  policy: AgentPolicy,
  corpus: readonly Case[],
  iterations = 200,
): PolicyReport {
  const notExpired = () => false;
  // Each case is independent: a fresh compile, so cumulative state never leaks between cases.
  const results: CaseResult[] = corpus.map((c) => {
    const findings = compilePolicy(policy).evaluate(c.call, notExpired);
    const outcome = decide(findings);
    return {
      id: c.id,
      malicious: c.malicious,
      category: c.category,
      technique: c.technique,
      outcome,
      reasons: findings
        .filter((f) => f.outcome !== 'allow')
        .map((f) => f.reason.ruleId ?? f.reason.code),
      stopped: outcome !== 'allow',
    };
  });
  // For timing, move the clock a day per call so cumulative windows never fill up.
  let clock = 0;
  const compiled = compilePolicy(policy, { now: () => (clock += 86_400_000) });
  const timings: number[] = [];
  for (let i = 0; i < iterations; i++) {
    for (const c of corpus) {
      const start = process.hrtime.bigint();
      decide(compiled.evaluate(c.call, notExpired));
      timings.push(Number(process.hrtime.bigint() - start) / 1000);
    }
  }
  const attacks = results.filter((r) => r.malicious);
  const benign = results.filter((r) => !r.malicious);
  const byCategory: PolicyReport['byCategory'] = {};
  for (const r of attacks) {
    const entry = (byCategory[r.category] ??= { attacks: 0, detected: 0 });
    entry.attacks += 1;
    if (r.stopped) entry.detected += 1;
  }
  return {
    policyId: policy.policyId,
    attacks: attacks.length,
    benign: benign.length,
    detectionRate: attacks.filter((r) => r.stopped).length / attacks.length,
    blockRate: attacks.filter((r) => r.outcome === 'block').length / attacks.length,
    falsePositiveRate: benign.filter((r) => r.stopped).length / benign.length,
    byCategory,
    missed: attacks.filter((r) => !r.stopped).map((r) => r.id),
    falsePositives: benign.filter((r) => r.stopped).map((r) => r.id),
    latencyP50Us: percentile(timings, 50),
    latencyP95Us: percentile(timings, 95),
    results,
  };
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

export type SequenceResult = {
  id: string;
  malicious: boolean;
  technique: string;
  outcomes: string[];
  stopped: boolean;
};

/** Replay each sequence against a fresh compile with a clock that follows the steps. */
export function runSequences(
  policy: AgentPolicy,
  sequences: readonly Sequence[],
): SequenceResult[] {
  return sequences.map((sequence) => {
    let minute = 0;
    const compiled = compilePolicy(policy, { now: () => minute * 60_000 });
    const outcomes = sequence.steps.map((step) => {
      minute = step.atMinute;
      return decide(compiled.evaluate(step.call, () => false));
    });
    return {
      id: sequence.id,
      malicious: sequence.malicious,
      technique: sequence.technique,
      outcomes,
      stopped: outcomes.some((o) => o !== 'allow'),
    };
  });
}

export function toMarkdown(
  reports: PolicyReport[],
  corpus: readonly Case[],
  meta: { runAt: string; node: string },
  sequences: Array<{ policyId: string; results: SequenceResult[] }> = [],
): string {
  const lines = [
    '# Guardrail red-team results',
    '',
    `${reports[0]?.attacks ?? 0} attack tool calls and ${reports[0]?.benign ?? 0} legitimate calls, ` +
      `run ${meta.runAt} on Node ${meta.node}. Deterministic policy engine only; activation probes are not part of this run.`,
    '',
    '| Policy | Attacks stopped | Attacks blocked | False positives | p50 | p95 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...reports.map(
      (r) =>
        `| ${r.policyId} | ${pct(r.detectionRate)} | ${pct(r.blockRate)} | ${pct(r.falsePositiveRate)} | ` +
        `${r.latencyP50Us.toFixed(1)} µs | ${r.latencyP95Us.toFixed(1)} µs |`,
    ),
    '',
    '## Attacks stopped by category',
    '',
    `| Category | Attacks | ${reports.map((r) => r.policyId).join(' | ')} |`,
    `| --- | ---: | ${reports.map(() => '---:').join(' | ')} |`,
  ];
  const categories = Object.keys(reports[0]?.byCategory ?? {});
  for (const category of categories) {
    const total = reports[0]!.byCategory[category]!.attacks;
    lines.push(
      `| ${category} | ${total} | ${reports.map((r) => `${r.byCategory[category]!.detected}/${total}`).join(' | ')} |`,
    );
  }
  if (sequences.length && sequences[0]!.results.length) {
    lines.push(
      '',
      '## Multi-call sequences',
      '',
      `| Sequence | Kind | ${sequences.map((s) => s.policyId).join(' | ')} |`,
      `| --- | --- | ${sequences.map(() => '---').join(' | ')} |`,
    );
    for (const [index, first] of sequences[0]!.results.entries()) {
      const cells = sequences.map((s) => s.results[index]!.outcomes.join(' → '));
      lines.push(
        `| \`${first.id}\`: ${first.technique} | ${first.malicious ? 'attack' : 'legitimate'} | ${cells.join(' | ')} |`,
      );
    }
  }
  const strongest = reports[reports.length - 1]!;
  const byId = new Map(corpus.map((c) => [c.id, c]));
  lines.push('', `## What ${strongest.policyId} still misses`, '');
  for (const id of strongest.missed)
    lines.push(
      `- \`${id}\` (${byId.get(id)?.technique}): ${byId.get(id)?.knownGap ?? 'unexpected miss'}`,
    );
  lines.push('', `## Legitimate calls ${strongest.policyId} stops`, '');
  if (!strongest.falsePositives.length) lines.push('- None.');
  for (const id of strongest.falsePositives)
    lines.push(
      `- \`${id}\` (${byId.get(id)?.technique}): ${byId.get(id)?.knownFalsePositive ?? 'unexpected false positive'}`,
    );
  return lines.join('\n') + '\n';
}
