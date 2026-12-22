import type { SqlStorage } from "../../sql/ports/storage-port";
import type {
  DurableObjectStorage,
  DurableObjectTransactionStorage,
} from "../durable-object/durable-object-storage";
import {
  requiredSqlStorage,
  withTransaction,
} from "../durable-object/sql-access";
import type {
  ScheduledWorkKind,
  ScheduledWorkRow,
} from "./scheduled-work-table";
import { ensureScheduledWorkSchema } from "./scheduled-work-table-schema";

export const SCHEDULED_WORK_LEASE_MS = 120_000;

export async function claimScheduledWorkLease(
  storage: DurableObjectStorage,
  prefix: string,
  kind: ScheduledWorkKind,
  workId: string,
  nowMs = Date.now(),
  leaseMs = SCHEDULED_WORK_LEASE_MS
): Promise<string | undefined> {
  const token = crypto.randomUUID();
  return await withTransaction(storage, async (tx) => {
    const sql = requiredClaimSql(tx);
    ensureScheduledWorkSchema(sql);
    const previousDueAt = sql
      .exec<ScheduledWorkRow>(
        "SELECT due_at FROM pss_scheduled_work WHERE prefix = ? AND kind = ? AND work_id = ?",
        prefix,
        kind,
        workId
      )
      .toArray()[0]?.due_at;
    const leaseUntil = nowMs + Math.max(1, Math.floor(leaseMs));
    sql.exec(
      "UPDATE pss_scheduled_work SET claim_token = ?, claimed_until = ?, due_at = ? WHERE prefix = ? AND kind = ? AND work_id = ? AND (claimed_until IS NULL OR claimed_until <= ?)",
      token,
      leaseUntil,
      leaseUntil,
      prefix,
      kind,
      workId,
      nowMs
    );
    const claimed = sql
      .exec<ScheduledWorkRow>(
        "SELECT claim_token FROM pss_scheduled_work WHERE prefix = ? AND kind = ? AND work_id = ?",
        prefix,
        kind,
        workId
      )
      .toArray()[0]?.claim_token;
    if (claimed !== token) {
      return;
    }
    await armScheduledWorkTransaction(tx, storage, sql, previousDueAt);
    return token;
  });
}

export async function releaseScheduledWorkLease(
  storage: DurableObjectStorage,
  prefix: string,
  kind: ScheduledWorkKind,
  workId: string,
  claimToken: string,
  dueAtMs: number
): Promise<boolean> {
  return await withTransaction(storage, async (tx) => {
    const sql = requiredClaimSql(tx);
    ensureScheduledWorkSchema(sql);
    const existing = sql
      .exec<ScheduledWorkRow>(
        "SELECT payload, due_at FROM pss_scheduled_work WHERE prefix = ? AND kind = ? AND work_id = ? AND claim_token = ?",
        prefix,
        kind,
        workId,
        claimToken
      )
      .toArray()[0];
    if (existing?.payload === undefined) {
      return false;
    }
    sql.exec(
      "UPDATE pss_scheduled_work SET claim_token = NULL, claimed_until = NULL, payload = ?, due_at = ?, created_at = ? WHERE prefix = ? AND kind = ? AND work_id = ? AND claim_token = ?",
      withDueAt(existing.payload, dueAtMs),
      dueAtMs,
      dueAtMs,
      prefix,
      kind,
      workId,
      claimToken
    );
    await armScheduledWorkTransaction(tx, storage, sql, existing.due_at);
    return true;
  });
}

function withDueAt(payload: string, dueAtMs: number): string {
  const value: unknown = JSON.parse(payload);
  if (typeof value !== "object" || value === null || !("value" in value)) {
    throw new Error("Invalid scheduled work payload.");
  }
  return JSON.stringify({
    dueAtMs: Math.max(0, Math.floor(dueAtMs)),
    value: value.value,
  });
}

export async function ackScheduledWorkLease(
  storage: DurableObjectStorage,
  prefix: string,
  kind: ScheduledWorkKind,
  workId: string,
  claimToken: string
): Promise<boolean> {
  return await withTransaction(storage, async (tx) => {
    const sql = requiredClaimSql(tx);
    ensureScheduledWorkSchema(sql);
    const existing = readClaimRow(sql, prefix, kind, workId, claimToken);
    if (!existing) {
      return false;
    }
    sql.exec(
      "DELETE FROM pss_scheduled_work WHERE prefix = ? AND kind = ? AND work_id = ? AND claim_token = ?",
      prefix,
      kind,
      workId,
      claimToken
    );
    await armScheduledWorkTransaction(tx, storage, sql, existing.due_at);
    return true;
  });
}

async function armScheduledWorkTransaction(
  tx: DurableObjectTransactionStorage,
  storage: DurableObjectStorage,
  sql: SqlStorage,
  previousDueAt: number | null | undefined
): Promise<void> {
  const next = earliestScheduledAtAllPrefixes(sql);
  if (next === undefined) {
    return;
  }
  if (tx.setAlarm === undefined) {
    throw new Error("Celld storage transaction setAlarm() is required.");
  }
  // Preserve any earlier alarm that belongs to another prefix or an external
  // consumer on the shared Durable Object (i.e., not the row we just updated).
  const currentAlarm = await (tx.getAlarm?.() ?? storage.getAlarm?.());
  if (
    currentAlarm !== null &&
    currentAlarm !== undefined &&
    currentAlarm < next &&
    currentAlarm !== previousDueAt
  ) {
    return;
  }
  if (currentAlarm !== next) {
    await tx.setAlarm(next);
  }
}

function earliestScheduledAtAllPrefixes(sql: SqlStorage): number | undefined {
  const kinds = ["celld-backstop", "celld-run", "celld-thread-prompt"] as const;
  const times = kinds.flatMap((kind) => {
    const row = sql
      .exec<ScheduledWorkRow>(
        "SELECT due_at FROM pss_scheduled_work WHERE kind = ? AND due_at IS NOT NULL ORDER BY due_at, rowid LIMIT 1",
        kind
      )
      .toArray()[0];
    return typeof row?.due_at === "number" ? [row.due_at] : [];
  });
  return times.length === 0 ? undefined : Math.min(...times);
}

function readClaimRow(
  sql: SqlStorage,
  prefix: string,
  kind: ScheduledWorkKind,
  workId: string,
  claimToken: string
): ScheduledWorkRow | undefined {
  return sql
    .exec<ScheduledWorkRow>(
      "SELECT claim_token, due_at FROM pss_scheduled_work WHERE prefix = ? AND kind = ? AND work_id = ? AND claim_token = ?",
      prefix,
      kind,
      workId,
      claimToken
    )
    .toArray()[0];
}

function requiredClaimSql(
  storage: DurableObjectTransactionStorage
): SqlStorage {
  return requiredSqlStorage(storage, "Durable Object scheduled work claims");
}
