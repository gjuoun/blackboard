import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Safe } from "@gjuoun/safe-ts";
import { run, services } from "../test/app";
import { markRead, markUnread, type ReadingEntry } from "./reading-model";
import { type ReadingFile, ReadingStateStore } from "./reading-state";

const at = "2026-11-08T10:00:00.000Z";
const entry = (status: ReadingEntry["status"], progress: number): ReadingEntry => ({
  status,
  progress,
  readAt: at,
  sourceMtime: 100,
});

/** A temp home; the state file is created on first write. */
const fresh = (..._ids: string[]) => realpathSync(mkdtempSync(join(tmpdir(), "bb-reading-")));

const read = (home: string): Promise<ReadingFile> =>
  run(
    Safe.try(function* () {
      const s = services.reading;
      return yield s.read(home);
    }),
  );
const set = (home: string, id: string, e: ReadingEntry): Promise<void> =>
  run(
    Safe.try(function* () {
      const s = services.reading;
      return yield s.set(home, id, e);
    }),
  );

describe("reading state", () => {
  test("a home without rows reads as empty", async () => {
    expect(await read(fresh())).toEqual({ version: 1, docs: {} });
  });

  test("round-trips entries through the store", async () => {
    const home = fresh("a", "b", "c");
    await set(home, "a", entry("unread", 0));
    await set(home, "b", { status: "read", progress: 0.42, readAt: at, sourceMtime: 200 });
    await set(home, "c", markRead(at, 300, 0.87));
    const back = await read(home);
    expect(back.docs.a.status).toBe("unread");
    expect(back.docs.b).toEqual({ status: "read", progress: 0.42, readAt: at, sourceMtime: 200 });
    expect(back.docs.c).toMatchObject({ status: "read", progress: 0.87 });
  });

  test("one write leaves the other documents alone", async () => {
    const home = fresh("a", "b");
    await set(home, "a", markRead(at, 1));
    await set(home, "b", markRead(at, 1));
    await set(home, "b", markUnread(at, 1));
    const back = await read(home);
    expect(back.docs.a.status).toBe("read");
    expect(back.docs.b).toEqual({ status: "unread", progress: 0, readAt: at, sourceMtime: 1 });
  });

  test("an entry for an unregistered document is kept — close keeps a doc's records", async () => {
    const home = fresh();
    await set(home, "ghost", entry("read", 1));
    expect((await read(home)).docs.ghost).toEqual(entry("read", 1));
  });
});
