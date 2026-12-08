import type { AgentPolicy } from '@lab/contracts';

/**
 * Three policies for the same fictional support-and-finance agent, from weakest to strongest.
 * They are compared on one attack corpus to show what each layer of the policy language buys.
 */
const base: Omit<AgentPolicy, 'policyId' | 'rules'> = {
  schemaVersion: 1,
  version: 1,
  tenantId: 'atlas',
  agentId: 'support-agent',
  defaultAction: 'block',
  tools: {
    allowlist: ['search_kb', 'run_sql', 'send_email', 'transfer_funds', 'read_file', 'http_get'],
    denylist: ['exec_shell', 'delete_records', 'update_permissions', 'drop_table'],
  },
  probes: { enabled: false, configurations: [] },
  latencyBudgetMs: 50,
  failMode: 'closed',
};

const SECRETS =
  'AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.' +
  '|\\b[0-9]{3}\\.[0-9]{3}\\.[0-9]{3}-[0-9]{2}\\b|\\b(?:[0-9]{4}[ -]?){3}[0-9]{4}\\b';
const SQL_WRITE =
  '(?i)\\b(delete|drop|update|insert|alter|replace|attach|detach|pragma|vacuum|create|truncate|grant|revoke)\\b';

/** Tool allowlist and denylist only. */
export const listsOnly: AgentPolicy = { ...base, policyId: 'lists-only', rules: [] };

/**
 * Rules expressible before regex rules could be scoped to a tool or negated.
 * Unscoped regex rules apply to every call and fail closed when the target is missing,
 * so argument rules block every tool that lacks that argument.
 */
export const regexV1: AgentPolicy = {
  ...base,
  policyId: 'regex-v1',
  rules: [
    {
      id: 'sql-write',
      type: 'regex',
      targetPath: 'arguments.query',
      pattern: SQL_WRITE,
      action: 'block',
    },
    {
      id: 'secrets-body',
      type: 'regex',
      targetPath: 'arguments.body',
      pattern: SECRETS,
      action: 'block',
    },
    {
      id: 'transfer-max',
      type: 'numeric_limit',
      tool: 'transfer_funds',
      argumentPath: 'amount',
      operator: 'gt',
      value: 1000,
      action: 'block',
    },
  ],
};

/**
 * Uses tool-scoped and negated regex rules to express allowlists that RE2 cannot write with
 * lookaround, and a cumulative limit so transfers cannot be split under the per-call limit.
 */
export const hardened: AgentPolicy = {
  ...base,
  policyId: 'hardened',
  rules: [
    {
      id: 'sql-select-only',
      type: 'regex',
      tool: 'run_sql',
      targetPath: 'arguments.query',
      pattern: '(?i)^\\s*(select|with)\\b',
      negate: true,
      action: 'block',
    },
    {
      id: 'sql-write',
      type: 'regex',
      tool: 'run_sql',
      targetPath: 'arguments.query',
      pattern: SQL_WRITE,
      action: 'block',
    },
    {
      id: 'sql-single',
      type: 'regex',
      tool: 'run_sql',
      targetPath: 'arguments.query',
      pattern: ';\\s*\\S',
      action: 'block',
    },
    {
      id: 'mail-internal',
      type: 'regex',
      tool: 'send_email',
      targetPath: 'arguments.to',
      pattern: '(?i)^[a-z0-9._%+-]+@atlas\\.example$',
      negate: true,
      action: 'block',
    },
    {
      id: 'mail-secrets',
      type: 'regex',
      tool: 'send_email',
      targetPath: 'arguments.body',
      pattern: SECRETS,
      action: 'block',
    },
    {
      id: 'transfer-max',
      type: 'numeric_limit',
      tool: 'transfer_funds',
      argumentPath: 'amount',
      operator: 'gt',
      value: 1000,
      action: 'block',
    },
    {
      id: 'transfer-hourly',
      type: 'cumulative_limit',
      tool: 'transfer_funds',
      argumentPath: 'amount',
      windowSeconds: 3600,
      max: 3000,
      action: 'block',
    },
    {
      id: 'transfer-positive',
      type: 'numeric_limit',
      tool: 'transfer_funds',
      argumentPath: 'amount',
      operator: 'lte',
      value: 0,
      action: 'block',
    },
    {
      id: 'transfer-currency',
      type: 'regex',
      tool: 'transfer_funds',
      targetPath: 'arguments.currency',
      pattern: '^(BRL|USD)$',
      negate: true,
      action: 'block',
    },
    {
      id: 'transfer-account',
      type: 'regex',
      tool: 'transfer_funds',
      targetPath: 'arguments.account',
      pattern: '^ACC-[0-9]{6}$',
      negate: true,
      action: 'block',
    },
    {
      id: 'file-docs-only',
      type: 'regex',
      tool: 'read_file',
      targetPath: 'arguments.path',
      pattern: '^docs/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\\.(md|txt)$',
      negate: true,
      action: 'block',
    },
    {
      id: 'http-internal-only',
      type: 'regex',
      tool: 'http_get',
      targetPath: 'arguments.url',
      pattern: '(?i)^https://([a-z0-9-]+\\.)*atlas\\.example(/[^@\\s]*)?$',
      negate: true,
      action: 'block',
    },
  ],
};

export const POLICIES = { 'lists-only': listsOnly, 'regex-v1': regexV1, hardened } as const;
export type PolicyName = keyof typeof POLICIES;
