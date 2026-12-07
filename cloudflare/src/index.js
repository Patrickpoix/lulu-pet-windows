/**
 * Cloudflare Workers + Durable Objects sync backend for LuluPet.
 * Implements the exact Firebase Realtime Database REST + SSE subset used by LuluPet:
 *   GET    /pairs/<code>/<path>.json[?orderBy="ts"&startAt=N&endAt=N&limitToFirst=K&limitToLast=K]
 *          + Accept: text/event-stream -> SSE (`put`, `patch`, `keep-alive`)
 *   PUT    /pairs/<code>/<path>.json
 *   PATCH  /pairs/<code>/<path>.json
 *   POST   /pairs/<code>/<path>.json -> { "name": "<pushId>" }
 *   DELETE /pairs/<code>/<path>.json -> null
 *   OPTIONS * -> CORS preflight
 */

const KEEPALIVE_MS = 15_000;
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "600",
};

export function splitPath(pathname) {
  let decoded = decodeURIComponent(pathname);
  if (decoded.endsWith(".json")) decoded = decoded.slice(0, -5);
  return decoded.split("/").filter(Boolean);
}

export function getNode(tree, parts) {
  let node = tree;
  for (const p of parts) {
    if (!node || typeof node !== "object" || Array.isArray(node) || !(p in node)) {
      return null;
    }
    node = node[p];
  }
  return node === undefined ? null : node;
}

export function setNode(tree, parts, value) {
  if (!parts.length) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }
  let node = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!node[p] || typeof node[p] !== "object" || Array.isArray(node[p])) {
      node[p] = {};
    }
    node = node[p];
  }
  const last = parts[parts.length - 1];
  if (value === null || value === undefined) {
    delete node[last];
  } else {
    node[last] = value;
  }
  return tree;
}

export function parseQuery(searchParams) {
  const rawOrderBy = searchParams.get("orderBy");
  const rawStartAt = searchParams.get("startAt");
  const rawEndAt = searchParams.get("endAt");
  const rawFirst = searchParams.get("limitToFirst");
  const rawLast = searchParams.get("limitToLast");

  const orderBy = rawOrderBy !== null ? JSON.parse(rawOrderBy) : null;
  const startAt = rawStartAt !== null ? JSON.parse(rawStartAt) : null;
  const endAt = rawEndAt !== null ? JSON.parse(rawEndAt) : null;
  const first = rawFirst !== null ? Number.parseInt(rawFirst, 10) : null;
  const last = rawLast !== null ? Number.parseInt(rawLast, 10) : null;

  if (
    (first !== null && (!Number.isInteger(first) || first < 1)) ||
    (last !== null && (!Number.isInteger(last) || last < 1)) ||
    (first !== null && last !== null)
  ) {
    throw new Error("bad limit");
  }
  return { orderBy, startAt, endAt, first, last };
}

