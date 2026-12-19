import type { ModelMessage } from "ai";
import { deferred } from "../../internal/deferred";
import { createCompactionThreadIdentity } from "../runtime/compaction-thread-identity";
import type { CommitResult } from "../store/types";
import type { ThreadContextMessage } from "./context";
import { ModelMessageHistory, recordCompactionForCommit } from "./history";
import type { ThreadCompactionRecord } from "./snapshot";
import {
  createThreadPersistenceMachine,
  seedAppliedMigrations as seedAppliedMigrationMarkers,
  type ThreadCommitBoundaryOptions,
  ThreadStatePersistence,
  ThreadWriteQueue,
} from "./thread-state-persistence";
import type {
  PreparedThreadCommit,
  ThreadCheckpointReference,
  ThreadCompactionInput,
  ThreadPersistenceOptions,
} from "./thread-state-types";

export type {
  PreparedThreadCommit,
  ThreadCheckpointReference,
  ThreadCompactionInput,
  ThreadPersistenceOptions,
} from "./thread-state-types";

/** @internal exported for unit tests of special-key seeding */
export const seedAppliedMigrations = seedAppliedMigrationMarkers;

export class ThreadCommitConflictError extends Error {
  constructor(key: string) {
    super(`Thread ${JSON.stringify(key)} commit conflict`);
  }
}

type HistoryUserInput = Parameters<ModelMessageHistory["appendUserInput"]>[0];

type ThreadCommit = (input: PreparedThreadCommit) => Promise<CommitResult>;

