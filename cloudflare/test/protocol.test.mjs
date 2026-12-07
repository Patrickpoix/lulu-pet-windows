import test from "node:test";
import assert from "node:assert/strict";
import { PairRoom, splitPath, getNode, setNode, parseQuery, filterNode } from "../src/index.js";

function createMemoryRoom() {
  const kv = new Map();
  const ctx = {
    storage: {
      async get(key) { return kv.has(key) ? structuredClone(kv.get(key)) : undefined; },
      async put(key, val) { kv.set(key, structuredClone(val)); },
    },
  };
  return new PairRoom(ctx, {});
}

test("splitPath strips .json and decodes segments", () => {
  assert.deepEqual(splitPath("/pairs/ABCD1234/messages.json"), ["pairs", "ABCD1234", "messages"]);
  assert.deepEqual(splitPath("/pairs/ABCD1234/presence/lulu.json"), ["pairs", "ABCD1234", "presence", "lulu"]);
});

test("PUT / GET / PATCH / POST / DELETE match Firebase RTDB subset", async () => {
  const room = createMemoryRoom();
  const base = "https://lulu.27181018.xyz/pairs/TESTPAIR1234567890123456";

  // Initial GET returns null
  let res = await room.fetch(new Request(`${base}/presence.json`));
  assert.equal(res.status, 200);
  assert.equal(await res.json(), null);

  // PUT presence
  res = await room.fetch(new Request(`${base}/presence/lulu.json`, {
    method: "PUT",
    body: JSON.stringify({ lastSeen: 1000, character: "lulu" }),
  }));
  assert.deepEqual(await res.json(), { lastSeen: 1000, character: "lulu" });

  // PATCH presence
  res = await room.fetch(new Request(`${base}/presence.json`, {
    method: "PATCH",
    body: JSON.stringify({ lumei: { lastSeen: 2000, character: "lumei" } }),
  }));
  assert.equal(res.status, 200);

  res = await room.fetch(new Request(`${base}/presence.json`));
  assert.deepEqual(await res.json(), {
    lulu: { lastSeen: 1000, character: "lulu" },
    lumei: { lastSeen: 2000, character: "lumei" },
  });

  // POST messages and query with orderBy="ts"&startAt=150
  await room.fetch(new Request(`${base}/messages.json`, {
    method: "POST",
    body: JSON.stringify({ ts: 100, text: "old" }),
  }));
  const post2 = await (await room.fetch(new Request(`${base}/messages.json`, {
    method: "POST",
    body: JSON.stringify({ ts: 200, text: "new" }),
  }))).json();
  assert.ok(post2.name.startsWith("-"));

  res = await room.fetch(new Request(`${base}/messages.json?orderBy=%22ts%22&startAt=150`));
  const filtered = await res.json();
  assert.deepEqual(Object.values(filtered), [{ ts: 200, text: "new" }]);

  // DELETE
  res = await room.fetch(new Request(`${base}/presence/lulu.json`, { method: "DELETE" }));
  assert.equal(await res.json(), null);
  res = await room.fetch(new Request(`${base}/presence/lulu.json`));
  assert.equal(await res.json(), null);
});

test("SSE stream delivers initial put snapshot and live updates", async () => {
  const room = createMemoryRoom();
  const base = "https://lulu.27181018.xyz/pairs/TESTPAIR1234567890123456";

  const ac = new AbortController();
  const sseRes = await room.fetch(new Request(`${base}/messages.json?orderBy=%22ts%22&startAt=1`, {
    headers: { Accept: "text/event-stream" },
    signal: ac.signal,
  }));
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("Content-Type"), /text\/event-stream/);

  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();

  const first = dec.decode((await reader.read()).value);
  assert.match(first, /event: put/);
  assert.match(first, /"path":"\/","data":null/);

  // Push a live message
  await room.fetch(new Request(`${base}/messages/m1.json`, {
    method: "PUT",
    body: JSON.stringify({ ts: 500, text: "hello" }),
  }));

  const second = dec.decode((await reader.read()).value);
  assert.match(second, /event: put/);
  assert.match(second, /"path":"\/m1"/);
  assert.match(second, /"hello"/);

  ac.abort();
  await reader.cancel();
});
