// node test.mjs — checks the inbox rules against the in-memory store.
import assert from 'node:assert/strict';

process.env.SECRET = 'test-key-0123456789';
process.env.CONFIG = JSON.stringify({ total: 5, types: ['idea', 'link'], limits: { link: 2 } });
let t = 1e12;
Date.now = () => (t += 1000); // strictly increasing, so "oldest" is well defined
const { handler } = await import('./src/index.mjs');

async function call(op, data = {}, key = process.env.SECRET) {
  const r = await handler({ rawPath: '/api', requestContext: { http: { method: 'POST' } }, headers: { 'x-key': key }, body: JSON.stringify({ op, ...data }) });
  return { status: r.statusCode, ...JSON.parse(r.body) };
}
const add = async (text, type = 'idea') => (await call('add', { text, type })).moved?.text ?? null;
const next = async () => (await call('next')).note;
const handle = async (op = 'done') => { const n = await next(); await call(op, { id: n.id }); return n.text; };

// guards
assert.equal((await call('next', {}, 'wrong-key-0123456789')).status, 401);
assert.equal((await call('constructor')).status, 400);
assert.equal((await call('add', { text: '  ', type: 'idea' })).status, 400);
assert.equal((await call('add', { text: 'x', type: 'nope' })).status, 400);

// total: the 6th note pushes the oldest to forgotten; review starts with the oldest
for (const n of [1, 2, 3, 4, 5]) assert.equal(await add(`i${n}`), null);
assert.equal(await add('i6'), 'i1');                 // inbox i2..i6, forgotten i1
assert.equal((await next()).text, 'i2');
assert.equal(await add('i7'), 'i2');                 // one slot: i1 gone for good

// per-type: the 3rd link pushes the oldest link, not the oldest note
assert.equal(await handle(), 'i3');
assert.equal(await handle(), 'i4');                  // inbox i5 i6 i7
assert.equal(await add('la', 'link'), null);
assert.equal(await add('lb', 'link'), null);         // inbox full at 5
assert.equal(await add('lc', 'link'), 'la');         // inbox i5 i6 i7 lb lc
const info = await call('types');
assert.deepEqual([info.count, info.total, info.byType.link, info.byType.idea, info.limits.link], [5, 5, 2, 3, 2]);

// discard + archive order (newest first)
assert.equal(await handle('discard'), 'i5');
assert.equal((await next()).text, 'i6');
const archived = (await call('archived')).notes;
assert.deepEqual(archived.map(n => `${n.text}:${n.outcome}`), ['i5:discarded', 'i4:done', 'i3:done']);

// restore into a full inbox keeps the original time and never pushes itself out
assert.equal(await add('i8'), null);                 // inbox i6 i7 lb lc i8
const restored = await call('restore', { id: archived[2].id });
assert.equal(restored.moved.text, 'i6');
assert.equal((await call('restore', { id: archived[2].id })).status, 404);

// review order, then the forgotten note last
const seen = [];
for (let n = await next(); n.status === 'inbox'; n = await next()) seen.push(await handle());
assert.deepEqual(seen, ['i3', 'i7', 'lb', 'lc', 'i8']);
assert.equal((await next()).text, 'i6');
await handle();
assert.equal(await next(), null);

// hold: one note aside, outside the limit, never pushed out
const held = async () => (await call('next')).held?.text ?? null;
for (const n of ['h1', 'h2', 'h3', 'h4', 'h5']) await add(n); // inbox full
const h1 = await next();
await call('hold', { id: h1.id });
assert.equal(await held(), 'h1');
assert.equal((await next()).text, 'h2');
assert.equal((await call('types')).count, 4);
assert.equal((await call('hold', { id: (await next()).id })).status, 409); // only one
assert.equal(await add('h6'), null);                  // held note doesn't take a spot
assert.equal(await add('h7'), 'h2');                  // pushes h2, never the held h1

// back to inbox keeps the original time and pushes the oldest other note
assert.equal((await call('unhold', { id: h1.id })).moved.text, 'h3');
assert.equal(await held(), null);
for (const x of ['h1', 'h4', 'h5', 'h6', 'h7']) assert.equal(await handle(), x);

// holding the forgotten note rescues it; done works on a held note
const f = await next();
assert.equal(f.status, 'forgotten');
await call('hold', { id: f.id });
assert.deepEqual([await next(), await held()], [null, 'h3']);
await call('done', { id: f.id });
assert.equal(await held(), null);

// archive entries vanish after 24 hours even if DynamoDB TTL runs late
t += 25 * 3600 * 1000;
assert.equal((await call('archived')).notes.length, 0);

console.log('ok');
