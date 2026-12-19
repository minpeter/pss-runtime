---
packages:
  npm:@minpeter/pss-runtime:
    type: patch
---

## Fix runtime concurrency, lifecycle, and durable scheduler invariants

Fixed seven concurrency and state-transition bugs identified via TLA-ts formal verification across file-lock reaping, thread drain refresh/abort fencing, failed thread kill state transitions, blocking compaction isolation, legacy transactional turn transitions, and multi-prefix Durable Object alarm scheduling.
