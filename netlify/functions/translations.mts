import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";

// One blob per table row ("id" -> {pt, by, at}). Last write wins per row,
// so two people editing different rows never overwrite each other.
const STORE = "blend360-privacy-pt";
const ID_RE = /^[a-z0-9-]{1,40}$/;
const MAX_LEN = 20000;

type Entry = { pt: string; by: string; at: number };

// Warm-instance cache keyed by etag, so polling only downloads changed rows.
const cache = new Map<string, { etag: string; data: Entry }>();

function store() {
  return getStore({ name: STORE, consistency: "strong" });
}

async function readAll(): Promise<Record<string, Entry>> {
  const s = store();
  const { blobs } = await s.list();
  const live = new Set(blobs.map((b) => b.key));
  for (const k of cache.keys()) if (!live.has(k)) cache.delete(k);
  const stale = blobs.filter((b) => cache.get(b.key)?.etag !== b.etag);
  await Promise.all(
    stale.map(async (b) => {
      const data = (await s.get(b.key, { type: "json" })) as Entry | null;
      if (data) cache.set(b.key, { etag: b.etag, data });
    }),
  );
  const out: Record<string, Entry> = {};
  for (const [k, v] of cache) out[k] = v.data;
  return out;
}

export default async (req: Request, _context: Context) => {
  const noStore = { "cache-control": "no-store" };

  if (req.method === "GET") {
    try {
      return Response.json({ items: await readAll(), now: Date.now() }, { headers: noStore });
    } catch (e) {
      console.error("read failed", e);
      return Response.json({ error: "read_failed" }, { status: 500, headers: noStore });
    }
  }

  if (req.method === "POST") {
    const editKey = Netlify.env.get("EDIT_KEY");
    if (editKey && req.headers.get("x-edit-key") !== editKey) {
      return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
    }
    let body: any;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: "bad_json" }, { status: 400, headers: noStore });
    }
    const id = String(body?.id ?? "");
    const pt = typeof body?.pt === "string" ? body.pt : "";
    const by = typeof body?.by === "string" ? body.by.slice(0, 80) : "";
    if (!ID_RE.test(id) || pt.length > MAX_LEN) {
      return Response.json({ error: "invalid" }, { status: 400, headers: noStore });
    }
    const entry: Entry = { pt, by, at: Date.now() };
    try {
      await store().setJSON(id, entry);
      return Response.json({ ok: true, entry }, { headers: noStore });
    } catch (e) {
      console.error("write failed", e);
      return Response.json({ error: "write_failed" }, { status: 500, headers: noStore });
    }
  }

  return new Response("Method not allowed", { status: 405 });
};

export const config: Config = {
  path: "/api/translations",
  method: ["GET", "POST"],
};
