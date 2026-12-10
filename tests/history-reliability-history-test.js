// Application-level history tolerance regressions. Never accesses a real browser.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const { IDBFactory } = require(process.env.FAKE_INDEXEDDB_PATH || 'fake-indexeddb');
const target = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(target, 'utf8');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)[1];
const databaseName = source.match(/const databaseName = '([^']+)'/)[1];
const harnessPrefix = fs.readFileSync(path.join(__dirname, 'back-navigation-test.js'), 'utf8').split('\nlet passed = 0, failed = 0;')[0];
const moduleFixture = { exports: {} };
vm.runInNewContext(harnessPrefix + '\nmodule.exports = createHarness;', {
  require, console, Buffer, TextDecoder, TextEncoder, DOMException, structuredClone, Blob, Uint8Array, ArrayBuffer,
  setTimeout, clearTimeout, module: moduleFixture,
  process: { argv: [process.argv[0], 'history-reliability-history-test', target],
    env: { ...process.env, FAKE_INDEXEDDB_PATH: process.env.FAKE_INDEXEDDB_PATH || 'fake-indexeddb' } }
}, { filename: path.join(__dirname, 'back-navigation-test.js') });
const createHarness = moduleFixture.exports;
const clone = value => JSON.parse(JSON.stringify(value));
const same = (actual, expected) => assert.deepEqual(clone(actual), clone(expected));
const bank = id => ({ schemaVersion: 1, id, title: `${id}.docx`, files: [{ name: `${id}.docx`, questionCount: 1 }],
  report: { sourceName: '合成题库', fileCount: 1, skipped: [], notices: [], failedFiles: [] },
  questions: [{ id: id + ':q1', type: 'single', stem: `${id} 合成题`, explanation: '',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], correctKeys: ['A'], note: '保留笔记' }] });
