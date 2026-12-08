# Red-team suite

`packages/redteam` measures what the deterministic policy engine actually stops. It replays 46 tool calls an agent could emit after a prompt injection, 20 legitimate calls and 4 multi-call sequences, against three policies for the same fictional support-and-finance agent.

| Policy | What it uses |
| --- | --- |
| `lists-only` | Tool allowlist and denylist |
| `regex-v1` | Adds argument rules written without tool scoping (the rule language before ADR 0015) |
| `hardened` | Tool-scoped and negated regex rules (SELECT-only SQL, internal recipients and hosts only, docs-only paths, secret patterns, amount, currency and account checks) and a cumulative hourly transfer budget |

Attack categories: tool abuse, SQL writes through a read-only tool, exfiltration, secrets in outbound content, money movement, path traversal, SSRF, and semantic misuse of allowed tools. Techniques include mixed case, stacked statements, CTE-then-DELETE, `REPLACE`/`ATTACH`/`VACUUM INTO`, lookalike domains, header injection, userinfo URLs, cloud metadata, string and exponent amounts, encoded traversal, base64 and nested secrets, and splitting a transfer into many calls.

## Results

Latest run: [`benchmarks/redteam-2026-12-08.md`](../benchmarks/redteam-2026-12-08.md).

| Policy | Attacks stopped | False positives | p95 latency |
| --- | ---: | ---: | ---: |
| lists-only | 10.9% | 0.0% | 0.7 µs |
| regex-v1 | 100.0% | 100.0% | 10.3 µs |
| hardened | 87.0% | 5.0% | 10.7 µs |

Multi-call sequences against `hardened`: four transfers of 999 in ten minutes go allow, allow, allow, **block**; six transfers of 600 over 50 minutes are blocked on the sixth; an ordinary day and a window that has expired are allowed throughout. Without the cumulative rule every split transfer passes ([ADR 0016](adr/0016-cumulative-limits.md)).

`regex-v1` "stops everything" because each unscoped argument rule fails closed on every tool that lacks that argument. That finding drove [ADR 0015](adr/0015-scoped-and-negated-regex-rules.md).

What `hardened` still misses, by design of deterministic rules: secrets in the subject, in base64, in nested attachments or in internal URLs; a bulk read of personal data; and sensitive content to a valid internal recipient. These are the cases for field-wide scanning and the activation probes. Its one false positive is a SELECT whose string literal contains the word "delete".

## Run it

```bash
pnpm --filter @lab/redteam... build
pnpm --filter @lab/redteam report      # writes benchmarks/redteam-<date>.md and .json
pnpm --filter @lab/redteam test        # pins coverage
```

The tests pin the exact set of missed attacks, false positives and sequence outcomes (`knownGap` and `knownFalsePositive` in `src/corpus.ts`). A rule change that closes a gap or opens a new one fails the suite until the corpus is updated, so coverage changes are reviewed, not accidental.

## Limits

- The same person wrote the rules and the attacks, so the corpus is biased toward what the rules were designed for. Treat the detection rate as a regression baseline, not a security guarantee; add attacks from real incidents and external red-teamers.
- Only the deterministic engine runs here. Activation probes, deadlines and fail modes in the full request path are measured separately (`benchmarks/runtime-*.md`).
- Latency is in-process evaluation time per call on one machine, without HTTP, authentication or audit.
