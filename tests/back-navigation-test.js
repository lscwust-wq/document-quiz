/*
 * Independent application contracts for explicit back/home navigation.
 * Runs the app with Vue mocks and fixture-only IndexedDB: no real browser,
 * user database, or network is opened.
 * Run: FAKE_INDEXEDDB_PATH=/path/to/fake-indexeddb node work/back-navigation-test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { IDBFactory } = require(process.env.FAKE_INDEXEDDB_PATH
  || 'fake-indexeddb');

const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const template = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(source, '应用脚本必须存在');
const databaseName = source.match(/const\s+databaseName\s*=\s*['"]([^'"]+)['"]\s*;/)?.[1];
assert.ok(databaseName, '待测应用必须声明题库数据库名称');
const boundary = source.lastIndexOf('\n          return {\n');
assert.ok(boundary > source.indexOf('createApp({'), '必须找到 setup 返回边界');
const exposedSource = source.slice(0, boundary) + source.slice(boundary).replace('\n          return {\n',
  '\n          return { __test: { historyStore, sessionItems, answers, startedAt, endedAt, clockNow, elapsedBaseMs, everRevealed, revealedAnswerInstances, originalQuestionIds, editorReturnPhase, auxiliaryReturnPhase, pendingBackup, makeSessionSnapshot, startSession },\n');
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(copy(actual), copy(expected), message);
const templateIds = new Set([...template.matchAll(/(?:\s|<)id="([^"]+)"/g)].map((match) => match[1]));
const choice = (id, type = 'single', correctKeys = ['A']) => ({
  id, type, stem: `${id} 返回测试题干`, correctKeys,
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }],
  explanation: '仅用于返回回归的解析', sourceFile: 'fixture.docx', sourceSection: '测试章节'
});
const fill = (id) => ({ id, type: 'fill', stem: `${id}（____）`, options: [], correctKeys: [],
  blankAnswers: [['甲']], explanation: '填空返回回归', sourceFile: 'fixture.docx' });

async function createHarness({ factory = new IDBFactory(), initialNow = 1700000000000 } = {}) {
  const mounted = [], watchers = [], confirmations = [], uiCalls = [];
  const listeners = new Map(), intervals = new Map(), elements = new Map(), timeouts = new Set();
  let now = initialNow, intervalId = 0, confirmation = true;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Element {
    constructor(id = '', tagName = 'DIV') { this.id = id; this.tagName = tagName; this.isContentEditable = false; this.isConnected = true; }
    focus(options) { uiCalls.push({ kind: 'focus', id: this.id, options: copy(options) }); }
    scrollIntoView(options) { uiCalls.push({ kind: 'scroll', id: this.id, options: copy(options) }); }
    appendChild() {}
    remove() {}
    click() {}
    setAttribute(name, value) { this[name] = value; }
  }
  function element(id, tag = 'DIV') {
    if (!elements.has(id)) elements.set(id, new Element(id, tag));
    return elements.get(id);
  }
  function schedule(callback, delay = 0) {
    const id = setTimeout(() => { timeouts.delete(id); callback(); }, delay);
    timeouts.add(id); return id;
  }
  function unschedule(id) { clearTimeout(id); timeouts.delete(id); }
  function getElementById(id) {
    if (templateIds.has(id)) return element(id);
    const row = /^manage-question-(\d+)$/.exec(id);
    return row && context.app?.visibleManageEntries.value.some((entry) => entry.number === Number(row[1]))
      ? element(id, 'BUTTON') : null;
  }
  const resolve = (value) => Array.isArray(value) ? value.map(resolve) : typeof value === 'function' ? value() : value?.value;
  const context = {
    console, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder, DOMException, Error, structuredClone, Blob,
    Date: Clock, HTMLElement: Element, setTimeout: schedule, clearTimeout: unschedule,
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL() {} },
    document: { hidden: false, getElementById, createElement: (tag) => new Element('', tag.toUpperCase()), body: element('body', 'BODY') },
    window: {
      indexedDB: factory, crypto: webcrypto, Blob,
      matchMedia: () => ({ matches: true }),
      confirm(message) { confirmations.push(message); return confirmation; },
      scrollTo(options) { uiCalls.push({ kind: 'windowScroll', options: copy(options) }); },
      setTimeout: schedule, clearTimeout: unschedule,
      setInterval(callback) { intervals.set(++intervalId, callback); return intervalId; },
      clearInterval(id) { intervals.delete(id); },
      addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); },
      removeEventListener(name, callback) { listeners.get(name)?.delete(callback); }
    },
    fetch() { throw new Error('返回回归禁止网络请求'); }
  };
  context.Vue = {
    ref: (value) => ({ value }), computed: (getter) => ({ get value() { return getter(); } }),
    onMounted: (callback) => mounted.push(callback), onBeforeUnmount() {},
    nextTick: (callback) => Promise.resolve().then(callback),
    watch(watched, callback, options = {}) {
      const record = { watched, callback, previous: JSON.stringify(resolve(watched)) }; watchers.push(record);
      if (options.immediate) callback(resolve(watched), undefined);
      return () => {};
    },
    createApp: (definition) => ({ mount() { context.app = definition.setup(); } })
  };
  vm.createContext(context); vm.runInContext(exposedSource, context, { filename: htmlPath });
  for (const callback of mounted) await callback();
  const app = context.app;
  if (app.loadHistory) await app.loadHistory();
  app.pageHeading.value = element('question-title', 'H2');
  app.quizCore.value = element('quiz-core', 'ARTICLE');
  return {
    app, factory, uiCalls, confirmations,
    confirm(value) { confirmation = value; }, clearUI() { uiCalls.length = 0; },
    tick(seconds) { now += seconds * 1000; for (const callback of intervals.values()) callback(); },
    async settle() {
      for (const watcher of watchers) {
        const next = JSON.stringify(resolve(watcher.watched));
        if (next !== watcher.previous) { const previous = watcher.previous; watcher.previous = next; await watcher.callback(resolve(watcher.watched), JSON.parse(previous || 'null')); }
      }
      await Promise.resolve(); await Promise.resolve();
    },
    dispose() { for (const id of timeouts) clearTimeout(id); timeouts.clear(); intervals.clear(); }
  };
}

async function fixture(questions) {
  const harness = await createHarness();
  const { app } = harness;
  app.bankQuestions.value = copy(questions); app.fileName.value = '返回回归题库';
  app.importReport.value = { sourceName: '测试', fileCount: 1, skipped: [], notices: [], failedFiles: [] };
  await app.saveCurrentBankToHistory([{ name: 'fixture.docx', questionCount: questions.length }]);
  assert.equal(app.historyError.value, ''); assert.ok(app.currentBankId.value);
  app.restartFullBank(); await harness.settle();
  return harness;
}
function roundState(app) {
  return copy({ items: app.__test.sessionItems.value, answers: app.__test.answers.value,
    currentIndex: app.currentIndex.value, originals: app.__test.originalQuestionIds.value,
    stats: app.bankStatistics.value, correct: app.correctCount.value, wrong: app.wrongCount.value,
    independent: app.independentCorrect.value, reviews: app.pendingReviewCount.value,
    everRevealed: app.__test.everRevealed.value, revealed: app.__test.revealedAnswerInstances.value });
}
async function schema(factory) {
  const request = factory.open(databaseName);
  const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    const stores = [...db.objectStoreNames], transaction = db.transaction(stores, 'readonly');
    return { version: db.version, stores: stores.map((name) => ({ name, keyPath: transaction.objectStore(name).keyPath })) };
  } finally { db.close(); }
}
function assertFocused(harness, id) {
  const focus = harness.uiCalls.find((call) => call.kind === 'focus' && call.id === id);
  assert.ok(focus, `应将焦点还给 ${id}`); same(focus.options, { preventScroll: true });
}

let passed = 0, failed = 0;
async function test(name, callback) {
  try { await callback(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}`); console.error(error); }
}

async function run() {
  await test('非首页具有显式一致返回入口，答题页保留紧凑的保存返回按钮', async () => {
    const navigation = template.match(/<nav\b[^>]*id="page-back-navigation"[^>]*>[\s\S]*?<\/nav>/)?.[0]
      || template.match(/<div\b[^>]*id="page-back-navigation"[^>]*>[\s\S]*?<\/div>/)?.[0];
    assert.ok(navigation, '非答题页应有固定返回导航');
    assert.match(navigation, /@click="navigateBack"/);
    assert.match(navigation, /navigationBackLabel/);
    assert.match(navigation, /isNavigatingBack/);
    const quizStart = template.indexOf('key="quiz"'), resultStart = template.indexOf('key="result"');
    const quiz = template.slice(quizStart, resultStart);
    assert.match(quiz, /@click="navigateBack"[^>]*:?aria-label="[^"]*返回首页[^"]*保存/);
    assert.match(quiz, /@click="navigateBack"[^>]*>[\s\S]*?navigationBackLabel[\s\S]*?<\/button>/);
    assert.doesNotMatch(quiz, /@click="pauseSession"/);
    assert.doesNotMatch(template, /@click="phase === 'upload' \? null : requestNewBank\(\)"/,
      'Logo 也必须使用安全首页导航，不能绕过草稿和保存失败保护');
    assert.doesNotMatch(template, /@click\s*=\s*["']\s*showAnswers\b/,
      '返回入口不应恢复查看全部答案入口');
  });

  await test('答题返回保存未提交草稿，不判题、不追加复现，暂停后可准确恢复', async () => {
    const first = await fixture([choice('s1'), fill('f2'), choice('m3', 'multiple', ['A', 'C'])]);
    let second;
    try {
      const { app } = first;
      app.chooseOption('B'); app.goNext(); app.setBlankValue(0, '仍未提交的填空');
      await app.flushPracticeStatistics();
      first.tick(17); app.quizMoreOpen.value = true; app.showImportReport.value = true;
      const before = roundState(app), bankId = app.currentBankId.value;
      assert.ok(before.reviews > 0, 'fixture 应保留答错后原有复现队列');
      await app.navigateBack(); await first.settle();
      assert.equal(app.phase.value, 'upload'); same(roundState(app), before);
      assert.equal(app.quizMoreOpen.value, false); assert.equal(app.showImportReport.value, false);
      assert.equal(app.formattedElapsed.value, '00:17'); first.tick(500);
      assert.equal(app.formattedElapsed.value, '00:17', '首页暂停期间不计入用时');
      const snapshot = await app.__test.historyStore.loadSession(bankId);
      same(snapshot.sessionItems, before.items); same(snapshot.answers, before.answers);
      assert.equal(snapshot.currentIndex, before.currentIndex); assert.equal(snapshot.elapsedMs, 17000);
      first.dispose();
      second = await createHarness({ factory: first.factory, initialNow: 1700001000000 });
      assert.equal(await second.app.resumeSavedSession(bankId), true); await second.settle();
      same(roundState(second.app), before); same(second.app.currentAnswer.value.blankValues, ['仍未提交的填空']);
      assert.equal(second.app.currentAnswer.value.submitted, false);
      assert.equal(second.app.formattedElapsed.value, '00:17'); second.tick(3);
      assert.equal(second.app.formattedElapsed.value, '00:20');
    } finally { first.dispose(); second?.dispose(); }
  });

  await test('多选返回只保存选择草稿，不自动提交或计分', async () => {
    const harness = await fixture([choice('m1', 'multiple', ['A', 'C'])]);
    try {
      const { app } = harness; app.chooseOption('C');
      const before = roundState(app), bankId = app.currentBankId.value;
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'upload'); same(roundState(app), before);
      assert.equal(app.currentAnswer.value.submitted, false);
      assert.equal(app.getQuestionStatistics('m1').attemptCount, 0);
      same((await app.__test.historyStore.loadSession(bankId)).answers, before.answers);
    } finally { harness.dispose(); }
  });

  await test('答题返回保存失败停留原题，保留草稿及运行计时，重试才回首页', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; app.setBlankValue(0, '不应丢失的草稿'); harness.tick(11);
      const store = app.__test.historyStore, originalSave = store.saveSession, before = roundState(app);
      store.saveSession = async () => { throw new Error('回归注入的配额不足'); };
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before);
      assert.match(app.sessionSaveError.value, /配额不足/);
      assert.equal(app.isNavigatingBack.value, false); harness.tick(4);
      assert.equal(app.formattedElapsed.value, '00:15');
      store.saveSession = originalSave;
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'upload'); same(roundState(app), before);
      assert.equal(app.sessionSaveError.value, '');
    } finally { harness.dispose(); }
  });

  await test('编辑返回先确认脏草稿，拒绝保留，接受回相同题目详情并正确聚焦', async () => {
    const harness = await fixture([fill('f1'), choice('s2')]);
    try {
      const { app } = harness; app.setBlankValue(0, '作答草稿');
      await app.openCurrentQuestionReview(); app.editQuestion(app.managedQuestion.value); await harness.settle();
      app.editor.value.stem = '尚未保存的题干'; app.editor.value.note = '尚未保存的笔记';
      const draft = copy(app.editor.value), before = roundState(app), bank = copy(app.bankQuestions.value);
      assert.match(app.navigationBackLabel.value, /返回.*(题目|详情)/);
      harness.confirm(false); await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); same(app.editor.value, draft); same(app.bankQuestions.value, bank);
      assert.equal(harness.confirmations.length, 1); assert.match(harness.confirmations[0], /未保存|丢失|放弃/);
      harness.confirm(true); harness.clearUI(); await app.navigateBack(); await harness.settle();
      assert.equal(app.editor.value, null); assert.equal(app.managedQuestion.value.id, 'f1');
      assertFocused(harness, 'managed-question-title'); same(roundState(app), before); same(app.bankQuestions.value, bank);
      assert.equal(harness.confirmations.length, 2);
    } finally { harness.dispose(); }
  });

  await test('未修改编辑返回无需确认；新建题目返回原题库列表', async () => {
    const harness = await fixture([choice('s1')]);
    try {
      const { app } = harness; await app.openCurrentQuestionReview(); app.editQuestion(app.managedQuestion.value);
      await app.navigateBack(); await harness.settle();
      assert.equal(app.editor.value, null); assert.equal(app.managedQuestion.value.id, 's1');
      assert.equal(harness.confirmations.length, 0);
      await app.navigateBack(); await harness.settle();
      app.editQuestion(); assert.equal(app.editor.value.id, '');
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); assert.equal(app.editor.value, null); assert.equal(app.managedQuestion.value, null);
      assert.equal(harness.confirmations.length, 0);
    } finally { harness.dispose(); }
  });

  await test('只读详情返回列表，再返回原练习，状态、原题位置和计时保持', async () => {
    const questions = Array.from({ length: 14 }, (_, index) => index === 12 ? fill('f13') : choice(`s${index + 1}`));
    const harness = await fixture(questions);
    try {
      const { app } = harness; app.__test.startSession(['f13', 's2'], 'all'); app.setBlankValue(0, '原题草稿');
      harness.tick(9); const before = roundState(app);
      await app.openCurrentQuestionReview(); await harness.settle();
      assert.match(app.navigationBackLabel.value, /返回.*(题库|列表)/);
      harness.tick(200); assert.equal(app.formattedElapsed.value, '00:09');
      harness.clearUI(); await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); assert.equal(app.managedQuestion.value, null);
      assert.ok(app.visibleManageEntries.value.some((entry) => entry.number === 13));
      assertFocused(harness, 'manage-question-13'); assert.match(app.navigationBackLabel.value, /返回.*练习/);
      harness.clearUI(); await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'quiz'); assert.equal(app.currentQuestion.value.id, 'f13');
      assertFocused(harness, 'question-title'); same(roundState(app), before);
      harness.tick(3); assert.equal(app.formattedElapsed.value, '00:12');
      assert.equal(harness.confirmations.length, 0);
    } finally { harness.dispose(); }
  });

  await test('只读详情的未保存个人标注受返回和Logo首页路径共同保护', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; await app.openCurrentQuestionReview();
      app.personalNoteDraft.value = '尚未保存的个人笔记'; app.personalFavoriteDraft.value = true;
      const bank = copy(app.bankQuestions.value), before = roundState(app);
      harness.confirm(false); await app.navigateBack(); await harness.settle();
      assert.equal(app.managedQuestion.value.id, 'f1'); assert.equal(app.personalNoteDraft.value, '尚未保存的个人笔记');
      await app.returnHome(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); assert.equal(app.managedQuestion.value.id, 'f1');
      assert.equal(app.personalFavoriteDraft.value, true); assert.equal(harness.confirmations.length, 2);
      same(app.bankQuestions.value, bank); same(roundState(app), before);
      harness.confirm(true); await app.returnHome(); await harness.settle();
      assert.equal(app.phase.value, 'upload'); same(app.bankQuestions.value, bank); same(roundState(app), before);
      assert.equal((await app.__test.historyStore.get(app.currentBankId.value)).questions[0].note || '', '');
    } finally { harness.dispose(); }
  });

  await test('管理页返回首页保存失败保留编辑草稿和暂停计时，旧换库入口同样受保护', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; app.setBlankValue(0, '练习草稿'); harness.tick(5);
      await app.openCurrentQuestionReview(); app.editQuestion(app.managedQuestion.value);
      app.editor.value.stem = '等待保存的编辑题干'; app.editor.value.note = '等待保存的编辑笔记';
      const draft = copy(app.editor.value), before = roundState(app), store = app.__test.historyStore;
      const originalSave = store.saveSession;
      store.saveSession = async () => { throw new Error('管理页断点保存失败'); };
      await app.returnHome(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); same(app.editor.value, draft); same(roundState(app), before);
      assert.equal(app.managedQuestion.value.id, 'f1'); assert.match(app.sessionSaveError.value, /保存失败/);
      assert.equal(app.formattedElapsed.value, '00:05'); harness.tick(60);
      assert.equal(app.formattedElapsed.value, '00:05', '保存失败不能把管理页原本暂停的计时重启');
      assert.equal(app.isNavigatingBack.value, false);
      harness.confirm(false); await app.requestNewBank(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); same(app.editor.value, draft); same(roundState(app), before);
      store.saveSession = originalSave; harness.confirm(true);
      await app.returnHome(); await harness.settle(); assert.equal(app.phase.value, 'upload');
      same(roundState(app), before); assert.equal(app.editor.value, null);
    } finally { harness.dispose(); }
  });

  await test('错题与答案辅助页返回来源练习或结算，不判题或重建复现队列', async () => {
    const harness = await fixture([choice('s1'), fill('f2')]);
    try {
      const { app } = harness; app.chooseOption('B'); app.goNext(); app.setBlankValue(0, '当前未提交草稿');
      const before = roundState(app); harness.tick(5);
      app.showWrongQuestions(); await harness.settle();
      assert.equal(app.phase.value, 'wrongs'); assert.match(app.navigationBackLabel.value, /返回.*练习/);
      harness.tick(7); await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before);
      assert.equal(app.formattedElapsed.value, '00:12', '辅助页沿用既有计时策略，返回不可重新启动计时');
      app.showAnswers(); await harness.settle(); await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before);
      app.endCurrentRound(); await harness.settle();
      assert.equal(app.phase.value, 'result');
      const completed = roundState(app), elapsed = app.formattedElapsed.value;
      app.showWrongQuestions(); await harness.settle(); harness.tick(20);
      assert.match(app.navigationBackLabel.value, /返回.*(结算|结果)/);
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'result'); same(roundState(app), completed); assert.equal(app.formattedElapsed.value, elapsed);
    } finally { harness.dispose(); }
  });

  await test('结算管理返回原结算，随后返回首页保留完整成绩与持久记录', async () => {
    const harness = await fixture([choice('s1')]);
    try {
      const { app } = harness; app.chooseOption('A'); app.goNext(); await harness.settle();
      assert.equal(app.phase.value, 'result'); await app.saveSessionNow(); await app.flushPracticeStatistics();
      const bankId = app.currentBankId.value, before = roundState(app), bank = copy(app.bankQuestions.value);
      const persisted = await app.__test.historyStore.loadPractice(bankId);
      await app.openManage(); await harness.settle();
      assert.match(app.navigationBackLabel.value, /返回.*(结算|结果)/);
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'result'); same(roundState(app), before);
      app.quizMoreOpen.value = true; app.showImportReport.value = true;
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'upload'); same(roundState(app), before); same(app.bankQuestions.value, bank);
      assert.equal(app.currentBankId.value, bankId);
      same(await app.__test.historyStore.loadPractice(bankId), persisted);
      const snapshot = await app.__test.historyStore.loadSession(bankId);
      assert.ok(snapshot.endedAt); same(snapshot.answers, before.answers); same(snapshot.sessionItems, before.items);
      assert.equal(app.quizMoreOpen.value, false); assert.equal(app.showImportReport.value, false);
      assert.equal(harness.confirmations.length, 0);
    } finally { harness.dispose(); }
  });

  await test('结算保存失败仍可看到成绩并重试，不能直接清空或离开', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness, store = app.__test.historyStore, originalSave = store.saveSession;
      app.setBlankValue(0, '甲'); app.submitCurrentAnswer(); await app.flushPracticeStatistics();
      store.saveSession = async () => { throw new Error('完成断点写入失败'); };
      app.goNext(); await harness.settle(); assert.equal(app.phase.value, 'result');
      const before = roundState(app), bankId = app.currentBankId.value;
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'result'); same(roundState(app), before); assert.equal(app.currentBankId.value, bankId);
      assert.match(app.sessionSaveError.value, /写入失败/); assert.equal(app.isNavigatingBack.value, false);
      store.saveSession = originalSave;
      await app.navigateBack(); await harness.settle();
      assert.equal(app.phase.value, 'upload'); same(roundState(app), before);
      assert.ok((await store.loadSession(bankId)).endedAt);
    } finally { harness.dispose(); }
  });

  await test('待恢复面板优先取消且不写库，第二次返回才执行页面导航', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; app.setBlankValue(0, '保留作答');
      const before = roundState(app), store = app.__test.historyStore;
      await app.saveSessionNow(); const saved = await store.loadSession(app.currentBankId.value);
      app.pendingBackup.value = { kind: 'learning', banks: [{ title: '未确认的备份', questions: [] }] };
      app.backupStatus.value = '等待恢复确认';
      assert.match(app.navigationBackLabel.value, /取消|恢复/);
      await app.navigateBack(); await harness.settle();
      assert.equal(app.pendingBackup.value, null); assert.equal(app.backupStatus.value, '');
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before);
      same(await store.loadSession(app.currentBankId.value), saved);
      assert.equal(harness.confirmations.length, 0, '取消待读备份不应触发恢复覆盖确认');
      await app.navigateBack(); await harness.settle(); assert.equal(app.phase.value, 'upload');
    } finally { harness.dispose(); }
  });

  await test('导航期间重复点击只保存一次，导入和历史写入期间不能切页', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; app.setBlankValue(0, '导航互斥草稿'); await app.saveSessionNow();
      const before = roundState(app);
      app.isImporting.value = true; await app.navigateBack();
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before); app.isImporting.value = false;
      app.isHistoryBusy.value = true; await app.navigateBack();
      assert.equal(app.phase.value, 'quiz'); same(roundState(app), before); app.isHistoryBusy.value = false;
      const store = app.__test.historyStore, originalSave = store.saveSession;
      let release, saves = 0;
      const gate = new Promise((resolve) => { release = resolve; });
      store.saveSession = async (...args) => { saves += 1; await gate; return originalSave(...args); };
      const first = app.navigateBack();
      for (let index = 0; index < 20 && saves === 0; index += 1) await Promise.resolve();
      assert.equal(app.isNavigatingBack.value, true);
      const second = app.navigateBack();
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
      const savesBeforeRelease = saves;
      release(); await Promise.all([first, second]); await harness.settle();
      assert.equal(savesBeforeRelease, 1); assert.equal(saves, 1);
      assert.equal(app.phase.value, 'upload'); assert.equal(app.isNavigatingBack.value, false); same(roundState(app), before);
    } finally { harness.dispose(); }
  });

  await test('各层返回不改变题库结构或数据库版本，不增加用户记录类型', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness, before = await schema(harness.factory), bank = copy(app.bankQuestions.value);
      await app.openCurrentQuestionReview(); app.editQuestion(app.managedQuestion.value);
      await app.navigateBack(); await app.navigateBack(); await app.navigateBack(); await app.navigateBack();
      await harness.settle(); assert.equal(app.phase.value, 'upload'); same(app.bankQuestions.value, bank);
      same(await schema(harness.factory), before); assert.equal(before.version, 3);
      same(before.stores, [{ name: 'banks', keyPath: 'id' }, { name: 'metadata', keyPath: 'id' },
        { name: 'practice', keyPath: 'id' }, { name: 'sessions', keyPath: 'bankId' }]);
    } finally { harness.dispose(); }
  });

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
