// Storage reliability regressions; every database is a fresh in-memory fixture.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { IDBFactory, forceCloseDatabase } = require(process.env.FAKE_INDEXEDDB_PATH || 'fake-indexeddb');
const target = process.argv[2] || 'dist/index.html';
const html = fs.readFileSync(target, 'utf8');
const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
const databaseName = script.match(/const databaseName = '([^']+)'/)[1];
const cutoff = script.search(/\n\s*createApp\(\{/);
const code = script.slice(0, cutoff) + '\nglobalThis.api={createQuizHistoryStore,getBankRevision};\n})();';
const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => assert.deepEqual(clone(a), clone(b));
function setup({ factory = new IDBFactory(), decorate } = {}) {
  const observed = { opens: 0, connections: [] };
  const wrapper = { open(...args) {
    observed.opens += 1;
    const request = factory.open(...args);
    request.addEventListener('success', () => {
      observed.connections.push(request.result);
      decorate?.(request.result, observed.opens);
    });
    return request;
  } };
  const context = vm.createContext({ Vue: {}, Date, console, setTimeout, clearTimeout });
  vm.runInContext(code, context, { filename: target });
  return { ...context.api, factory, observed, store: context.api.createQuizHistoryStore(() => wrapper) };
}
function bank(id = 'bank-a') {
  return { schemaVersion: 1, id, title: `${id}.docx`, files: [{ name: `${id}.docx`, questionCount: 1 }],
    report: { sourceName: '合成测试', fileCount: 1, skipped: [], notices: [], failedFiles: [] },
    questions: [{ id: id + ':q1', type: 'single', stem: '合成题', explanation: '',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], correctKeys: ['A'], note: '保留笔记' }] };
}
function snapshot(api, fixture) {
  return { schemaVersion: 1, bankId: fixture.id, bankRevision: api.getBankRevision(fixture.questions),
    sessionItems: [{ instanceId: 'attempt-1', questionId: fixture.questions[0].id, isReview: false, reviewNumber: 0 }],
    answers: {}, currentIndex: 0, sessionMode: 'all', startedAt: 1700000000000, endedAt: null,
    elapsedMs: 2500, reviewPolicy: 'inline', originalQuestionIds: [fixture.questions[0].id],
    everRevealed: {}, revealedAnswerInstances: {}, updatedAt: 1700000002500, nextSessionInstance: 1 };
}
async function raw(factory, names, mode, action) {
  const db = await new Promise((resolve, reject) => {
    const request = factory.open(databaseName);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      let result; const tx = db.transaction(names, mode);
      tx.oncomplete = () => resolve(result); tx.onabort = () => reject(tx.error); tx.onerror = () => {};
      action(tx, value => { result = value; });
    });
  } finally { db.close(); }
}
async function allRecords(factory) {
  return raw(factory, ['banks', 'metadata', 'practice', 'sessions'], 'readonly', (tx, done) => {
    const result = {}; let remaining = 4;
    for (const name of ['banks', 'metadata', 'practice', 'sessions']) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => { result[name] = request.result; if (!--remaining) done(result); };
    }
  });
}
let passed = 0;
async function test(name, run) { await run(); passed++; console.log(`PASS ${name}`); }
(async () => {
  await test('tolerant index isolates malformed and orphan sessions while strict readers still reject them', async () => {
    const api = setup(); const a = bank(), b = bank('bank-b');
    await api.store.save(a); await api.store.save(b); await api.store.saveSession(snapshot(api, a));
    await raw(api.factory, ['sessions'], 'readwrite', tx => {
      tx.objectStore('sessions').put({ bankId: b.id, schemaVersion: 99 });
      tx.objectStore('sessions').put({ bankId: 'missing-bank', schemaVersion: 1 });
    });
    const before = await allRecords(api.factory);
    const index = await api.store.listSessionIndex();
    assert.equal(index.sessions.length, 1); assert.equal(index.sessions[0].bankId, a.id);
    same(index.issues.map(row => row.bankId).sort(), [b.id, 'missing-bank']);
    assert.ok(index.issues.every(row => typeof row.reason === 'string' && row.reason));
    await assert.rejects(api.store.listSessions());
    await assert.rejects(api.store.loadSession(b.id));
    same(await allRecords(api.factory), before);
    assert.equal((await api.store.loadSession(a.id)).currentIndex, 0);
  });
  await test('missing and malformed metadata fall back to valid banks without rewriting any stored rows', async () => {
    const api = setup(); const a = bank(), b = bank('bank-b'), c = bank('bank-c');
    await api.store.save(a); await api.store.save(b); await api.store.save(c);
    await raw(api.factory, ['metadata', 'banks'], 'readwrite', tx => {
      tx.objectStore('metadata').delete(a.id);
      tx.objectStore('metadata').put({ id: b.id, title: '', files: null, questionCount: 'bad', importedAt: null });
      tx.objectStore('banks').put({ id: 'broken-bank', schemaVersion: 99 });
    });
    const before = await allRecords(api.factory);
    const list = await api.store.list();
    same(list.map(row => row.id).sort(), [a.id, b.id, c.id]);
    for (const row of list) assert.equal(row.questionCount, 1);
    same(await allRecords(api.factory), before);
  });
  await test('healthy indexes read no bank bodies, while fallback fetches only keys with missing or invalid metadata', async () => {
    const api = setup(); const a = bank(), b = bank('bank-b'), c = bank('bank-c');
    await api.store.save(a); await api.store.save(b); await api.store.save(c);
    const reads = { all: 0, keys: 0, gets: [] };
    const db = api.observed.connections[0], start = db.transaction.bind(db);
    db.transaction = (...args) => {
      const tx = start(...args), access = tx.objectStore.bind(tx), patched = new Map();
      tx.objectStore = name => {
        if (patched.has(name)) return patched.get(name);
        const store = access(name); patched.set(name, store);
        if (name === 'banks' && tx.mode === 'readonly') {
          const all = store.getAll.bind(store), keys = store.getAllKeys.bind(store), get = store.get.bind(store);
          store.getAll = (...values) => { reads.all++; return all(...values); };
          store.getAllKeys = (...values) => { reads.keys++; return keys(...values); };
          store.get = key => { reads.gets.push(key); return get(key); };
        }
        return store;
      };
      return tx;
    };
    assert.equal((await api.store.list()).length, 3);
    same(reads, { all: 0, keys: 1, gets: [] });
    await raw(api.factory, ['metadata'], 'readwrite', tx => {
      tx.objectStore('metadata').delete(a.id);
      tx.objectStore('metadata').put({ id: b.id, files: [] });
    });
    reads.all = 0; reads.keys = 0; reads.gets = [];
    assert.equal((await api.store.list()).length, 3);
    same(reads, { all: 0, keys: 1, gets: [a.id, b.id] });
  });
  await test('closed cached connection reconnects before a readonly action begins', async () => {
    const api = setup(); await api.store.save(bank());
    api.observed.connections[0].close();
    assert.equal((await api.store.list()).length, 1);
    assert.equal(api.observed.opens, 2);
    assert.equal((await api.store.list()).length, 1);
    assert.equal(api.observed.opens, 2);
  });
  await test('a closed connection reconnects before a write and records an attempt only once', async () => {
    const api = setup(); await api.store.save(bank()); api.observed.connections[0].close();
    await api.store.recordPracticeAttempt('bank-a', 'q1', { isCorrect: true, selectedKeys: ['A'], blankValues: [], blankResults: [] });
    assert.equal((await api.store.loadPractice('bank-a')).q1.attemptCount, 1);
    assert.equal(api.observed.opens, 2);
  });
  await test('unexpected close event invalidates the cache and preserves the stored bank', async () => {
    const api = setup(); await api.store.save(bank());
    forceCloseDatabase(api.observed.connections[0]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await api.store.list()).length, 1); assert.equal(api.observed.opens, 2);
  });
  await test('connection reopening is bounded to one retry if the replacement is also unavailable', async () => {
    const api = setup({ decorate(db, opens) {
      if (opens > 1) db.transaction = () => { throw new DOMException('closed again', 'InvalidStateError'); };
    } });
    await api.store.list(); api.observed.connections[0].close();
    await assert.rejects(api.store.list(), error => error.name === 'InvalidStateError');
    assert.equal(api.observed.opens, 2);
  });
  await test('non-closed-connection transaction errors propagate without retry or false empty index', async () => {
    const api = setup(); await api.store.list();
    api.observed.connections[0].transaction = () => { throw new DOMException('denied', 'SecurityError'); };
    await assert.rejects(api.store.listSessionIndex(), error => error.name === 'SecurityError');
    assert.equal(api.observed.opens, 1);
  });
  await test('transaction abort after a write begins never replays the action', async () => {
    const api = setup(); await api.store.save(bank());
    const db = api.observed.connections[0]; const start = db.transaction.bind(db); let writes = 0;
    db.transaction = (...args) => {
      const tx = start(...args); const access = tx.objectStore.bind(tx);
      tx.objectStore = name => {
        const store = access(name);
        if (name === 'practice' && tx.mode === 'readwrite') {
          const put = store.put.bind(store);
          store.put = (...values) => { writes++; const request = put(...values); tx.abort(); return request; };
        }
        return store;
      };
      return tx;
    };
    await assert.rejects(api.store.recordPracticeAttempt('bank-a', 'q1', { isCorrect: true, selectedKeys: ['A'], blankValues: [], blankResults: [] }));
    assert.equal(writes, 1); assert.equal(api.observed.opens, 1);
    assert.equal(Object.keys(await api.store.loadPractice('bank-a')).length, 0);
  });
  await test('actual database open failure rejects tolerant index rather than treating it as row corruption', async () => {
    const context = vm.createContext({ Vue: {}, Date, console, setTimeout, clearTimeout });
    vm.runInContext(code, context);
    let opens = 0;
    const store = context.api.createQuizHistoryStore(() => ({ open() { opens++; throw new DOMException('blocked', 'SecurityError'); } }));
    await assert.rejects(store.listSessionIndex(), error => error.name === 'SecurityError');
    assert.equal(opens, 1);
  });
  console.log(`\nHistory reliability storage: ${passed} passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
