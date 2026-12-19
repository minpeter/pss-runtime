import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { isNodeError } from "../../../internal/guards";

const POLL_INTERVAL_MS = 10;
const LOCK_TIMEOUT_MS = 5000;

interface LockOwner {
  readonly pid: number;
  readonly token: string;
}

/**
 * A process-owned lock for one shared PID namespace and local filesystem. This
 * is not a distributed or cross-container lock: shared PID visibility and
 * local atomic link/unlink semantics are required. Locks never expire; a live
 * (including stopped) process retains ownership, and only an owner whose PID
 * is definitely absent is reclaimed.
 */
export async function withProcessFileLock<T>(
  lockFile: string,
  label: string,
  fn: () => Promise<T>,
  options: { readonly timeoutMs?: number } = {}
): Promise<T> {
  const owner = await acquireProcessFileLock(
    lockFile,
    label,
    options.timeoutMs ?? LOCK_TIMEOUT_MS
  );
  try {
    return await fn();
  } finally {
    await releaseProcessFileLock(lockFile, owner);
  }
}

async function acquireProcessFileLock(
  lockFile: string,
  label: string,
  timeoutMs: number
): Promise<LockOwner> {
  const owner = { pid: process.pid, token: randomUUID() };
  const startedAt = Date.now();
  await mkdir(dirname(lockFile), { recursive: true });
  const legacyReapingFile = `${lockFile}.reaping`;

  while (Date.now() - startedAt < timeoutMs) {
    if (await isLiveOwnerFile(legacyReapingFile)) {
      await setTimeout(POLL_INTERVAL_MS);
      continue;
    }
    try {
      await publishOwner(lockFile, owner);
      // A legacy reaper that was already in flight excludes this acquisition.
      // Checking read-only avoids any check-then-rm race on shared markers.
      if (await isLiveOwnerFile(legacyReapingFile)) {
        await releaseProcessFileLock(lockFile, owner);
      } else {
        return owner;
      }
    } catch (error) {
      if (!(isNodeError(error) && error.code === "EEXIST")) {
        throw error;
      }
      await reclaimDeadOwner(lockFile);
    }
    await setTimeout(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out waiting for ${label} lock ${JSON.stringify(lockFile)}`
  );
}

/**
 * Reclaims a dead lock owner using generation-indexed per-target reap markers.
 *
 * A non-owner never unlinks an existing reap marker while advancing past a
 * dead reaper; instead it claims the next generation (`generation + 1`) via
 * atomic `link` (`EEXIST`). Because each lock owner has a unique UUID token,
 * at most one live reaper can ever hold a generation slot and pass the
 * target-token check before unlinking `lockFile`, eliminating the check-then-rm
 * TOCTOU on shared `.reaping` paths.
 */
async function reclaimDeadOwner(lockFile: string): Promise<void> {
  const observed = await readOwner(lockFile);
  if (!observed || isProcessPossiblyAlive(observed.pid)) {
    return;
  }

  const targetKey = reapTargetKey(observed);
  const claimed = await claimReapGeneration(lockFile, targetKey);
  if (!claimed) {
    return;
  }

  try {
    const current = await readOwner(lockFile);
    if (
      current?.token === observed.token &&
      current.pid === observed.pid &&
      !isProcessPossiblyAlive(current.pid)
    ) {
      await rm(lockFile, { force: true });
    }
    // `observed` is now either unlinked by us or already replaced; clean up
    // dead lower-generation markers for this unique target token.
    await cleanDeadLowerReapGenerations(
      lockFile,
      targetKey,
      claimed.generation
    );
  } finally {
    await releaseProcessFileLock(claimed.reapingFile, claimed.reaper);
  }
}

async function claimReapGeneration(
  lockFile: string,
  targetKey: string
): Promise<
  | {
      readonly generation: number;
      readonly reaper: LockOwner;
      readonly reapingFile: string;
    }
  | undefined
> {
  for (let generation = 0; ; generation += 1) {
    const reapingFile = reapMarkerPath(lockFile, targetKey, generation);
    const reaper = { pid: process.pid, token: randomUUID() };
    try {
      await publishOwner(reapingFile, reaper);
      return { generation, reaper, reapingFile };
    } catch (error) {
      if (!(isNodeError(error) && error.code === "EEXIST")) {
        throw error;
      }
      const holder = await readOwner(reapingFile);
      if (!holder || isProcessPossiblyAlive(holder.pid)) {
        return;
      }
      // Dead reaper at this generation: advance without unlinking so no live
      // successor reusing the same slot can ever be unlinked by a stale rm.
    }
  }
}

async function cleanDeadLowerReapGenerations(
  lockFile: string,
  targetKey: string,
  generation: number
): Promise<void> {
  for (let lower = 0; lower < generation; lower += 1) {
    const lowerPath = reapMarkerPath(lockFile, targetKey, lower);
    const holder = await readOwner(lowerPath);
    if (holder && !isProcessPossiblyAlive(holder.pid)) {
      await rm(lowerPath, { force: true }).catch(() => undefined);
    }
  }
}

function reapTargetKey(owner: LockOwner): string {
  return createHash("sha256")
    .update(`${owner.pid}:${owner.token}`)
    .digest("hex")
    .slice(0, 16);
}

function reapMarkerPath(
  lockFile: string,
  targetKey: string,
  generation: number
): string {
  return `${lockFile}.reap.${targetKey}.${generation}`;
}

async function publishOwner(lockFile: string, owner: LockOwner): Promise<void> {
  const tempFile = `${lockFile}.${owner.pid}.${owner.token}.tmp`;
  try {
    await writeFile(tempFile, JSON.stringify(owner), { flag: "wx" });
    await link(tempFile, lockFile);
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined);
  }
}

async function isLiveOwnerFile(lockFile: string): Promise<boolean> {
  const owner = await readOwner(lockFile);
  return owner !== null && isProcessPossiblyAlive(owner.pid);
}

async function releaseProcessFileLock(
  lockFile: string,
  owner: LockOwner
): Promise<void> {
  const current = await readOwner(lockFile);
  if (current?.pid === owner.pid && current.token === owner.token) {
    await rm(lockFile, { force: true });
  }
}

async function readOwner(lockFile: string): Promise<LockOwner | null> {
  try {
    const value = JSON.parse(
      await readFile(lockFile, "utf8")
    ) as Partial<LockOwner>;
    return typeof value.pid === "number" && typeof value.token === "string"
      ? { pid: value.pid, token: value.token }
      : null;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return null;
    }
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}

/** `false` only when no process with `pid` exists in this PID namespace. */
export function isProcessPossiblyAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(isNodeError(error) && error.code === "ESRCH");
  }
}
