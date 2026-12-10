/*
 * Independent contracts for the local preview's question-review/edit workflow.
 * Uses a Vue mock and fixture-only IndexedDB; no browser, user DB, or network.
 * Run: FAKE_INDEXEDDB_PATH=/path/to/fake-indexeddb node work/question-edit-ux-test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { webcrypto, createHash } = require('node:crypto');
const { IDBFactory } = require(process.env.FAKE_INDEXEDDB_PATH
  || 'fake-indexeddb');

const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const template = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(source, '本地预览应用脚本必须存在');
const boundary = source.lastIndexOf('\n          return {\n');
assert.ok(boundary > source.indexOf('createApp({'), '必须找到 setup 返回边界');
const exposedSource = source.slice(0, boundary) + source.slice(boundary).replace('\n          return {\n',
  '\n          return { __test: { historyStore, sessionItems, answers, startedAt, endedAt, elapsedBaseMs, everRevealed, revealedAnswerInstances, originalQuestionIds, makeSessionSnapshot, startSession },\n');
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(copy(actual), copy(expected), message);
const templateIds = new Set([...template.matchAll(/(?:\s|<)id="([^"]+)"/g)].map((match) => match[1]));
const choice = (id, type = 'single', correctKeys = ['A']) => ({
  id, type, stem: `${id} 测试题干`, correctKeys,
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }],
  explanation: '核对用解析', sourceFile: 'fixture.docx', sourceSection: '测试章节'
});
const fill = (id) => ({ id, type: 'fill', stem: `${id}（____）`, options: [], correctKeys: [],
  blankAnswers: [['甲', '甲方']], explanation: '填空核对解析', sourceFile: 'fixture.docx' });
const hasHandler = (handler) => new RegExp(`@click=["']${handler.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(template);

async function createHarness({ factory = new IDBFactory(), initialNow = 1700000000000 } = {}) {
  const mounted = [], beforeUnmount = [], watchers = [], uiCalls = [], confirmations = [];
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
    fetch() { throw new Error('题目纠错回归禁止网络请求'); }
  };
  context.Vue = {
    ref: (value) => ({ value }), computed: (getter) => ({ get value() { return getter(); } }),
    onMounted: (callback) => mounted.push(callback), onBeforeUnmount: (callback) => beforeUnmount.push(callback),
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
    app, factory, uiCalls, confirmations, element,
    confirm(value) { confirmation = value; }, clearUI() { uiCalls.length = 0; },
    tick(seconds) { now += seconds * 1000; for (const callback of intervals.values()) callback(); },
    async settle() {
      for (const watcher of watchers) {
        const next = JSON.stringify(resolve(watcher.watched));
        if (next !== watcher.previous) { const previous = watcher.previous; watcher.previous = next; await watcher.callback(resolve(watcher.watched), JSON.parse(previous || 'null')); }
      }
      await Promise.resolve(); await Promise.resolve();
    },
    async emit(name, event = {}) { for (const callback of listeners.get(name) || []) await callback(event); },
    dispose() { for (const id of timeouts) clearTimeout(id); timeouts.clear(); intervals.clear(); }
  };
}

async function fixture(questions) {
  const harness = await createHarness();
  const { app } = harness;
  app.bankQuestions.value = copy(questions); app.fileName.value = '纠错测试题库';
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
    independent: app.independentCorrect.value, reviews: app.pendingReviewCount.value });
}
async function schema(factory) {
  const databases = await factory.databases();
  const databaseName = source.match(/const\s+databaseName\s*=\s*['"]([^'"]+)['"]\s*;/)?.[1] || 'document-quiz-import-history';
  const request = factory.open(databaseName);
  const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    const stores = [...db.objectStoreNames];
    const transaction = db.transaction(stores, 'readonly');
    return { databases, version: db.version, stores: stores.map((name) => ({ name, keyPath: transaction.objectStore(name).keyPath })) };
  } finally { db.close(); }
}
function assertFocused(harness, id, message) {
  const focuses = harness.uiCalls.filter((call) => call.kind === 'focus');
  assert.ok(focuses.some((call) => call.id === id), message || `应将焦点还给 ${id}`);
  same(focuses.find((call) => call.id === id).options, { preventScroll: true });
}

let passed = 0, failed = 0;
async function test(name, callback) {
  try { await callback(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}`); console.error(error); }
}

async function run() {
  await test('更多中保留整库入口，并新增当前题直达入口', async () => {
    assert.ok(hasHandler('openCurrentQuestionReview'));
    assert.ok(hasHandler('openManage'));
    const start = template.indexOf('id="quiz-common-tools"'), end = template.indexOf('id="quiz-next-round"');
    const common = template.slice(start, end);
    const handlers = [...common.matchAll(/@click="([^"]+)"/g)].map((match) => match[1]);
    same(handlers, ['toggleQuestionFavorite()', 'openCurrentQuestionReview', 'openManage']);
    assert.doesNotMatch(template, /@click\s*=\s*["']\s*showAnswers\b/);
    assert.ok(hasHandler('reviewQuestion(entry.question)'), '整库列表先核对，再明确进入编辑');
    assert.ok(hasHandler('cancelQuestionEditor'));
    assert.ok(hasHandler('toggleManagedAnswer'));
    assert.ok(hasHandler('saveQuestionPersonalDetails'));
  });

  await test('只读详情与编辑表单都显示原题号和题型', async () => {
    const reader = template.match(/<h[1-6]\b[^>]*id="managed-question-title"[^>]*>[\s\S]*?<\/h[1-6]>/)?.[0];
    assert.ok(reader, '只读详情标题应有可返回的固定焦点目标');
    assert.match(reader, /managedQuestionNumber/); assert.match(reader, /questionTypeName\(managedQuestion\)/);
    const editor = template.slice(template.indexOf('id="local-question-editor"'), template.indexOf('<!-- 答题页'));
    assert.match(editor, /managedQuestionNumber/); assert.match(editor, /questionTypeName\(/);
    assert.match(template, /manage-question-/);
  });

  await test('当前题直达暂停计时，按题库原号选中，并保留完整练习状态', async () => {
    const questions = Array.from({ length: 14 }, (_, index) => index === 12 ? fill(`q${index + 1}`) : choice(`q${index + 1}`));
    const harness = await fixture(questions);
    try {
      const { app } = harness;
      app.__test.startSession(['q13', 'q2'], 'all'); app.setBlankValue(0, '未提交草稿');
      app.manageQuery.value = '不匹配'; app.manageFilter.value = 'single'; app.managePage.value = 1;
      app.quizMoreOpen.value = true; harness.tick(17);
      const before = roundState(app), bank = copy(app.bankQuestions.value);
      await app.openCurrentQuestionReview(); await harness.settle();
      assert.equal(app.phase.value, 'manage'); assert.equal(app.managedQuestionId.value, 'q13');
      assert.equal(app.managedQuestion.value.id, 'q13'); assert.equal(app.managedQuestionNumber.value, 13);
      assert.equal(app.managedQuestion.value.type, 'fill'); assert.equal(app.editor.value, null);
      assert.equal(app.manageAnswerVisible.value, false, '进入核对时答案默认收起');
      assert.equal(app.manageQuery.value, ''); assert.equal(app.manageFilter.value, 'all');
      same(roundState(app), before); same(app.bankQuestions.value, bank);
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined, '只读默认隐藏答案，不标记辅助作答');
      assert.equal(app.formattedElapsed.value, '00:17'); harness.tick(600);
      assert.equal(app.formattedElapsed.value, '00:17', '核对期间不继续计时');
      harness.clearUI(); app.showManageList(); await harness.settle();
      assert.ok(app.visibleManageEntries.value.some((entry) => entry.question.id === 'q13'), '回到整库列表应翻到原题所在页');
      assertFocused(harness, 'manage-question-13');
      app.reviewQuestion(app.bankQuestions.value[12]); await harness.settle();
      harness.clearUI();
      app.returnFromManage(); await harness.settle(); harness.tick(3);
      assert.equal(app.phase.value, 'quiz'); assert.equal(app.currentQuestion.value.id, 'q13');
      same(roundState(app), before); assert.equal(app.formattedElapsed.value, '00:20');
      assert.equal(app.quizMoreOpen.value, false); assertFocused(harness, 'question-title');
    } finally { harness.dispose(); }
  });

  await test('整库入口仍展示列表，筛选与原题号独立，点击题目先进入只读态', async () => {
    const harness = await fixture([choice('s1'), fill('f2'), choice('m3', 'multiple', ['A', 'C'])]);
    try {
      const { app } = harness;
      await app.openManage(); assert.equal(app.managedQuestion.value, null); assert.equal(app.editor.value, null);
      app.manageFilter.value = 'fill'; same(app.manageEntries.value.map((entry) => entry.number), [2]);
      app.reviewQuestion(app.manageEntries.value[0].question); await harness.settle();
      assert.equal(app.managedQuestionNumber.value, 2); assert.equal(app.managedQuestion.value.type, 'fill');
      assert.equal(app.editor.value, null); assert.equal(harness.confirmations.length, 0);
      harness.clearUI(); app.showManageList(); await harness.settle();
      assert.equal(app.managedQuestion.value, null); assertFocused(harness, 'manage-question-2');
      assert.equal(harness.confirmations.length, 0, '只读切换不得提示丢弃未保存修改');
    } finally { harness.dispose(); }
  });

  await test('明确编辑才建立草稿，取消回到相同题目标题，题目与计分不变', async () => {
    const harness = await fixture([fill('f1'), choice('s2')]);
    try {
      const { app } = harness;
      app.setBlankValue(0, '作答草稿'); const before = roundState(app), bank = copy(app.bankQuestions.value);
      await app.openCurrentQuestionReview(); app.editQuestion(app.managedQuestion.value); await harness.settle();
      assert.equal(app.editor.value.id, 'f1'); app.editor.value.stem = '尚未保存的题干';
      app.editor.value.note = '尚未保存的笔记'; app.editorError.value = '旧错误'; harness.clearUI();
      app.cancelQuestionEditor(); await harness.settle();
      assert.equal(app.editor.value, null); assert.equal(app.editorError.value, '');
      assert.equal(app.managedQuestion.value.id, 'f1'); same(app.bankQuestions.value, bank); same(roundState(app), before);
      assertFocused(harness, 'managed-question-title');
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], true, '编辑已包含答案，取消不可抹去查看标记');
    } finally { harness.dispose(); }
  });

  await test('补录取消回列表，补录和切题保护真实编辑草稿', async () => {
    const harness = await fixture([choice('s1'), choice('s2')]);
    try {
      const { app } = harness;
      await app.openManage(); app.editQuestion(); app.editor.value.stem = '补录草稿';
      harness.confirm(false); app.reviewQuestion(app.bankQuestions.value[1]);
      assert.ok(app.editor.value); assert.equal(app.editor.value.stem, '补录草稿');
      assert.ok(harness.confirmations.length); harness.confirm(true); harness.clearUI();
      app.cancelQuestionEditor(); await harness.settle();
      assert.equal(app.editor.value, null); assert.equal(app.managedQuestion.value, null);
      assertFocused(harness, 'manage-search', '取消补录应回到题库查找输入框');
      assert.equal(app.bankQuestions.value.length, 2); assert.equal(app.correctCount.value + app.wrongCount.value, 0);
    } finally { harness.dispose(); }
  });

  await test('显式查看答案仅标记当前未提交实例，回练习后归为辅助作答', async () => {
    const harness = await fixture([fill('f1'), choice('s2')]);
    try {
      const { app } = harness;
      app.setBlankValue(0, '甲'); const before = roundState(app), instanceId = app.currentSessionItem.value.instanceId;
      await app.openCurrentQuestionReview(); app.toggleManagedAnswer(); await harness.settle();
      assert.equal(app.__test.everRevealed.value[instanceId], true); same(roundState(app), before);
      app.toggleManagedAnswer(); app.returnFromManage(); await harness.settle(); app.submitCurrentAnswer();
      assert.equal(app.currentAnswer.value.assisted, true); assert.equal(app.independentCorrect.value, 0);
      assert.equal(app.getQuestionStatistics('f1').assistedAttemptCount, 1);
      assert.equal(app.getQuestionStatistics('f1').independentAttemptCount, 0);
      await app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('查看其他题和已提交题不回写当前计分，也不污染新实例', async () => {
    const harness = await fixture([choice('s1'), fill('f2')]);
    try {
      const { app } = harness;
      const pendingOther = app.__test.sessionItems.value.find((item) => item.questionId === 'f2').instanceId;
      await app.openCurrentQuestionReview(); app.reviewQuestion(app.bankQuestions.value[1]); app.toggleManagedAnswer();
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined);
      assert.equal(app.__test.everRevealed.value[pendingOther], true, '已在本轮中的其他未答题，查看答案后同样记为辅助');
      app.returnFromManage(); await harness.settle(); app.chooseOption('A'); await app.flushPracticeStatistics();
      const before = roundState(app);
      await app.openCurrentQuestionReview(); app.toggleManagedAnswer(); app.editQuestion(app.managedQuestion.value);
      app.cancelQuestionEditor(); same(roundState(app), before); assert.equal(app.currentAnswer.value.assisted, false);
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined, '已提交实例不能补写答案查看标记');
      app.returnFromManage(); await harness.settle(); const oldInstance = app.currentSessionItem.value.instanceId;
      app.__test.startSession(['s1'], 'all');
      assert.notEqual(app.currentSessionItem.value.instanceId, oldInstance);
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined);
      app.chooseOption('A'); assert.equal(app.currentAnswer.value.assisted, false);
      await app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('整库查看待答题标记已有实例，提交为辅助，随后生成的复现实例仍可独立作答', async () => {
    const harness = await fixture([choice('s1'), fill('f2'), choice('s3')]);
    try {
      const { app } = harness;
      const firstId = app.currentSessionItem.value.instanceId;
      const secondId = app.__test.sessionItems.value.find((item) => item.questionId === 'f2').instanceId;
      const before = roundState(app);
      await app.openManage(); app.reviewQuestion(app.bankQuestions.value[1]); app.toggleManagedAnswer(); await harness.settle();
      same(app.__test.everRevealed.value, { [secondId]: true });
      same(roundState(app), before, '查看待答题不创建答案、不提交、不提前增加统计或复现');
      app.returnFromManage(); await harness.settle(); app.chooseOption('A');
      assert.equal(app.currentAnswer.value.assisted, false, '第1题不应因查看第2题而变为辅助');
      const firstAnswer = copy(app.__test.answers.value[firstId]);
      app.goNext(); assert.equal(app.currentSessionItem.value.instanceId, secondId);
      app.setBlankValue(0, '错误草稿'); app.submitCurrentAnswer();
      assert.equal(app.currentAnswer.value.assisted, true);
      assert.equal(app.getQuestionStatistics('f2').assistedAttemptCount, 1);
      assert.equal(app.getQuestionStatistics('f2').independentAttemptCount, 0);
      const reviews = app.__test.sessionItems.value.filter((item) => item.questionId === 'f2' && item.isReview);
      assert.ok(reviews.length, '错误提交后应按既有规则生成待复现实例');
      for (const item of reviews) assert.equal(app.__test.everRevealed.value[item.instanceId], undefined, '答案查看标记不能扩散到之后生成的复现');
      same(app.__test.answers.value[firstId], firstAnswer, '第1题已提交记录不可被回写');
      app.goNext(); assert.equal(app.currentQuestion.value.id, 's3'); app.chooseOption('A'); app.goNext();
      assert.equal(app.currentQuestion.value.id, 'f2'); assert.equal(app.currentSessionItem.value.isReview, true);
      app.setBlankValue(0, '甲'); app.submitCurrentAnswer();
      assert.equal(app.currentAnswer.value.assisted, false, '新生成的同题复现有独立实例，可独立提交');
      assert.equal(app.getQuestionStatistics('f2').independentAttemptCount, 1);
      const submittedReviewId = app.currentSessionItem.value.instanceId;
      const submittedReview = copy(app.currentAnswer.value);
      const remaining = app.__test.sessionItems.value.filter((item) => item.questionId === 'f2' && !app.__test.answers.value[item.instanceId]?.submitted);
      assert.ok(remaining.length, 'fixture 应仍有一个已生成的同题待复现实例');
      await app.openManage(); app.reviewQuestion(app.bankQuestions.value[1]); app.toggleManagedAnswer();
      for (const item of remaining) assert.equal(app.__test.everRevealed.value[item.instanceId], true, '再次查看应标记当前轮中所有已存在的同题未提交实例');
      assert.equal(app.__test.everRevealed.value[submittedReviewId], undefined, '同题已提交实例仍不得补写查看标记');
      assert.equal(app.__test.everRevealed.value[firstId], undefined, '其他题不得受影响');
      same(app.__test.answers.value[submittedReviewId], submittedReview);
      await app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('独立保存笔记收藏保留反向判断语义、断点、作答草稿和数据库版本', async () => {
    const reverse = { ...choice('j1', 'judgment', ['B']), options: [{ key: 'A', text: '错误' }, { key: 'B', text: '正确' }] };
    const harness = await fixture([reverse, fill('f2')]);
    try {
      const { app } = harness; app.chooseOption('B'); app.goNext(); app.setBlankValue(0, '草稿待续');
      await app.openCurrentQuestionReview(); const bankId = app.currentBankId.value;
      const before = roundState(app), snapshot = await app.__test.historyStore.loadSession(bankId), schemaBefore = await schema(harness.factory);
      app.reviewQuestion(app.bankQuestions.value[0]); app.personalNoteDraft.value = '仅保存个人笔记'; app.personalFavoriteDraft.value = true;
      assert.equal(await app.saveQuestionPersonalDetails(), true); await harness.settle();
      assert.equal(app.managedQuestion.value.note, '仅保存个人笔记'); assert.equal(app.managedQuestion.value.favorite, true);
      same(app.managedQuestion.value.options, reverse.options); same(app.managedQuestion.value.correctKeys, ['B']);
      assert.equal(app.editor.value, null); same(roundState(app), before);
      assert.equal((await app.__test.historyStore.loadSession(bankId)).bankRevision, snapshot.bankRevision);
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined);
      same(await schema(harness.factory), schemaBefore); assert.equal(schemaBefore.version, 3);
      same(schemaBefore.stores, [{ name: 'banks', keyPath: 'id' }, { name: 'metadata', keyPath: 'id' }, { name: 'practice', keyPath: 'id' }, { name: 'sessions', keyPath: 'bankId' }]);
      app.returnFromManage(); await harness.settle();
      assert.equal(app.currentQuestion.value.id, 'f2'); same(app.currentAnswer.value.blankValues, ['草稿待续']);
      app.setBlankValue(0, '甲'); app.submitCurrentAnswer(); assert.equal(app.currentAnswer.value.assisted, false);
      await app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('教学修改仍确认失效旧断点，保留原题顺序和累计次数，详情读取新内容', async () => {
    const harness = await fixture([choice('m1', 'multiple', ['A', 'C']), choice('s2')]);
    try {
      const { app } = harness; app.chooseOption('B'); app.submitCurrentAnswer(); await app.flushPracticeStatistics();
      await app.openCurrentQuestionReview(); const bankId = app.currentBankId.value;
      assert.ok(await app.__test.historyStore.loadSession(bankId));
      app.editQuestion(app.managedQuestion.value); app.editor.value.answerText = 'C,A'; app.editor.value.stem += '（修订）';
      harness.confirm(false); assert.equal(await app.saveQuestionEditor(), false);
      assert.ok(await app.__test.historyStore.loadSession(bankId)); assert.doesNotMatch(app.bankQuestions.value[0].stem, /修订/);
      harness.confirm(true); assert.equal(await app.saveQuestionEditor(), true); await harness.settle();
      assert.match(harness.confirmations.at(-1), /旧断点.*失效/); assert.equal(await app.__test.historyStore.loadSession(bankId), null);
      same(app.bankQuestions.value.map((question) => question.id), ['m1', 's2']); same(app.bankQuestions.value[0].correctKeys, ['A', 'C']);
      assert.equal(app.managedQuestionNumber.value, 1); assert.match(app.managedQuestion.value.stem, /修订/);
      assert.equal(app.editor.value, null); assert.equal(app.getQuestionStatistics('m1').attemptCount, 1);
      assert.equal(app.getQuestionStatistics('m1').wrongCount, 1); assert.equal(app.getQuestionStatistics('m1').correctStreak, 0);
      assert.equal(app.sessionTotal.value, 0); app.returnFromManage(); await harness.settle(); assert.equal(app.phase.value, 'upload');
      assert.equal((await schema(harness.factory)).version, 3);
    } finally { harness.dispose(); }
  });

  await test('核对过程中键盘答案快捷键不提交、不更换题、不追加复现', async () => {
    const harness = await fixture([fill('f1'), choice('s2')]);
    try {
      const { app } = harness; app.setBlankValue(0, '甲'); await app.openCurrentQuestionReview(); const before = roundState(app);
      for (const key of ['Enter', 'ArrowRight', 'ArrowLeft', 'a', '1']) {
        await harness.emit('keydown', { key, target: harness.element('body', 'BODY'), preventDefault() { throw new Error('管理态不得接管答题快捷键'); } });
      }
      same(roundState(app), before); assert.equal(app.phase.value, 'manage');
    } finally { harness.dispose(); }
  });

  await test('未保存的个人笔记受离开保护，保存后返回练习不产生辅助标记', async () => {
    const harness = await fixture([fill('f1')]);
    try {
      const { app } = harness; await app.openCurrentQuestionReview(); const before = roundState(app);
      app.personalNoteDraft.value = '需要保留的个人笔记'; harness.confirm(false);
      app.showManageList(); assert.equal(app.managedQuestion.value.id, 'f1');
      app.returnFromManage(); assert.equal(app.phase.value, 'manage');
      assert.equal(app.personalNoteDraft.value, '需要保留的个人笔记');
      same(roundState(app), before); assert.ok(harness.confirmations.length >= 2);
      harness.confirm(true); assert.equal(await app.saveQuestionPersonalDetails(), true);
      const confirmations = harness.confirmations.length; app.returnFromManage(); await harness.settle();
      assert.equal(app.phase.value, 'quiz'); assert.equal(harness.confirmations.length, confirmations);
      assert.equal(app.__test.everRevealed.value[app.currentSessionItem.value.instanceId], undefined);
      same(roundState(app), before);
    } finally { harness.dispose(); }
  });

  await test('核对后暂停续练保留同一作答实例、草稿与辅助标记，恢复不新增记录', async () => {
    const first = await fixture([fill('f1'), choice('s2')]);
    let resumed;
    try {
      const { app } = first; app.setBlankValue(0, '续练草稿'); const instanceId = app.currentSessionItem.value.instanceId;
      const bankId = app.currentBankId.value; await app.openCurrentQuestionReview();
      app.editQuestion(app.managedQuestion.value); app.cancelQuestionEditor(); app.returnFromManage(); await first.settle();
      assert.equal(await app.pauseSession(), true); first.dispose();
      resumed = await createHarness({ factory: first.factory, initialNow: 1700003600000 });
      assert.equal(await resumed.app.resumeSavedSession(bankId), true); await resumed.settle();
      assert.equal(resumed.app.currentSessionItem.value.instanceId, instanceId);
      same(resumed.app.currentAnswer.value.blankValues, ['续练草稿']);
      assert.equal(resumed.app.__test.everRevealed.value[instanceId], true);
      assert.equal(resumed.app.correctCount.value + resumed.app.wrongCount.value, 0);
      assert.equal(resumed.app.getQuestionStatistics('f1').attemptCount, 0);
      resumed.app.setBlankValue(0, '甲'); resumed.app.submitCurrentAnswer();
      assert.equal(resumed.app.currentAnswer.value.assisted, true);
      assert.equal(resumed.app.getQuestionStatistics('f1').attemptCount, 1);
      resumed.app.submitCurrentAnswer(); assert.equal(resumed.app.getQuestionStatistics('f1').attemptCount, 1);
      await resumed.app.flushPracticeStatistics();
    } finally { first.dispose(); resumed?.dispose(); }
  });

  console.log(`\nQuestion review/edit UX tests: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
