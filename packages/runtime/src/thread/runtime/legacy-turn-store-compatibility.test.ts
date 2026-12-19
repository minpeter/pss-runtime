import { describe, expect, it } from "vitest";
import { transitionTurnInStore } from "../../execution/host/turn-status";
import type {
  AgentHost,
  HostStoreTransaction,
  TurnStore,
} from "../../execution/host/types";
import { createInMemoryHost } from "../../platform/memory";
import { ThreadState } from "../state/thread-state";
import { startThreadExecutionRun } from "./execution";

describe("legacy TurnStore compatibility", () => {
  it("completes an ordinary run with an external store that has no transition method", async () => {
    // Given: a host backed by the pre-transition TurnStore surface.
    const host = legacyTurnStoreHost(createInMemoryHost());
    const state = new ThreadState({
      key: "legacy-store-thread",
      store: host.store.threads,
    });
    const execution = await startThreadExecutionRun({
      executionHost: host,
      state,
      threadKey: "legacy-store-thread",
      turnId: "legacy-store-turn",
    });
    if (execution === undefined) {
      throw new Error("Expected a durable execution run.");
    }

    // When: an ordinary user turn runs to completion.
    const completion = execution.complete("completed");

    // Then: compatibility preserves successful terminal completion.
    await expect(completion).resolves.toBeUndefined();
    await expect(host.store.turns.get(execution.runId)).resolves.toMatchObject({
      status: "completed",
    });
  });

  it("serializes legacy fallback transitions inside store.transaction to prevent lease clobbering and checkpoint regression", async () => {
    // Given: a legacy TurnStore without `transition` and an active run owned by w1.
    const host = legacyTurnStoreHost(createInMemoryHost());
    let transactionCount = 0;
    const countedStore = new Proxy(host.store, {
      get(target, property) {
        if (property === "transaction") {
          return async <T>(
            operation: (transaction: HostStoreTransaction) => Promise<T>
          ): Promise<T> => {
            transactionCount += 1;
            return await target.transaction(operation);
          };
        }
        return Reflect.get(target, property);
      },
    });
    const runId = "legacy-fenced-run";
    await countedStore.turns.create({
      checkpointVersion: 0,
      kind: "user-turn",
      rootRunId: runId,
      runId,
      status: "queued",
      threadKey: "legacy-fenced-thread",
    });
    const w1 = await countedStore.turns.claim(runId, {
      attempt: 1,
      leaseId: "lease-1",
      leaseMs: 10,
      nowMs: 0,
    });
    expect(w1.ok).toBe(true);

    // When: w2 reclaims after lease expiry and appends checkpoint v1 before w1 transitions.
    const w2 = await countedStore.turns.claim(runId, {
      attempt: 2,
      leaseId: "lease-2",
      leaseMs: 20,
      nowMs: 10,
    });
    expect(w2.ok).toBe(true);
    const checkpoint = await countedStore.leaseFencedCheckpoints?.appendFenced(
      {
        checkpointId: "cp-1",
        phase: "before-tool",
        runId,
        runtimeState: {},
        threadSnapshot: {},
        version: 1,
      },
      {
        expectedLeaseId: "lease-2",
        expectedVersion: 0,
      }
    );
    expect(checkpoint).toEqual({ ok: true, version: 1 });

    const staleW1 = await transitionTurnInStore(countedStore, {
      expected: { leaseId: "lease-1", status: "leased" },
      runId,
      update: { status: "running" },
    });

    // Then: the legacy transition ran inside a transaction, rejected stale w1,
    // and preserved w2's lease and checkpointVersion = 1.
    expect(transactionCount).toBe(1);
    expect(staleW1).toEqual({ ok: false, reason: "lease-conflict" });
    await expect(countedStore.turns.get(runId)).resolves.toMatchObject({
      checkpointVersion: 1,
      lease: expect.objectContaining({ attempt: 2, leaseId: "lease-2" }),
      status: "leased",
    });
  });
});

function legacyTurnStoreHost(base: AgentHost): AgentHost {
  const store = new Proxy(base.store, {
    get(target, property) {
      if (property === "turns") {
        return legacyTurnStore(target.turns);
      }
      if (property === "transaction") {
        return async <T>(
          operation: (transaction: HostStoreTransaction) => Promise<T>
        ): Promise<T> =>
          await target.transaction(
            async (transaction) =>
              await operation(transactionWithoutTransition(transaction))
          );
      }
      return Reflect.get(target, property);
    },
  });
  return new Proxy(base, {
    get(target, property) {
      return property === "store" ? store : Reflect.get(target, property);
    },
  });
}

function transactionWithoutTransition(
  transaction: HostStoreTransaction
): HostStoreTransaction {
  return new Proxy(transaction, {
    get(target, property) {
      return property === "turns"
        ? legacyTurnStore(target.turns)
        : Reflect.get(target, property);
    },
  });
}

function legacyTurnStore(turns: TurnStore) {
  return {
    claim: turns.claim.bind(turns),
    create: turns.create.bind(turns),
    get: turns.get.bind(turns),
    getByDedupeKey: turns.getByDedupeKey.bind(turns),
    listByParentRunId: turns.listByParentRunId.bind(turns),
    update: turns.update.bind(turns),
  };
}
