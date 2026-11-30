import { randomUUID, timingSafeEqual } from 'node:crypto';

const cfg = JSON.parse(process.env.CONFIG);
const secret = Buffer.from(process.env.SECRET ?? '');
const ARCHIVE_SECONDS = 24 * 60 * 60;
const MAX_TEXT = 10_000;

// Which inbox note has to make room for a new note of `type`? null = nothing.
// Per-type limit first, then the total. One note per add, so lowering a limit
// never wipes several notes at once.
export function overflow(inbox, type, { total, limits = {} }) {
  const oldest = list => list.reduce((a, b) => (a && a.created <= b.created ? a : b), null);
  const same = inbox.filter(n => n.type === type);
  if (limits[type] != null && same.length && same.length >= limits[type]) return oldest(same);
  return inbox.length >= total ? oldest(inbox) : null;
}

// No TABLE env = in-memory store, for dev.mjs and test.mjs.
const store = process.env.TABLE ? await dynamoStore(process.env.TABLE) : memoryStore();

async function dynamoStore(TableName) {
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, ScanCommand, PutCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
  const db = DynamoDBDocumentClient.from(new DynamoDBClient());
  return {
    // ponytail: full scan per request, fine for one person's handful of notes
    async all() {
      const items = [];
      let ExclusiveStartKey;
      do {
        const r = await db.send(new ScanCommand({ TableName, ExclusiveStartKey }));
        items.push(...r.Items);
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return items;
    },
    put: Item => db.send(new PutCommand({ TableName, Item })),
    del: id => db.send(new DeleteCommand({ TableName, Key: { id } })),
  };
}

function memoryStore() {
  const m = new Map();
  return {
    all: async () => [...m.values()].map(n => ({ ...n })),
    put: async n => void m.set(n.id, { ...n }),
    del: async id => void m.delete(id),
  };
}

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const byCreated = (a, b) => a.created - b.created;

// DynamoDB TTL can lag behind, so hide expired archive entries ourselves.
async function live() {
  const now = Date.now() / 1000;
  return (await store.all()).filter(n => !(n.status === 'archived' && n.expires < now));
}

// Put a note into the inbox, pushing one note to the single forgotten slot if needed.
async function admit(note) {
  const all = await live();
  const inbox = all.filter(n => n.status === 'inbox' && n.id !== note.id);
  const victim = overflow(inbox, note.type, cfg);
  await store.put(note);
  if (!victim) return null;
  const old = all.find(n => n.status === 'forgotten');
  if (old) await store.del(old.id);
  await store.put({ ...victim, status: 'forgotten' });
  return victim;
}

async function find(id, statuses) {
  const n = (await live()).find(n => n.id === id && statuses.includes(n.status));
  if (!n) throw bad('note not found', 404);
  return n;
}

async function toArchive(id, outcome) {
  const n = await find(id, ['inbox', 'forgotten', 'held']);
  const now = Date.now();
  await store.put({ ...n, status: 'archived', outcome, archivedAt: now, expires: Math.floor(now / 1000) + ARCHIVE_SECONDS });
  return {};
}

// How full the inbox is, for the counter on the add page.
async function fill() {
  const byType = {};
  let count = 0;
  for (const n of await live()) if (n.status === 'inbox') { count++; byType[n.type] = (byType[n.type] ?? 0) + 1; }
  return { count, total: cfg.total, limits: cfg.limits ?? {}, byType };
}

const ops = {
  // Everything the add page needs: the type list and how full the inbox is.
  types: async () => ({ types: cfg.types, ...(await fill()) }),

  async add({ text, type }) {
    text = String(text ?? '').trim();
    if (!text) throw bad('note is empty');
    if (text.length > MAX_TEXT) throw bad(`note is longer than ${MAX_TEXT} characters`);
    if (!cfg.types.includes(type)) throw bad('unknown type');
    const moved = await admit({ id: randomUUID(), text, type, created: Date.now(), status: 'inbox' });
    return { moved, ...(await fill()) };
  },

  // Oldest inbox note first; the forgotten note only once the inbox is empty. Plus the held note, if any.
  async next() {
    const all = await live();
    const inbox = all.filter(n => n.status === 'inbox').sort(byCreated);
    return {
      note: inbox[0] ?? all.find(n => n.status === 'forgotten') ?? null,
      held: all.find(n => n.status === 'held') ?? null,
    };
  },

  // One note at most can be on hold. It sits outside the inbox, so the limits never push it out.
  async hold({ id }) {
    const all = await live();
    if (all.some(n => n.status === 'held')) throw bad('a note is already on hold', 409);
    const n = all.find(n => n.id === id && (n.status === 'inbox' || n.status === 'forgotten'));
    if (!n) throw bad('note not found', 404);
    await store.put({ ...n, status: 'held' });
    return {};
  },

  // Back to the inbox with its original time, following the limits like a restore.
  async unhold({ id }) {
    const n = await find(id, ['held']);
    return { moved: await admit({ ...n, status: 'inbox' }) };
  },

  done: ({ id }) => toArchive(id, 'done'),
  discard: ({ id }) => toArchive(id, 'discarded'),

  async archived() {
    const notes = (await live()).filter(n => n.status === 'archived').sort((a, b) => b.archivedAt - a.archivedAt);
    return { notes };
  },

  async restore({ id }) {
    const { outcome, archivedAt, expires, ...note } = await find(id, ['archived']);
    return { moved: await admit({ ...note, status: 'inbox' }) };
  },
};

const json = (statusCode, data) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

function keyOk(key) {
  const k = Buffer.from(String(key ?? ''));
  return secret.length > 0 && k.length === secret.length && timingSafeEqual(k, secret);
}

export async function handler(event) {
  if (event.rawPath !== '/api') return json(404, { error: 'the page lives on GitHub Pages' });
  if (event.requestContext?.http?.method !== 'POST') return json(405, { error: 'use POST' });
  if (!keyOk(event.headers?.['x-key'])) return json(401, { error: 'wrong key' });

  let body;
  try {
    body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body || '{}');
  } catch {
    return json(400, { error: 'body is not JSON' });
  }
  if (!Object.hasOwn(ops, body?.op)) return json(400, { error: 'unknown op' });

  try {
    return json(200, await ops[body.op](body));
  } catch (e) {
    if (e.status) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: 'server error' });
  }
}