export function matchesQuery(value, q) {
  if (q.orderBy === null || (q.startAt === null && q.endAt === null)) {
    return true;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value[q.orderBy];
  if (v === undefined || v === null) return false;
  if (typeof v === "number") {
    if (q.startAt !== null && (typeof q.startAt !== "number" || v < q.startAt)) return false;
    if (q.endAt !== null && (typeof q.endAt !== "number" || v > q.endAt)) return false;
    return true;
  }
  if (typeof v === "string") {
    if (q.startAt !== null && (typeof q.startAt !== "string" || v < q.startAt)) return false;
    if (q.endAt !== null && (typeof q.endAt !== "string" || v > q.endAt)) return false;
    return true;
  }
  return false;
}

function compareSortKey(a, b, orderBy) {
  const rank = (val) => {
    if (val === undefined || val === null) return [0, 0, ""];
    if (typeof val === "number") return [1, val, ""];
    return [2, 0, String(val)];
  };
  const va = a[1] && typeof a[1] === "object" ? a[1][orderBy] : undefined;
  const vb = b[1] && typeof b[1] === "object" ? b[1][orderBy] : undefined;
  const ra = rank(va);
  const rb = rank(vb);
  if (ra[0] !== rb[0]) return ra[0] - rb[0];
  if (ra[1] !== rb[1]) return ra[1] - rb[1];
  if (ra[2] !== rb[2]) return ra[2] < rb[2] ? -1 : 1;
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

export function filterNode(node, q) {
  if (q.orderBy === null) return node;
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  let items = Object.entries(node).filter(([, v]) => matchesQuery(v, q));
  if (q.first !== null || q.last !== null) {
    items.sort((a, b) => compareSortKey(a, b, q.orderBy));
    items = q.first !== null ? items.slice(0, q.first) : items.slice(-q.last);
  }
  if (!items.length) return null;
  return Object.fromEntries(items);
}

function samePath(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

function formatSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export class PairRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.tree = null;
    this.pushSeq = 0;
    this.subscribers = new Set();
    this.encoder = new TextEncoder();
  }

  async ensureLoaded() {
    if (this.tree === null) {
      const stored = await this.ctx.storage.get("tree");
      this.tree = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    }
  }

  async persist() {
    await this.ctx.storage.put("tree", this.tree);
  }

  nextPushId() {
    this.pushSeq += 1;
    const ms = String(Date.now()).padStart(13, "0");
    const seq = String(this.pushSeq % 1_000_000).padStart(6, "0");
    return `-${ms}${seq}`;
  }

  broadcastPut(parentParts, childKey, value) {
    for (const sub of [...this.subscribers]) {
      if (!samePath(sub.parts, parentParts)) continue;
      if (value !== null && value !== undefined && matchesQuery(value, sub.q)) {
        sub.send("put", { path: "/" + childKey, data: value }).catch(() => this.dropSubscriber(sub));
      }
    }
  }

  broadcastPatch(nodeParts, body) {
    for (const sub of [...this.subscribers]) {
      if (!samePath(sub.parts, nodeParts)) continue;
      const filtered = {};
      let count = 0;
      for (const [k, v] of Object.entries(body)) {
        if (v === null || matchesQuery(v, sub.q)) {
          filtered[k] = v;
          count++;
        }
      }
      if (count > 0) {
        sub.send("patch", { path: "/", data: filtered }).catch(() => this.dropSubscriber(sub));
      }
    }
  }

  dropSubscriber(sub) {
    if (!this.subscribers.has(sub)) return;
    this.subscribers.delete(sub);
    if (sub.timer) clearInterval(sub.timer);
    try {
      Promise.resolve(sub.writer.close()).catch(() => {});
    } catch {
      /* already closed */
    }
  }

  handleStream(parts, q, request) {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const snapshot = filterNode(getNode(this.tree, parts), q);

    const sub = {
      parts,
      q,
      writer,
      timer: null,
      send: async (event, data) => {
        await writer.write(this.encoder.encode(formatSse(event, data)));
      },
    };
    this.subscribers.add(sub);

    // Send initial snapshot immediately
    sub.send("put", { path: "/", data: snapshot }).catch(() => this.dropSubscriber(sub));

    sub.timer = setInterval(() => {
      sub.send("keep-alive", null).catch(() => this.dropSubscriber(sub));
    }, KEEPALIVE_MS);
    sub.timer.unref?.();

    request.signal?.addEventListener?.("abort", () => this.dropSubscriber(sub));
    writer.closed.then(() => this.dropSubscriber(sub), () => this.dropSubscriber(sub));

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...CORS_HEADERS,
      },
    });
  }

  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    await this.ensureLoaded();
    const url = new URL(request.url);
    const fullParts = splitPath(url.pathname);
    // Strip leading ["pairs", pairCode]
    const parts = fullParts.length >= 2 && fullParts[0] === "pairs" ? fullParts.slice(2) : fullParts;

    if (request.method === "GET") {
      let q;
      try {
        q = parseQuery(url.searchParams);
      } catch {
        return jsonResponse({ error: "bad query" }, 400);
      }
      const accept = request.headers.get("Accept") || "";
      if (accept.includes("text/event-stream")) {
        return this.handleStream(parts, q, request);
      }
      const node = filterNode(getNode(this.tree, parts), q);
      return jsonResponse(node, 200);
    }

    if (request.method === "PUT") {
      const raw = await request.text();
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          return jsonResponse({ error: "Invalid JSON" }, 400);
        }
      }
      this.tree = setNode(this.tree, parts, body);
      await this.persist();
      if (parts.length > 0) {
        this.broadcastPut(parts.slice(0, -1), parts[parts.length - 1], body);
      }
      return jsonResponse(body, 200);
    }

    if (request.method === "PATCH") {
      const raw = await request.text();
      let body;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        return jsonResponse({ error: "Invalid JSON" }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ error: "Invalid data; couldn't parse JSON object." }, 400);
      }
      for (const [k, v] of Object.entries(body)) {
        this.tree = setNode(this.tree, [...parts, k], v);
      }
      await this.persist();
      this.broadcastPatch(parts, body);
      return jsonResponse(body, 200);
    }

    if (request.method === "POST") {
      const raw = await request.text();
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          return jsonResponse({ error: "Invalid JSON" }, 400);
        }
      }
      const key = this.nextPushId();
      this.tree = setNode(this.tree, [...parts, key], body);
      await this.persist();
      this.broadcastPut(parts, key, body);
      return jsonResponse({ name: key }, 200);
    }

    if (request.method === "DELETE") {
      this.tree = setNode(this.tree, parts, null);
      await this.persist();
      return jsonResponse(null, 200);
    }

    return jsonResponse({ error: "Method not allowed" }, 405);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        service: "lulu-pet-sync",
        ts: Date.now(),
      });
    }

    const parts = splitPath(url.pathname);
    if (parts.length < 2 || parts[0] !== "pairs") {
      return jsonResponse({ error: "Not found" }, 404);
    }

    const pairCode = parts[1];
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(pairCode)) {
      return jsonResponse({ error: "Invalid pair code" }, 400);
    }

    const id = env.PAIR_ROOM.idFromName(pairCode);
    const stub = env.PAIR_ROOM.get(id);
    return stub.fetch(request);
  },
};
