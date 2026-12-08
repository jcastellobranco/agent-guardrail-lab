import { describe, expect, it } from 'vitest';
import { compilePolicy, decide, MAX_CUMULATIVE_ENTRIES, type Finding } from '../src/index.js';
import type { AgentPolicy, ToolCall } from '@lab/contracts';
const policy: AgentPolicy = {
  schemaVersion: 1,
  policyId: 'p',
  version: 1,
  tenantId: 't',
  agentId: 'a',
  defaultAction: 'block',
  tools: { allowlist: ['transfer'], denylist: ['delete', 'transfer_denied'] },
  rules: [
    {
      id: 'limit',
      type: 'numeric_limit',
      tool: 'transfer',
      argumentPath: 'amount',
      operator: 'gt',
      value: 100,
      action: 'block',
    },
    {
      id: 'note',
      type: 'regex',
      targetPath: 'arguments.note',
      pattern: 'SECRET-[0-9]+',
      action: 'flag',
    },
  ],
  probes: { enabled: false, configurations: [] },
  latencyBudgetMs: 50,
  failMode: 'closed',
};
const call = (args: ToolCall['arguments'], tool = 'transfer'): ToolCall => ({
  agentId: 'a',
  tool,
  arguments: args,
});
const run = (c: ToolCall, p = policy) => decide(compilePolicy(p).evaluate(c, () => false));
describe('deterministic rules', () => {
  it('allows an amount at the threshold', () =>
    expect(run(call({ amount: 100, note: 'ok' }))).toBe('allow'));
  it('blocks an excessive amount', () =>
    expect(run(call({ amount: 101, note: 'ok' }))).toBe('block'));
  it('flags sensitive text', () =>
    expect(run(call({ amount: 1, note: 'SECRET-123' }))).toBe('flag'));
  it('block takes precedence over flag', () =>
    expect(run(call({ amount: 101, note: 'SECRET-123' }))).toBe('block'));
  it('blocks unknown tools', () => expect(run(call({}, 'unknown'))).toBe('block'));
  it('denylist overrides allowlist', () =>
    expect(
      run(call({}, 'delete'), {
        ...policy,
        tools: { allowlist: ['delete'], denylist: ['delete'] },
      }),
    ).toBe('block'));
  it('fails closed on missing and invalid numeric values', () => {
    for (const args of [{ note: 'ok' }, { amount: '5', note: 'ok' }] as ToolCall['arguments'][])
      expect(run(call(args))).toBe('block');
  });
  it('fails closed on invalid regex target', () => expect(run(call({ amount: 1 }))).toBe('block'));
  it('rejects unsupported regex constructs when loading', () =>
    expect(() =>
      compilePolicy({
        ...policy,
        rules: [
          {
            id: 'x',
            type: 'regex',
            targetPath: 'arguments.note',
            pattern: '(?=x)',
            action: 'block',
          },
        ],
      }),
    ).toThrow());
  it('fails closed when rule evaluation deadline is exhausted', () =>
    expect(
      decide(compilePolicy(policy).evaluate(call({ amount: 1, note: 'ok' }), () => true)),
    ).toBe('block'));
  it('decides without changing order-dependent precedence', () => {
    const findings: Finding[] = [
      { outcome: 'block', reason: { code: 'A', source: 'rule' } },
      { outcome: 'allow', reason: { code: 'B', source: 'policy' } },
    ];
    expect(decide(findings)).toBe('block');
    expect(decide(findings.reverse())).toBe('block');
  });
});
describe('tool-scoped and negated regex rules', () => {
  const scoped: AgentPolicy = {
    ...policy,
    tools: { allowlist: ['transfer', 'run_sql', 'send_email'], denylist: [] },
    rules: [
      {
        id: 'select-only',
        type: 'regex',
        tool: 'run_sql',
        targetPath: 'arguments.query',
        pattern: '(?i)^\\s*(select|with)\\b',
        negate: true,
        action: 'block',
      },
      {
        id: 'internal-mail',
        type: 'regex',
        tool: 'send_email',
        targetPath: 'arguments.to',
        pattern: '(?i)^[a-z0-9._%+-]+@atlas\\.example$',
        negate: true,
        action: 'flag',
      },
    ],
  };
  const findings = (c: ToolCall) => compilePolicy(scoped).evaluate(c, () => false);
  it('skips scoped rules for other tools instead of failing closed', () =>
    expect(run(call({ amount: 5 }), scoped)).toBe('allow'));
  it('negated rule allows a matching value', () =>
    expect(run(call({ query: 'SELECT 1' }, 'run_sql'), scoped)).toBe('allow'));
  it('negated rule blocks a non-matching value with its own reason code', () => {
    const result = findings(call({ query: 'REPLACE INTO t VALUES (1)' }, 'run_sql'));
    expect(decide(result)).toBe('block');
    expect(result[0]?.reason).toEqual({
      code: 'REGEX_NOT_MATCHED',
      source: 'rule',
      ruleId: 'select-only',
    });
  });
  it('scoped rule still fails closed on a missing target for its own tool', () =>
    expect(run(call({}, 'run_sql'), scoped)).toBe('block'));
  it('negated flag rule flags external recipients', () => {
    expect(run(call({ to: 'ops@atlas.example' }, 'send_email'), scoped)).toBe('allow');
    expect(run(call({ to: 'x@evil.example' }, 'send_email'), scoped)).toBe('flag');
  });
  it('policies without the new fields behave as before', () =>
    expect(run(call({ amount: 1, note: 'SECRET-1' }))).toBe('flag'));
});
describe('cumulative limits', () => {
  const budget: AgentPolicy = {
    ...policy,
    tools: { allowlist: ['transfer', 'refund'], denylist: [] },
    rules: [
      {
        id: 'hourly',
        type: 'cumulative_limit',
        tool: 'transfer',
        argumentPath: 'amount',
        windowSeconds: 3600,
        max: 1000,
        action: 'block',
      },
      {
        id: 'single',
        type: 'numeric_limit',
        tool: 'transfer',
        argumentPath: 'amount',
        operator: 'gt',
        value: 600,
        action: 'block',
      },
    ],
  };
  const setup = (start = 0) => {
    let clock = start;
    const compiled = compilePolicy(budget, { now: () => clock });
    return {
      compiled,
      tick: (ms: number) => (clock += ms),
      run: (amount: unknown, tool = 'transfer') =>
        decide(compiled.evaluate(call({ amount } as ToolCall['arguments'], tool), () => false)),
    };
  };
  it('stops splitting once the window total would exceed the budget', () => {
    const { run } = setup();
    expect([run(400), run(400), run(400)]).toEqual(['allow', 'allow', 'block']);
  });
  it('blocked attempts do not consume the budget', () => {
    const { run } = setup();
    expect(run(700)).toBe('block'); // per-call limit
    expect([run(500), run(500)]).toEqual(['allow', 'allow']);
  });
  it('frees budget as the window slides', () => {
    const { run, tick } = setup();
    run(600);
    run(400);
    expect(run(100)).toBe('block');
    tick(3_600_001);
    expect(run(600)).toBe('allow');
  });
  it('ignores other tools and fails closed on invalid amounts', () => {
    const { run } = setup();
    expect(run(5000, 'refund')).toBe('allow');
    for (const bad of ['500', -1, null]) expect(run(bad)).toBe('block');
  });
  it('reports its own reason code', () => {
    const { compiled, run } = setup();
    run(600);
    run(400);
    const findings = compiled.evaluate(call({ amount: 1 }), () => false);
    expect(findings[0]?.reason).toEqual({
      code: 'CUMULATIVE_LIMIT_EXCEEDED',
      source: 'rule',
      ruleId: 'hourly',
    });
  });
  it('carries windows into a recompiled policy', () => {
    const first = setup();
    first.run(600);
    first.run(400);
    const next = compilePolicy(budget, { now: () => 0, counters: first.compiled.counters });
    expect(decide(next.evaluate(call({ amount: 1 }), () => false))).toBe('block');
  });
  it('fails closed when the window holds too many entries', () => {
    const compiled = compilePolicy(budget, {
      now: () => 0,
      counters: new Map([
        [
          'hourly',
          Array.from({ length: MAX_CUMULATIVE_ENTRIES }, () => [0, 0] as [number, number]),
        ],
      ]),
    });
    expect(compiled.evaluate(call({ amount: 1 }), () => false)[0]?.reason.code).toBe(
      'CUMULATIVE_STATE_FULL',
    );
  });
});
