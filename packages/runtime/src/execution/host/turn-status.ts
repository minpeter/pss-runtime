import type {
  ClaimTurnOptions,
  ClaimTurnResult,
  HostStore,
  TurnLease,
  TurnRecord,
  TurnStatus,
  TurnStore,
  TurnTransitionExpected,
  TurnTransitionResult,
  TurnTransitionUpdate,
} from "./types";

const CLAIMABLE_TURN_STATUSES = new Set<TurnStatus>([
  "leased",
  "queued",
  "running",
  "suspended",
]);

/** Statuses of a run that has not settled and can still be claimed. */
export function isClaimableTurnStatus(status: TurnStatus): boolean {
  return CLAIMABLE_TURN_STATUSES.has(status);
}

export function decideTurnClaim(
  runId: string,
  record: TurnRecord,
  nowMs: number,
  abandonedLeaseId?: string
):
  | { ok: true }
  | { ok: false; reason: "leased" | "not-claimable" | "not-found" } {
  if (record.runId !== runId) {
    return { ok: false, reason: "not-found" };
  }
  if (!isClaimableTurnStatus(record.status)) {
    return { ok: false, reason: "not-claimable" };
  }
  if (
    record.lease &&
    record.lease.leaseUntilMs > nowMs &&
    record.lease.leaseId !== abandonedLeaseId
  ) {
    return { ok: false, reason: "leased" };
  }
  return { ok: true };
}

export function resolveTurnClaim(
  runId: string,
  record: TurnRecord,
  options: ClaimTurnOptions
): {
  readonly decision: ClaimTurnResult;
  readonly nextRecord?: TurnRecord;
} {
  const decision = decideTurnClaim(
    runId,
    record,
    options.nowMs,
    options.abandonedLeaseId
  );
  if (!decision.ok) {
    return { decision };
  }
  const effectiveAttempt = Math.max(
    options.attempt,
    (record.lease?.attempt ?? 0) + 1
  );
  if (
    options.maxAttempts !== undefined &&
    options.maxAttempts >= 1 &&
    effectiveAttempt > options.maxAttempts
  ) {
    return {
      decision: { ok: false, reason: "not-claimable" },
      nextRecord: applyTurnTransitionUpdate(record, {
        lease: null,
        status: "needs-recovery",
      }),
    };
  }
  const lease: TurnLease = {
    attempt: effectiveAttempt,
    leaseId: options.leaseId,
    leaseUntilMs: options.nowMs + options.leaseMs,
    ...(options.owner ? { owner: { ...options.owner } } : {}),
  };
  const claimed: TurnRecord = {
    ...record,
    lease,
    status: "leased",
  };
  return {
    decision: {
      lease,
      ok: true,
      record: claimed,
    },
    nextRecord: claimed,
  };
}

export function applyTurnTransitionUpdate(
  current: TurnRecord,
  update: TurnTransitionUpdate
): TurnRecord {
  if (update.lease === undefined) {
    return { ...current, status: update.status };
  }
  if (update.lease !== null) {
    return { ...current, lease: update.lease, status: update.status };
  }
  const { lease: _lease, ...withoutLease } = current;
  return { ...withoutLease, status: update.status };
}

export function decideTurnTransition(
  runId: string,
  current: TurnRecord,
  expected: TurnTransitionExpected
): Exclude<TurnTransitionResult, { ok: true }> | null {
  if (current.runId !== runId) {
    return { ok: false, reason: "not-found" };
  }
  if (expected.status !== undefined && current.status !== expected.status) {
    return { ok: false, reason: "status-conflict" };
  }
  if (
    expected.leaseId !== undefined &&
    (current.lease?.leaseId ?? null) !== expected.leaseId
  ) {
    return { ok: false, reason: "lease-conflict" };
  }
  if (
    expected.checkpointVersion !== undefined &&
    current.checkpointVersion !== expected.checkpointVersion
  ) {
    return { ok: false, reason: "checkpoint-conflict" };
  }
  return null;
}

/**
 * Executes a conditional turn transition. When `turns.transition` is absent,
 * callers must invoke this inside `store.transaction(...)` (or call
 * `transitionTurnInStore`) so another worker cannot interleave a claim or
 * checkpoint write between `get` and `update`.
 */
export async function transitionTurn(
  turns: TurnStore,
  transition: {
    readonly expected: TurnTransitionExpected;
    readonly runId: string;
    readonly update: TurnTransitionUpdate;
  }
): Promise<TurnTransitionResult> {
  if (turns.transition) {
    return await turns.transition(
      transition.runId,
      transition.expected,
      transition.update
    );
  }
  const current = await turns.get(transition.runId);
  if (!current) {
    return { ok: false, reason: "not-found" };
  }
  const conflict = decideTurnTransition(
    transition.runId,
    current,
    transition.expected
  );
  if (conflict) {
    return conflict;
  }
  const record = await turns.update(
    applyTurnTransitionUpdate(current, transition.update)
  );
  return { ok: true, record };
}

/**
 * Executes `transitionTurn` atomically against a `HostStore`: uses
 * `store.turns.transition` directly when implemented, and otherwise wraps the
 * read-decide-update fallback inside `store.transaction(...)` to prevent
 * cross-worker lease clobbering or `checkpointVersion` regression.
 */
export async function transitionTurnInStore(
  store: Pick<HostStore, "transaction" | "turns">,
  transition: {
    readonly expected: TurnTransitionExpected;
    readonly runId: string;
    readonly update: TurnTransitionUpdate;
  }
): Promise<TurnTransitionResult> {
  if (store.turns.transition) {
    return await store.turns.transition(
      transition.runId,
      transition.expected,
      transition.update
    );
  }
  return await store.transaction((tx) => transitionTurn(tx.turns, transition));
}