export class ThreadState {
  /** Opaque identity for runtime-owned per-thread caches. */
  readonly compactionIdentity: Readonly<object>;
  readonly #machine = createThreadPersistenceMachine();
  readonly #persistence: ThreadStatePersistence;
  #history = new ModelMessageHistory();
  readonly #writes = new ThreadWriteQueue();
  #route: ThreadCommit | undefined;
  #continuationRevoked = false;
  #continuation?: {
    readonly history: ModelMessage[];
    readonly version: string | null;
    readonly recover?: () => ModelMessage[];
  };

  constructor(persistence: ThreadPersistenceOptions) {
    this.compactionIdentity = createCompactionThreadIdentity(
      persistence.compactionOwner ?? Object.freeze({}),
      persistence.key
    );
    this.#persistence = new ThreadStatePersistence(
      persistence,
      ThreadCommitConflictError
    );
  }

  get history(): ModelMessageHistory {
    return this.#history;
  }

  async ensureLoaded(): Promise<void> {
    const current = this.#machine.state;
    if (
      current.tag === "ready" ||
      current.tag === "deleting" ||
      current.tag === "deleted"
    ) {
      return;
    }

    if (current.tag === "loading") {
      return await current.promise;
    }

    const load = deferred();
    // Transition before wiring the continuation so the machine state never
    // depends on microtask scheduling.
    this.#machine.to({ tag: "loading", promise: load.promise });
    this.#persistence.load().then(
      (applySnapshot) => {
        // A delete may have superseded the load; discard the snapshot then
        // so a slow load cannot resurrect deleted state in memory.
        if (this.#machine.toIf("loading", { tag: "ready" })) {
          this.#history = applySnapshot() ?? this.#history;
        }
        load.resolve();
      },
      (error: unknown) => {
        this.#machine.toIf("loading", { tag: "unloaded" });
        load.reject(error);
      }
    );
    return await load.promise;
  }

  async refresh(options?: { readonly signal?: AbortSignal }): Promise<void> {
    options?.signal?.throwIfAborted();
    await this.ensureLoaded();
    options?.signal?.throwIfAborted();
    if (this.#machine.in("deleting", "deleted")) {
      return;
    }
    const applySnapshot = await this.#persistence.load();
    options?.signal?.throwIfAborted();
    if (!this.#machine.in("deleting", "deleted")) {
      this.#history = applySnapshot() ?? this.#history;
    }
  }

  modelSnapshot(): ModelMessage[] {
    return this.#history.modelSnapshot();
  }

  modelContextSnapshot(): ThreadContextMessage[] {
    return this.#history.modelContextSnapshot();
  }

  compactionSnapshot(): ThreadCompactionRecord[] {
    return this.#history.compactionSnapshot();
  }

  threadCheckpointReference(): ThreadCheckpointReference {
    return {
      kind: "thread-reference",
      schemaVersion: 1,
      threadKey: this.#persistence.key,
      threadVersion: this.#persistence.checkpointVersion,
    };
  }

  appendUserInput(input: HistoryUserInput) {
    this.clearContinuationCheckpoint();
    this.#history.appendUserInput(input);
  }

  appendTransientUserInput(input: HistoryUserInput) {
    this.#history.appendTransientUserInput(input);
  }

  clearTransientInputs(): void {
    this.#history.clearTransientInputs();
  }

  rollback(snapshot: ModelMessage[]): void {
    this.#history.rollback(snapshot);
  }

  setContinuationCheckpoint(
    snapshot: ModelMessage[],
    recover?: () => ModelMessage[]
  ): void {
    if (this.#continuationRevoked) {
      return;
    }
    this.#continuation = {
      history: structuredClone(snapshot),
      version: this.#persistence.checkpointVersion,
      ...(recover ? { recover } : {}),
    };
  }

  clearContinuationCheckpoint(): void {
    this.#continuation = undefined;
  }

  revokeContinuation(): void {
    this.#continuationRevoked = true;
    this.clearContinuationCheckpoint();
  }

  continuationCheckpoint() {
    return this.#continuation;
  }

  isContinuationCurrent(
    checkpoint: NonNullable<ReturnType<ThreadState["continuationCheckpoint"]>>
  ): boolean {
    if (checkpoint !== this.#continuation) {
      return false;
    }
    if (checkpoint.version === this.#persistence.checkpointVersion) {
      return true;
    }
    if (checkpoint.recover) {
      throw new Error(
        "Task requires recovery after the stored thread changed. Reload and reconcile its history before starting new work."
      );
    }
    this.clearContinuationCheckpoint();
    return false;
  }

  applyContinuationCheckpoint(
    checkpoint: NonNullable<ReturnType<ThreadState["continuationCheckpoint"]>>
  ): boolean {
    if (!this.isContinuationCurrent(checkpoint)) {
      return false;
    }
    this.#continuation = undefined;
    this.rollback(checkpoint.history);
    return true;
  }

  async compact(
    input: ThreadCompactionInput,
    options: ThreadCommitBoundaryOptions = {}
  ): Promise<boolean> {
    if (this.#machine.in("deleting", "deleted")) {
      return false;
    }

    return await this.#writes.enqueue(async () => {
      if (this.#machine.in("deleting", "deleted")) {
        return false;
      }
      if (options.isFresh && !options.isFresh()) {
        return false;
      }

      const rollbackCompaction = recordCompactionForCommit(this.#history, {
        endSeqExclusive: input.endSeqExclusive,
        schemaVersion: 1,
        startSeq: input.startSeq,
        summary: { content: input.summary, role: "system" },
      });
      try {
        await this.#commitSnapshotWith(
          (commit) => this.#commitThroughRoute(commit),
          options
        );
      } catch (error) {
        rollbackCompaction();
        throw error;
      }
      return true;
    }, options.signal);
  }

  async commit(): Promise<void> {
    await this.commitWith((commit) => this.#commitThroughRoute(commit));
  }

  /**
   * Sends commits that name no route of their own (`commit()`, `compact()`)
   * through `route` instead of straight to the store, until the returned
   * function is called. A turn that holds a durable run routes them through
   * the run's lease check, so once another process takes the run over, a
   * compaction still running in this one cannot write the thread.
   */
  routeCommits(route: ThreadCommit): () => void {
    this.#route = route;
    return () => {
      if (this.#route === route) {
        this.#route = undefined;
      }
    };
  }

  async commitWith(
    commit: ThreadCommit,
    options: ThreadCommitBoundaryOptions = {}
  ): Promise<void> {
    if (this.#machine.in("deleting", "deleted")) {
      return;
    }

    await this.#writes.enqueue(async () => {
      if (this.#machine.in("deleting", "deleted")) {
        return;
      }

      await this.#commitSnapshotWith(commit, options);
    }, options.signal);
  }

  async delete(remove = () => this.#persistence.delete()): Promise<void> {
    const current = this.#machine.state;
    if (current.tag === "deleted") {
      return;
    }
    if (current.tag === "deleting") {
      // A delete is already in flight; share it instead of issuing another
      // store delete.
      return await current.promise;
    }

    const rollbackTag = current.tag === "ready" ? "ready" : "unloaded";
    const del = deferred();
    // Transition before wiring the continuation so the machine state never
    // depends on microtask scheduling.
    this.#machine.to({ tag: "deleting", promise: del.promise, rollbackTag });
    this.#writes
      .enqueue(async () => {
        const previous = {
          compactions: this.#history.compactionSnapshot(),
          history: this.#history.modelSnapshot(),
          persistence: this.#persistence.captureMetadata(),
        };
        try {
          await remove();
        } catch (error) {
          if (this.#machine.toIf("deleting", { tag: rollbackTag })) {
            this.#persistence.restoreMetadata(previous.persistence);
            this.#history = new ModelMessageHistory(
              previous.history,
              undefined,
              previous.compactions
            );
          }
          throw error;
        }

        this.#machine.toIf("deleting", { tag: "deleted" });
        this.#persistence.clearMetadata();
        this.#history = new ModelMessageHistory();
      })
      .then(del.resolve, del.reject);
    return await del.promise;
  }

  #commitThroughRoute(commit: PreparedThreadCommit): Promise<CommitResult> {
    return this.#route ? this.#route(commit) : this.#persistence.commit(commit);
  }

  async #commitSnapshotWith(
    commit: ThreadCommit,
    options: ThreadCommitBoundaryOptions
  ): Promise<void> {
    const snapshot = this.#history.modelSnapshot();
    const prepared = this.#persistence.prepareCommit(
      snapshot,
      this.#history.compactionSnapshot()
    );
    options.enterCommitBoundary?.();
    const result = await commit(prepared);

    if (!result.ok) {
      await this.#replaceWithStoredThread(snapshot);
      throw new ThreadCommitConflictError(this.#persistence.key);
    }

    this.#persistence.acceptCommit(result.version);
  }

  async #replaceWithStoredThread(
    attemptedHistory?: readonly ModelMessage[]
  ): Promise<void> {
    const apply = await this.#persistence.load();
    this.#history =
      apply(
        attemptedHistory === undefined
          ? undefined
          : {
              attemptedHistory,
              currentLocalHistory: this.#history.modelSnapshot(),
            }
      ) ?? this.#history;
  }
}
