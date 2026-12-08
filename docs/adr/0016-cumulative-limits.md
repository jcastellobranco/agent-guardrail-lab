# ADR 0016 — Cumulative limits over a sliding window

## Context

Every rule judged one call at a time. The red-team suite showed the consequence: an agent that transfers 999 four times in ten minutes passes a 1,000-per-call limit every time. Splitting is the obvious move for a hijacked agent, and per-call rules cannot see it.

## Decision

A new rule type, `cumulative_limit`, sums a numeric argument of one tool over a sliding window (`windowSeconds`, up to 24 hours) and triggers its action when the next call would push the total above `max`.

- **Where state lives.** In the compiled policy, in process. The hot path stays database-free (ADR 0003). `MemoryPolicyStore` hands the counters to the recompiled policy on a bundle reload when the policy ID is unchanged, so a new bundle does not reset a window.
- **What counts.** Only permitted calls (allow or flag) add to the window; blocked attempts do not consume the budget. In advisory `/v1/check` mode a permitted call the caller then skips still counts, which errs toward blocking.
- **Failure mode.** Invalid or negative amounts block. If a window holds 10,000 entries, the rule blocks (`CUMULATIVE_STATE_FULL`) instead of forgetting history.
- **Determinism.** `compilePolicy` takes an injectable clock, so tests and the red team replay sequences minute by minute.

## Consequences

- The red team's split-transfer and slow-drain sequences are now stopped, while ordinary days and a window that has expired pass. Single-call coverage of the hardened policy went from 85.1% to 87.0% because the split case moved from a known gap to a sequence test.
- Counters are per guardrail process. With N replicas behind a load balancer the effective limit can approach N × max; a shared store (for example Redis with atomic increments) is needed for strict limits across replicas.
- A process restart loses the window. Combined with the replica caveat, treat cumulative limits as a strong control on a single silo deployment, not an accounting system.
- Rejected: persisting counters in PostgreSQL on every call (adds a database round trip to the hot path); fixed calendar windows (a burst across the boundary doubles the allowance).