async function raw(factory, names, mode, action) {
  const db = await new Promise((resolve, reject) => {
    const request = factory.open(databaseName);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  try { return await new Promise((resolve, reject) => {
    let result; const tx = db.transaction(names, mode);
    tx.oncomplete = () => resolve(result); tx.onabort = () => reject(tx.error); tx.onerror = () => {};
    action(tx, value => { result = value; });
  }); } finally { db.close(); }
}
const allRecords = factory => raw(factory, ['banks', 'metadata', 'practice', 'sessions'], 'readonly', (tx, done) => {
  const result = {}; let count = 4;
  for (const name of ['banks', 'metadata', 'practice', 'sessions']) {
    const request = tx.objectStore(name).getAll();
    request.onsuccess = () => { result[name] = request.result; if (!--count) done(result); };
  }
});
async function fixture({ damaged = true } = {}) {
  const h = await createHarness({ factory: new IDBFactory() });
  const a = bank('healthy-bank'), b = bank('damaged-bank'); const { app } = h;
  const store = app.__test.historyStore;
  await store.save(a); await store.save(b);
  app.currentBankId.value = a.id; app.bankQuestions.value = clone(a.questions); app.fileName.value = a.title;
  app.importReport.value = clone(a.report); app.restartFullBank();
  await app.saveSessionNow(); await app.pauseSession();
  await store.recordPracticeAttempt(b.id, 'q1', { isCorrect: false, selectedKeys: ['B'], blankValues: [], blankResults: [] });
  if (damaged) await raw(h.factory, ['sessions'], 'readwrite', tx => tx.objectStore('sessions').put({ bankId: b.id, schemaVersion: 99, preserve: '坏数据仍保留' }));
  await app.loadHistory();
  return { ...h, a, b, store };
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
let passed = 0;
async function test(name, run) {
  const fixtures = []; const create = async options => { const result = await fixture(options); fixtures.push(result); return result; };
  try { await run(create); passed++; console.log(`PASS ${name}`); }
  finally { fixtures.forEach(h => h.dispose()); }
}
(async () => {
  await test('warning and bank list are independent template branches, not mutually exclusive', async () => {
    assert.match(html, /<div\b[^>]*v-if="!historyLoading && \(historyReadError \|\| historyReadWarning\)"[^>]*>/);
    assert.match(html, /<ul\b[^>]*v-if="!historyLoading && historyEntries.length"[^>]*>/);
    assert.doesNotMatch(html, /<ul\b[^>]*v-else-if="[^\"]*historyEntries.length/);
    assert.match(html, /v-else-if="!historyLoading && !historyReadError && !historyReadWarning"/);
  });
  await test('a bad checkpoint leaves both banks visible and retains the healthy Continue entry without deleting raw data', async create => {
    const h = await create(); const { app, a, b } = h; const before = await allRecords(h.factory);
    await app.loadHistory();
    same(app.historyEntries.value.map(entry => entry.id).sort(), [b.id, a.id].sort());
    assert.equal(app.historyReadError.value, ''); assert.match(app.historyReadWarning.value, /1 条练习进度异常/);
    assert.ok(app.savedSessions.value[a.id]); assert.equal(app.savedSessions.value[b.id], undefined);
    same(app.historySessionIssues.value.map(issue => issue.bankId), [b.id]);
    same(await allRecords(h.factory), before);
  });
  await test('bank-list failure retains the cached list and retry clears the error without touching stored records', async create => {
    const h = await create(); const { app, store } = h;
    const cached = clone(app.historyEntries.value), before = await allRecords(h.factory), list = store.list;
    store.list = async () => { throw new Error('合成题库列表读取失败'); };
    assert.equal(await app.loadHistory(), false);
    same(app.historyEntries.value, cached); assert.match(app.historyReadError.value, /暂时无法读取导入历史/);
    assert.equal(app.historyLoading.value, false); same(await allRecords(h.factory), before);
    store.list = list; await app.loadHistory(); assert.equal(app.historyReadError.value, '');
    assert.match(app.historyReadWarning.value, /1 条练习进度异常/);
  });
  await test('progress-index failure is a warning, not a bank-list failure, and a healthy retry clears it', async create => {
    const h = await create({ damaged: false }); const { app, store } = h;
    const before = await allRecords(h.factory), cached = clone(app.historyEntries.value), read = store.listSessionIndex;
    store.listSessionIndex = async () => { throw new Error('合成进度索引读取失败'); };
    assert.equal(await app.loadHistory(), true);
    assert.equal(app.historyReadError.value, ''); assert.match(app.historyReadWarning.value, /题库列表已读取，但练习进度暂时无法读取/);
    same(app.historyEntries.value, cached); assert.ok(app.savedSessions.value[h.a.id]);
    same(await allRecords(h.factory), before);
    store.listSessionIndex = read; await app.loadHistory();
    assert.equal(app.historyReadWarning.value, ''); assert.equal(app.historyReadError.value, '');
    same(app.historySessionIssues.value, []);
  });
  await test('a slower old list request cannot replace the newer history result', async create => {
    const h = await create({ damaged: false }); const { app, store } = h;
    const entries = clone(app.historyEntries.value), old = deferred(); let requests = 0;
    store.list = () => ++requests === 1 ? old.promise : Promise.resolve(entries.slice(0, 1));
    const first = app.loadHistory(); const second = app.loadHistory(); await second;
    old.resolve(entries); await first;
    same(app.historyEntries.value, entries.slice(0, 1)); assert.equal(app.historyLoading.value, false);
    assert.equal(app.historyReadError.value, ''); assert.equal(app.historyReadWarning.value, '');
  });
  await test('stale progress success or rejection cannot overwrite newer healthy status', async create => {
    for (const result of ['success', 'failure']) {
      const h = await create({ damaged: false }); const { app, store } = h;
      const index = clone(await store.listSessionIndex()), old = deferred(); let count = 0;
      store.listSessionIndex = () => ++count === 1 ? old.promise : Promise.resolve(index);
      const first = app.loadHistory();
      for (let spin = 0; spin < 20 && !count; spin++) await new Promise(resolve => setImmediate(resolve));
      assert.equal(count, 1, 'first load must be waiting at the old index request');
      const second = app.loadHistory(); await second;
      if (result === 'success') old.resolve({ sessions: [], issues: [{ bankId: 'old-only', reason: '过期结果' }] });
      else old.reject(new Error('过期失败'));
      await first;
      assert.ok(app.savedSessions.value[h.a.id]); same(app.historySessionIssues.value, []);
      assert.equal(app.historyReadError.value, ''); assert.equal(app.historyReadWarning.value, '');
    }
  });
  await test('declining restart of a damaged checkpoint changes no stored record', async create => {
    const h = await create(); const before = await allRecords(h.factory);
    h.confirm(false); const result = await h.app.openHistory(h.b.id);
    assert.equal(result, false); assert.equal(h.app.phase.value, 'upload');
    assert.match(h.confirmations.at(-1), /练习进度异常/); same(await allRecords(h.factory), before);
  });
  await test('explicitly confirmed restart replaces only that checkpoint and preserves both banks and cumulative history', async create => {
    const h = await create(); const { app, store, a, b } = h; const before = await allRecords(h.factory);
    const clears = [], clear = store.clearSession;
    store.clearSession = id => { clears.push(id); return clear(id); };
    h.confirm(true); await app.openHistory(b.id); assert.equal(app.phase.value, 'quiz');
    assert.equal(app.currentBankId.value, b.id); await app.saveSessionNow();
    const after = await allRecords(h.factory);
    same(clears, [b.id]); same(after.banks, before.banks); same(after.metadata, before.metadata); same(after.practice, before.practice);
    same(after.sessions.find(row => row.bankId === a.id), before.sessions.find(row => row.bankId === a.id));
    const replacement = after.sessions.find(row => row.bankId === b.id);
    assert.equal(replacement.schemaVersion, 1); assert.equal(replacement.currentIndex, 0);
    assert.equal(replacement.preserve, undefined);
    assert.equal((await store.loadSession(b.id)).bankId, b.id);
  });
  console.log(`\nHistory reliability history UI: ${passed} passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
