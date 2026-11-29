import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isEpornerRemovalSyncFresh,
  readEpornerRemovalSyncState,
  syncEpornerRemovalFeed,
} from "../src/eporner-removals.ts";

const KEY = "eporner:removal-sync:v1";
const now = Date.parse("2026-11-26T03:00:00.000Z");

function memoryEnv(initial?: string) {
  const values = new Map<string, string>();
  if (initial) values.set(KEY, initial);
  const writes: Array<{ key: string; value: string }> = [];
  return {
    env: {
      SOURCES_KV: {
        get: async (key: string) => values.get(key) ?? null,
        put: async (key: string, value: string) => {
          values.set(key, value);
          writes.push({ key, value });
        },
      },
    } as never,
    values,
    writes,
  };
}

test("reads and validates persisted sync state and freshness", async () => {
  const state = {
    version: 1,
    since: "2026-11-25T03:00:00.000Z",
    lastCompleteAt: "2026-11-26T02:00:00.000Z",
    lastAttemptAt: "2026-11-26T02:00:00.000Z",
    lastPageCount: 4,
  };
  const memory = memoryEnv(JSON.stringify(state));
  const loaded = await readEpornerRemovalSyncState(memory.env);
  assert.deepEqual(loaded, state);
  assert.equal(isEpornerRemovalSyncFresh(loaded, now), true);
  assert.equal(isEpornerRemovalSyncFresh(null, now), false);
  assert.equal(isEpornerRemovalSyncFresh({ ...state, after: "pending-cursor" }, now), false);
  assert.equal(isEpornerRemovalSyncFresh({ ...state, lastCompleteAt: "2026-11-24T00:00:00Z" }, now), false);
});

test("does not initialize or fetch when the scheduled sync is already cancelled", async () => {
  const memory = memoryEnv();
  const controller = new AbortController();
  controller.abort(new DOMException("Scheduled task timed out.", "TimeoutError"));
  let fetchCalls = 0;

  await assert.rejects(
    syncEpornerRemovalFeed(
      memory.env,
      async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ has_more: false, removed: [] }), {
          headers: { "Content-Type": "application/json" },
        });
      },
      now,
      controller.signal,
    ),
    /timed out/i,
  );

  assert.equal(fetchCalls, 0);
  assert.deepEqual(memory.writes, []);
});

test("does not commit a removal-feed cursor after cancellation during the upstream request", async () => {
  const memory = memoryEnv();
  const controller = new AbortController();

  await assert.rejects(
    syncEpornerRemovalFeed(
      memory.env,
      async (_input, init) => {
        assert.equal(init?.signal, controller.signal);
        controller.abort(new DOMException("Scheduled task timed out.", "TimeoutError"));
        return new Response(JSON.stringify({
          has_more: true,
          next: "next-page-cursor",
          removed: [],
        }), { headers: { "Content-Type": "application/json" } });
      },
      now,
      controller.signal,
    ),
    /timed out/i,
  );

  assert.equal(memory.writes.length, 1, "only the stable bootstrap watermark may be written");
  const state = JSON.parse(memory.values.get(KEY)!);
  assert.equal(state.after, undefined);
  assert.equal(state.lastCompleteAt, null);
  assert.equal(state.since, new Date(now - 24 * 60 * 60 * 1000).toISOString());
});

test("keeps the initial since watermark stable when the first upstream attempt fails", async () => {
  const memory = memoryEnv();
  await assert.rejects(
    syncEpornerRemovalFeed(memory.env, async () => {
      throw new Error("temporary upstream failure");
    }, now),
    /temporary upstream failure/i,
  );

  const initial = JSON.parse(memory.values.get(KEY)!);
  const expectedSince = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  assert.equal(initial.since, expectedSince);
  assert.equal(initial.lastCompleteAt, null);
  assert.equal(initial.lastPageCount, 0);

  let requested = "";
  const retry = await syncEpornerRemovalFeed(memory.env, async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({
      has_more: false,
      removed: [],
    }), { headers: { "Content-Type": "application/json" } });
  }, now + 15 * 60 * 1000);

  assert.equal(new URL(requested).searchParams.get("since"), expectedSince);
  assert.equal(retry.complete, true);
});

test("persists the continuation cursor after one page and completes on the next scheduled run", async () => {
  const memory = memoryEnv();
  let requested = "";
  const first = await syncEpornerRemovalFeed(memory.env, async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({
      since: "2026-11-25T03:00:00.000Z",
      count: 1,
      has_more: true,
      next: "1794873600.18200456",
      removed: [{ id: "AbCdEfGhIjK", removed_at: "2026-11-26T02:00:00Z" }],
    }), { headers: { "Content-Type": "application/json" } });
  }, now);
  assert.equal(new URL(requested).searchParams.get("since"), "2026-11-25T03:00:00.000Z");
  assert.equal(new URL(requested).searchParams.get("per_page"), "250");
  assert.equal(first.complete, false);
  assert.equal(first.removedCount, 1);
  const pending = JSON.parse(memory.values.get(KEY)!);
  assert.equal(pending.after, "1794873600.18200456");
  assert.equal(pending.lastCompleteAt, null);

  const second = await syncEpornerRemovalFeed(memory.env, async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ since: "2026-11-25T03:00:00.000Z", count: 0, has_more: false, removed: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }, now + 60 * 60 * 1000);
  assert.equal(new URL(requested).searchParams.get("after"), "1794873600.18200456");
  assert.equal(new URL(requested).searchParams.has("since"), false);
  assert.equal(second.complete, true);
  const completed = JSON.parse(memory.values.get(KEY)!);
  assert.equal(completed.after, undefined);
  assert.equal(completed.lastCompleteAt, new Date(now + 60 * 60 * 1000).toISOString());
});

test("does not advance the cursor when the upstream feed fails", async () => {
  const existing = {
    version: 1,
    since: "2026-11-25T03:00:00.000Z",
    after: "cursor-1",
    lastCompleteAt: "2026-11-25T04:00:00.000Z",
    lastAttemptAt: "2026-11-25T04:00:00.000Z",
    lastPageCount: 250,
  };
  const memory = memoryEnv(JSON.stringify(existing));
  await assert.rejects(
    syncEpornerRemovalFeed(memory.env, async () => new Response("unavailable", { status: 503 }), now),
    /HTTP 503/i,
  );
  assert.deepEqual(memory.writes, []);
  assert.deepEqual(JSON.parse(memory.values.get(KEY)!), existing);
});

test("rejects malformed removal records and unexpected content types", async () => {
  const memory = memoryEnv();
  await assert.rejects(
    syncEpornerRemovalFeed(memory.env, async () => new Response(JSON.stringify({
      has_more: false,
      removed: [{ id: "invalid", removed_at: "2026-11-26T00:00:00Z" }],
    }), { headers: { "Content-Type": "application/json" } }), now),
    /invalid removal record/i,
  );
  await assert.rejects(
    syncEpornerRemovalFeed(memory.env, async () => new Response("<html>challenge</html>", {
      headers: { "Content-Type": "text/html" },
    }), now),
    /unexpected content type/i,
  );
  // Bootstrap state is intentionally persisted before the first upstream
  // request so a failed first attempt cannot move the 24-hour since window.
  assert.equal(memory.writes.length, 1);
  const bootstrap = JSON.parse(memory.values.get(KEY)!);
  assert.equal(bootstrap.since, new Date(now - 24 * 60 * 60 * 1000).toISOString());
  assert.equal(bootstrap.after, undefined);
  assert.equal(bootstrap.lastCompleteAt, null);
  assert.equal(bootstrap.lastPageCount, 0);
});
