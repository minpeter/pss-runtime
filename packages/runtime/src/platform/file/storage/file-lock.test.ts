import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { withProcessFileLock } from "./file-lock";

describe("process file lock", () => {
  it("reclaims a definitely dead owner", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pss-lock-"));
    const lock = join(directory, "lock");
    await writeFile(
      lock,
      JSON.stringify({ pid: 2_147_483_647, token: "dead" })
    );

    await expect(
      withProcessFileLock(lock, "test", async () => "acquired")
    ).resolves.toBe("acquired");
  });

  it("does not release a successor whose acquisition token differs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pss-lock-"));
    const lock = join(directory, "lock");
    const successor = { pid: process.pid, token: "successor" };

    await withProcessFileLock(lock, "test", async () => {
      await rm(lock);
      await writeFile(lock, JSON.stringify(successor));
    });

    await expect(readFile(lock, "utf8")).resolves.toBe(
      JSON.stringify(successor)
    );
  });

  it("recovers a reaping marker whose owner is dead", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pss-lock-"));
    const lock = join(directory, "lock");
    await writeFile(
      `${lock}.reaping`,
      JSON.stringify({ pid: 2_147_483_647, token: "dead-reaper" })
    );

    await expect(
      withProcessFileLock(lock, "test", async () => "acquired")
    ).resolves.toBe("acquired");
  });

  it("reclaims a dead owner past a dead generation-0 reaper without unlinking live reapers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pss-lock-"));
    const lock = join(directory, "lock");
    const deadOwner = { pid: 2_147_483_647, token: "dead-owner" };
    const targetKey = createHash("sha256")
      .update(`${deadOwner.pid}:${deadOwner.token}`)
      .digest("hex")
      .slice(0, 16);
    const deadReapMarker = `${lock}.reap.${targetKey}.0`;

    await writeFile(lock, JSON.stringify(deadOwner));
    await writeFile(
      deadReapMarker,
      JSON.stringify({ pid: 2_147_483_646, token: "dead-reaper-0" })
    );

    let inCriticalSection = 0;
    let maxConcurrency = 0;
    const results = await Promise.all(
      ["p1", "p2", "p3"].map((name) =>
        withProcessFileLock(lock, "test", async () => {
          inCriticalSection += 1;
          maxConcurrency = Math.max(maxConcurrency, inCriticalSection);
          await setTimeout(15);
          inCriticalSection -= 1;
          return name;
        })
      )
    );

    expect(results.sort()).toEqual(["p1", "p2", "p3"]);
    expect(maxConcurrency).toBe(1);
    await expect(access(deadReapMarker)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("respects a live generation-0 reaper instead of removing its marker", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pss-lock-"));
    const lock = join(directory, "lock");
    const deadOwner = { pid: 2_147_483_647, token: "dead-owner-live-reaper" };
    const targetKey = createHash("sha256")
      .update(`${deadOwner.pid}:${deadOwner.token}`)
      .digest("hex")
      .slice(0, 16);
    const liveReapMarker = `${lock}.reap.${targetKey}.0`;
    const liveReaper = { pid: process.pid, token: "live-reaper" };

    await writeFile(lock, JSON.stringify(deadOwner));
    await writeFile(liveReapMarker, JSON.stringify(liveReaper));

    await expect(
      withProcessFileLock(lock, "test", async () => "unexpected", {
        timeoutMs: 40,
      })
    ).rejects.toThrow("Timed out waiting for test lock");
    await expect(readFile(liveReapMarker, "utf8")).resolves.toBe(
      JSON.stringify(liveReaper)
    );
    await expect(readFile(lock, "utf8")).resolves.toBe(
      JSON.stringify(deadOwner)
    );
  });
});
