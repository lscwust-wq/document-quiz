/* Import persistence reliability: actual application control flow, synthetic
 * parser output, memory-only storage fault injection. No external dependencies,
 * browser databases, network calls, teacher files or production writes. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(source, 'application script exists');
const boundary = source.lastIndexOf('\n          return {\n');
assert.ok(boundary > source.indexOf('createApp({'), 'setup return boundary exists');
const instrumented = (source.slice(0, boundary) + source.slice(boundary).replace('\n          return {\n',
  '\n          return { __test: { historyStore, sessionItems, answers, startedAt, endedAt, applyPracticeAttempt, validateQuizBackup },\n'))
  .replace('      createApp({', '      parseQuestionFile = globalThis.__fixtureParser;\n      createApp({');
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(copy(actual), copy(expected), message);
const report = () => ({ sourceName: 'fixture Word', fileCount: 1, skipped: [], notices: [], failedFiles: [] });
const questions = marker => marker === 2 ? [{
  id: 'second-source', type: 'judgment', stem: '第二份文档判断题', explanation: '',
  options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }], correctKeys: ['B']
}] : [{ id: 'source-one', type: 'single', stem: '第一份文档选择题', explanation: 'fixture explanation',
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], correctKeys: ['A'] },
{ id: 'source-two', type: 'fill', stem: '答案是（____）', explanation: '', options: [], correctKeys: [], blankAnswers: [['甲']] }];
const file = (name = 'fixture.docx', marker = 1) => ({ name, size: 2, lastModified: 1234,
  async arrayBuffer() { return Uint8Array.from([marker, 0]).buffer; } });
const quota = () => new DOMException('fixture quota exceeded', 'QuotaExceededError');

async function harness() {
  const mounted = [], watchers = [], timers = new Map(), downloads = [], blobs = new Map();
  const calls = { parse: [], get: [], save: [], sessions: [], practice: [], remove: [], clear: 0 }, banks = new Map(), statistics = new Map(), sessions = new Map();
  let timerSequence = 0, notifying = false, confirmation = true;
  const faults = { get: null, save: null, list: null, session: null };
  class Element {
    constructor(tag = 'DIV') { this.tagName = tag; this.isConnected = true; this.isContentEditable = false; }
    focus() {} scrollIntoView() {} appendChild() {} remove() {} setAttribute() {}
    click() { if (this.tagName === 'A') downloads.push({ filename: this.download, blob: blobs.get(this.href) }); }
  }
  const schedule = (callback, delay) => { const id = ++timerSequence; timers.set(id, { callback, delay }); return id; };
  const resolve = value => Array.isArray(value) ? value.map(resolve) : typeof value === 'function' ? value() : value?.value;
  function notify() {
    if (notifying) return;
    notifying = true;
    try {
      for (let round = 0; round < 25; round++) {
        let changed = false;
        for (const watcher of watchers) {
          const value = resolve(watcher.sources), key = JSON.stringify(value);
          if (key !== watcher.key) { const previous = watcher.previous; watcher.previous = copy(value); watcher.key = key; watcher.callback(value, previous); changed = true; }
        }
        if (!changed) break;
        if (round === 24) throw new Error('fixture watchers did not settle');
      }
    } finally { notifying = false; }
  }
  const url = { createObjectURL(blob) { const key = `blob:fixture-${blobs.size + 1}`; blobs.set(key, blob); return key; }, revokeObjectURL() {} };
  const confirmations = [];
  const context = {
    console, Date, Error, DOMException, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, Blob, structuredClone,
    HTMLElement: Element, URL: url, setTimeout: schedule, clearTimeout: id => timers.delete(id),
    document: { hidden: false, body: new Element('BODY'), getElementById: () => null,
      createElement: tag => new Element(tag.toUpperCase()), addEventListener() {}, removeEventListener() {} },
    window: { indexedDB: { open() { throw new Error('fixture memory adapter must replace browser storage'); } }, crypto: webcrypto,
      confirm(message) { confirmations.push(message); return confirmation; }, matchMedia: () => ({ matches: true }), scrollTo() {},
      setTimeout: schedule, clearTimeout: id => timers.delete(id), setInterval: schedule, clearInterval: id => timers.delete(id), addEventListener() {}, removeEventListener() {} },
    async __fixtureParser(buffer, extension) {
      const marker = new Uint8Array(buffer)[0]; calls.parse.push({ marker, extension });
      if (marker === 9) throw new Error('fixture 损坏文档');
      return { questions: copy(questions(marker)), skipped: [], notices: [], sourceName: 'fixture Word', sheetName: 'fixture', headerRow: 1 };
    },
    fetch() { throw new Error('reliability tests must not access the network'); }
  };
  context.Vue = {
    ref(initial) { let value = initial; return { get value() { return value; }, set value(next) { value = next; notify(); } }; },
    computed: getter => ({ get value() { return getter(); } }),
    watch(sources, callback, options = {}) {
      const initial = resolve(sources), watcher = { sources, callback, previous: copy(initial), key: JSON.stringify(initial) };
      watchers.push(watcher); if (options.immediate) callback(initial, undefined);
      return () => { const index = watchers.indexOf(watcher); if (index >= 0) watchers.splice(index, 1); };
    },
    onMounted: callback => mounted.push(callback), onBeforeUnmount() {}, nextTick: callback => Promise.resolve().then(callback),
    createApp: definition => ({ mount() { context.app = definition.setup(); } })
  };
  vm.createContext(context); vm.runInContext(instrumented, context, { filename: htmlPath });
  const app = context.app, store = app.__test.historyStore;
  const metadata = bank => ({ id: bank.id, title: bank.title, questionCount: bank.questions.length,
    files: copy(bank.files), createdAt: bank.createdAt || 1, importedAt: bank.importedAt || 1 });
  store.get = async id => { calls.get.push(id); if (faults.get) throw faults.get; return copy(banks.get(id) || null); };
  store.save = async bank => {
    calls.save.push(copy(bank)); if (faults.save) throw faults.save;
    const saved = { ...copy(bank), createdAt: bank.createdAt || Date.now(), importedAt: Date.now() }; banks.set(bank.id, saved);
    return copy(saved);
  };
  store.list = async () => { if (faults.list) throw faults.list; return [...banks.values()].map(metadata); };
  store.listSessions = async () => [...sessions.values()].map(copy);
  store.listSessionIndex = async () => ({ sessions: [...sessions.values()].map(copy), issues: [] });
  store.loadSession = async id => copy(sessions.get(id) || null);
  store.loadPractice = async id => copy(statistics.get(id) || {});
  store.saveSession = async snapshot => {
    calls.sessions.push(copy(snapshot)); if (faults.session) throw faults.session;
    sessions.set(snapshot.bankId, copy(snapshot)); return copy(snapshot);
  };
  store.recordPracticeAttempt = async (id, key, attempt) => {
    calls.practice.push({ id, key, attempt: copy(attempt) });
    const saved = copy(app.__test.applyPracticeAttempt(statistics.get(id) || {}, key, attempt)); statistics.set(id, saved); return saved;
  };
  store.remove = async id => { calls.remove.push(id); banks.delete(id); sessions.delete(id); statistics.delete(id); };
  store.clear = async () => { calls.clear++; banks.clear(); sessions.clear(); statistics.clear(); };
  store.exportBundle = async () => { throw new Error('pending export must not read the unavailable database'); };
  for (const callback of mounted) await callback();
  app.pageHeading.value = new Element('H1'); app.quizCore.value = new Element('ARTICLE');
  async function settle() { notify(); for (let i = 0; i < 16; i++) await Promise.resolve(); notify(); }
  await settle();
  return { app, calls, banks, statistics, sessions, faults, confirmations, downloads, settle,
    confirm(value) { confirmation = value; },
    async downloadedJSON() { assert.ok(downloads.length, 'a JSON download must be created'); return JSON.parse(await downloads.at(-1).blob.text()); },
    dispose() { timers.clear(); } };
}

function assertBlocked(app, count = 2) {
  assert.equal(app.phase.value, 'upload', 'unsaved imports must not automatically enter quiz');
  assert.equal(app.bankQuestions.value.length, count, 'already parsed questions must stay in memory');
  assert.ok(app.pendingBankSave.value, 'failed initial save must expose a recoverable pending draft');
  assert.equal(app.currentBankId.value, ''); assert.equal(app.__test.sessionItems.value.length, 0);
  assert.equal(app.correctCount.value + app.wrongCount.value, 0); assert.equal(app.autoNextSeconds.value, 0);
  assert.match(app.historyError.value, /未保存|保存失败|无法保存|保存空间/);
  assert.equal(app.importError.value, '', 'storage failure must not masquerade as a parser/import-format error');
  assert.equal(app.isImporting.value, false); assert.equal(app.isHistoryBusy.value, false);
}
let passed = 0, failed = 0;
async function test(name, callback) {
  const fixtures = [], create = async () => { const h = await harness(); fixtures.push(h); return h; };
  try { await callback(create); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  finally { fixtures.forEach(h => h.dispose()); }
}

async function run() {
  await test('initial quota failure retains parsed draft on upload page without starting or scoring', async create => {
    const h = await create(); h.faults.save = quota(); await h.app.importFiles([file()]); await h.settle();
    assertBlocked(h.app); assert.equal(h.calls.parse.length, 1); assert.equal(h.banks.size, 0);
    h.app.chooseOption('A'); h.app.submitCurrentAnswer();
    assert.equal(h.app.correctCount.value + h.app.wrongCount.value, 0, 'unconfirmed draft cannot be scored through answer actions');
    assert.ok(!/已保存到本机|保存成功/.test(h.app.historyStatus.value));
  });
  await test('existing-bank lookup rejection is a recoverable save failure, not a parser failure', async create => {
    const h = await create(); h.faults.get = new Error('fixture database unavailable'); await h.app.importFiles([file()]);
    assertBlocked(h.app); assert.equal(h.calls.parse.length, 1); assert.equal(h.calls.save.length, 0);
    assert.equal(await h.app.saveCurrentBankToHistory([{ name: 'fixture.docx', questionCount: 2 }]), false);
  });
  await test('successful retry persists the same parsed bank once and starts its first question without reparsing', async create => {
    const h = await create(), selectedFile = file(); h.faults.save = quota(); await h.app.importFiles([selectedFile]); const before = copy(h.app.bankQuestions.value);
    selectedFile.name = 'changed-after-selection.docx';
    h.faults.save = null; assert.equal(await h.app.retryBankSave(), true); await h.settle();
    assert.equal(h.calls.parse.length, 1); assert.equal(h.banks.size, 1); assert.ok(h.app.currentBankId.value);
    assert.equal(h.app.pendingBankSave.value, null); assert.equal(h.app.phase.value, 'quiz');
    assert.equal(h.app.currentIndex.value, 0); assert.equal(h.app.currentQuestion.value.stem, before[0].stem);
    assert.equal(h.app.currentAnswer.value.submitted, false); same(h.app.bankQuestions.value, before);
    assert.equal(h.app.historyEntries.value.length, 1); assert.equal(h.app.historyEntries.value[0].questionCount, 2);
    same([...h.banks.values()][0].files, [{ name: 'fixture.docx', questionCount: 2 }], 'retry must use captured metadata, not a mutable File reference');
    assert.equal(h.app.temporaryPractice.value, false); assert.equal(h.app.correctCount.value + h.app.wrongCount.value, 0);
  });
  await test('repeated failed retry returns false and preserves exact draft and report', async create => {
    const h = await create(); h.faults.save = quota(); await h.app.importFiles([file()]);
    const before = copy({ questions: h.app.bankQuestions.value, report: h.app.importReport.value, title: h.app.fileName.value });
    assert.equal(await h.app.retryBankSave(), false); assert.equal(await h.app.retryBankSave(), false);
    assertBlocked(h.app); assert.equal(h.calls.parse.length, 1); assert.equal(h.banks.size, 0);
    same({ questions: h.app.bankQuestions.value, report: h.app.importReport.value, title: h.app.fileName.value }, before);
  });
  await test('committed bank survives history-index read failure and repeated import cannot duplicate it', async create => {
    const h = await create(); h.faults.list = new Error('fixture history index unavailable');
    await h.app.importFiles([file()]); await h.settle();
    assert.equal(h.banks.size, 1); assert.equal(h.app.phase.value, 'quiz'); assert.ok(h.app.currentBankId.value);
    assert.equal(h.app.pendingBankSave.value, null); assert.match(h.app.historyReadError.value, /读取|index unavailable/);
    const id = h.app.currentBankId.value, writes = h.calls.save.length;
    h.faults.list = null; await h.app.importFiles([file()]); await h.settle();
    assert.equal(h.banks.size, 1); assert.equal(h.app.currentBankId.value, id); assert.equal(h.calls.save.length, writes);
    assert.equal(h.app.historyEntries.value.length, 1);
  });
  await test('temporary practice requires explicit consent and makes inability to save progress visible', async create => {
    const h = await create(); h.faults.save = quota(); await h.app.importFiles([file()]);
    h.confirm(false); assert.equal(await h.app.continueTemporaryPractice(), false); assertBlocked(h.app);
    h.confirm(true); assert.equal(await h.app.continueTemporaryPractice(), true); await h.settle();
    assert.equal(h.app.phase.value, 'quiz'); assert.equal(h.app.temporaryPractice.value, true); assert.equal(h.app.currentBankId.value, '');
    assert.ok(h.confirmations.some(message => /未保存|临时/.test(message) && /刷新|关闭|丢失|进度/.test(message)));
    assert.equal(await h.app.saveSessionNow(), false); assert.equal(h.sessions.size, 0); assert.equal(h.banks.size, 0);
    assert.ok(!/本轮已保存|题库已保存/.test(h.app.sessionSaveStatus.value));
    assert.equal(h.calls.parse.length, 1); assert.equal(h.app.correctCount.value + h.app.wrongCount.value, 0);
  });
  await test('pending bank export works without storage and is a valid bank-only portable JSON', async create => {
    const h = await create(); h.faults.get = new Error('fixture IDB unavailable'); await h.app.importFiles([file()]);
    const bundle = await h.app.exportPendingBank(); assert.ok(bundle); const verified = h.app.__test.validateQuizBackup(bundle);
    assert.equal(verified.format, 'document-quiz-backup'); assert.equal(verified.kind, 'bank'); assert.equal(verified.banks.length, 1);
    assert.equal(verified.banks[0].questions.length, 2); assert.ok(verified.banks[0].id);
    assert.ok(!Object.hasOwn(verified, 'sessions')); assert.ok(!Object.hasOwn(verified, 'practice'));
    same(await h.downloadedJSON(), verified); assert.match(h.downloads.at(-1).filename, /题库包/);
    assertBlocked(h.app); assert.equal(h.calls.parse.length, 1);
  });
  await test('temporary-practice export cannot falsely include personal attempts as a learning backup', async create => {
    const h = await create(); h.faults.save = quota(); await h.app.importFiles([file()]);
    await h.app.continueTemporaryPractice(); h.app.chooseOption('A');
    assert.equal(h.app.currentAnswer.value.submitted, true); const bundle = await h.app.exportPendingBank();
    assert.equal(bundle.kind, 'bank'); assert.ok(!Object.hasOwn(bundle, 'sessions')); assert.ok(!Object.hasOwn(bundle, 'practice'));
    assert.ok(bundle.banks[0].questions.every(question => !Object.hasOwn(question, 'answer') && !Object.hasOwn(question, 'manualReview')));
    assert.equal(h.banks.size, 0); assert.equal(h.sessions.size, 0);
  });
  await test('cancel pending draft requires confirmation and leaves saved history untouched', async create => {
    const h = await create(); h.banks.set('keep', { schemaVersion: 1, id: 'keep', title: '已有题库', files: [{ name: 'old.docx', questionCount: 1 }],
      questions: copy(questions(2)), report: report(), createdAt: 1, importedAt: 1 });
    h.faults.save = quota(); await h.app.importFiles([file()]); const before = copy(h.app.bankQuestions.value);
    h.confirm(false); assert.equal(await h.app.cancelPendingBankSave(), false); same(h.app.bankQuestions.value, before);
    h.confirm(true); assert.equal(await h.app.cancelPendingBankSave(), true); await h.settle();
    assert.equal(h.app.pendingBankSave.value, null); assert.equal(h.app.bankQuestions.value.length, 0); assert.equal(h.app.phase.value, 'upload');
    assert.equal(h.app.temporaryPractice.value, false); assert.equal(h.banks.size, 1); assert.ok(h.banks.has('keep'));
  });
  await test('replacing an unsaved import asks first, cancellation does not reparse or erase it', async create => {
    const h = await create(); h.faults.save = quota(); await h.app.importFiles([file('first.docx', 1)]);
    const before = copy(h.app.bankQuestions.value); h.confirm(false);
    await h.app.importFiles([file('second.docx', 2)]); same(h.app.bankQuestions.value, before); assert.equal(h.calls.parse.length, 1);
    h.confirm(true); h.faults.save = null; await h.app.importFiles([file('second.docx', 2)]); await h.settle();
    assert.equal(h.calls.parse.length, 2); assert.equal(h.app.pendingBankSave.value, null); assert.equal(h.app.bankQuestions.value.length, 1);
    assert.equal(h.app.fileName.value, 'second.docx'); assert.equal(h.app.phase.value, 'quiz'); assert.equal(h.app.temporaryPractice.value, false);
  });
  await test('multi-file partial parsing success retains complete report and source metadata across retry', async create => {
    const h = await create(); h.faults.save = quota();
    await h.app.importFiles([file('good.docx', 1), file('bad.docx', 9), file('more.docx', 2)]); assertBlocked(h.app, 3);
    assert.equal(h.app.importReport.value.failedFiles.length, 1); assert.equal(h.app.importReport.value.failedFiles[0].name, 'bad.docx');
    const before = copy(h.app.bankQuestions.value), beforeReport = copy(h.app.importReport.value); h.faults.save = null;
    assert.equal(await h.app.retryBankSave(), true); same(h.app.bankQuestions.value, before); same(h.app.importReport.value, beforeReport);
    assert.equal(h.calls.parse.length, 3); const saved = [...h.banks.values()][0];
    same(saved.files, [{ name: 'good.docx', questionCount: 2 }, { name: 'more.docx', questionCount: 1 }]);
    assert.equal(h.app.phase.value, 'quiz'); assert.equal(h.app.currentQuestion.value.sourceFile, 'good.docx');
  });
  await test('real parse failure is still classified separately and never exposes a fake pending bank', async create => {
    const h = await create(); await h.app.importFiles([file('corrupt.docx', 9)]);
    assert.equal(h.app.phase.value, 'upload'); assert.equal(h.app.pendingBankSave.value, null);
    assert.match(h.app.importError.value, /损坏文档/); assert.equal(h.calls.save.length, 0); assert.equal(h.banks.size, 0);
  });
  for (const destination of ['quiz', 'result']) {
    await test(`temporary ${destination}: cancelled home return preserves answers; confirmed return clears only unsaved memory`, async create => {
      const h = await create(), { app } = h;
      await app.importFiles([file('previously-saved.docx', 1)]);
      const savedBankId = app.currentBankId.value;
      assert.ok(savedBankId); assert.equal(await app.pauseSession(), true);
      assert.equal(app.phase.value, 'upload'); assert.ok(h.sessions.has(savedBankId));
      const persisted = copy({ banks: [...h.banks], sessions: [...h.sessions], statistics: [...h.statistics] });
      h.faults.save = quota();
      await app.importFiles([file('unsaved-temporary.docx', destination === 'result' ? 2 : 1)]);
      assert.equal(await app.continueTemporaryPractice(), true);
      if (destination === 'result') {
        assert.equal(app.sessionTotal.value, 1); app.chooseOption('B'); app.goNext();
      } else app.chooseOption('B');
      await h.settle();
      assert.equal(app.phase.value, destination); assert.equal(app.temporaryPractice.value, true);
      assert.equal(h.calls.practice.length, 0, 'temporary answers must never be written against the previous saved bank');
      const unsaved = copy({ pending: app.pendingBankSave.value, questions: app.bankQuestions.value,
        answers: app.__test.answers.value, items: app.__test.sessionItems.value, statistics: app.bankStatistics.value,
        currentIndex: app.currentIndex.value, correct: app.correctCount.value, wrong: app.wrongCount.value });
      const writes = { banks: h.calls.save.length, sessions: h.calls.sessions.length, practice: h.calls.practice.length };
      h.confirm(false); assert.equal(await app.returnHome(), false); await h.settle();
      assert.equal(app.phase.value, destination); assert.equal(app.temporaryPractice.value, true);
      same({ pending: app.pendingBankSave.value, questions: app.bankQuestions.value,
        answers: app.__test.answers.value, items: app.__test.sessionItems.value, statistics: app.bankStatistics.value,
        currentIndex: app.currentIndex.value, correct: app.correctCount.value, wrong: app.wrongCount.value }, unsaved);
      h.confirm(true); assert.equal(await app.returnHome(), true); await h.settle();
      assert.equal(app.phase.value, 'upload'); assert.equal(app.pendingBankSave.value, null); assert.equal(app.temporaryPractice.value, false);
      assert.equal(app.currentBankId.value, ''); assert.equal(app.bankQuestions.value.length, 0);
      assert.equal(app.__test.sessionItems.value.length, 0); same(app.__test.answers.value, {});
      assert.equal(app.__test.endedAt.value, null);
      assert.equal(h.calls.remove.length, 0); assert.equal(h.calls.clear, 0);
      same({ banks: h.calls.save.length, sessions: h.calls.sessions.length, practice: h.calls.practice.length }, writes,
        'returning home must not write a fake saved bank, session or attempt');
      same({ banks: [...h.banks], sessions: [...h.sessions], statistics: [...h.statistics] }, persisted,
        'the previously paused saved bank and its session must remain byte-identical');
      assert.equal(app.historyEntries.value.length, 1); assert.equal(app.historyEntries.value[0].id, savedBankId);
      assert.ok(app.savedSessions.value[savedBankId], 'the prior saved round remains available for continuation');
    });
  }
  console.log(`\nImport/history reliability: ${passed} passed, ${failed} failed.`); if (failed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
