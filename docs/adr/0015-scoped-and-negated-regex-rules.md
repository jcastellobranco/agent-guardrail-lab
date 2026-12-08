# ADR 0015 — Tool-scoped and negated regex rules

## Context

The red-team suite (`packages/redteam`) showed two gaps in the rule language. First, a regex rule applied to every call and failed closed when its target path was missing, so a rule on `arguments.query` blocked every tool without a `query` argument: a policy with argument rules stopped 100% of attacks and 100% of legitimate calls. Second, the engine uses RE2 for linear-time matching (no ReDoS), and RE2 has no lookaround, so allowlists such as "SELECT statements only" or "internal recipients only" could not be written. Keyword denylists were the only option, and they miss statements nobody thought to list (`REPLACE INTO`, `VACUUM INTO`, `ATTACH`).

## Decision

Regex rules accept two optional fields:

- `tool`: the rule applies only to calls of that tool. A scoped rule still fails closed when its own tool's target is missing.
- `negate`: the rule triggers when the pattern does **not** match, with reason code `REGEX_NOT_MATCHED`.

Numeric rules were already scoped by tool. Policies and signed bundles without the new fields parse and behave exactly as before.

## Consequences

- On the red-team corpus the hardened policy stops 85.1% of attack calls with 5% false positives, against 100%/100% for the same intent written without scoping.
- Allowlist rules (`negate`) close whole classes of keyword-list misses, but they are only as good as the pattern: a too-loose allowlist silently allows more.
- Rules still inspect one path each. Secrets in other fields, nested arrays or encodings, cumulative limits across calls and intent-level misuse remain outside deterministic rules; the suite pins these as known gaps.
- Rejected: enabling a backtracking regex engine for lookaround (reintroduces ReDoS on the hot path); a separate SQL parser rule type (larger surface than this lab needs today, worth revisiting if SQL tools become central).
