/*
 * Independent application-level regression tests for the isolated local preview.
 * Uses fixture-only IndexedDB instances; never opens a real browser database.
 * Run with the bundled Node runtime, optionally setting FAKE_INDEXEDDB_PATH.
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
const mainSource = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(mainSource, '未找到本地预览应用脚本');
const returnBoundary = mainSource.lastIndexOf('\n          return {\n');
assert.ok(returnBoundary > mainSource.indexOf('createApp({'), '未找到 setup 返回边界');
const exposedSource = mainSource.slice(0, returnBoundary) + mainSource.slice(returnBoundary).replace('\n          return {\n',
  '\n          return { __test: { historyStore, sessionItems, answers, startedAt, endedAt, clockNow, elapsedBaseMs, everRevealed, revealedAnswerInstances, originalQuestionIds, roundLimit, shuffleQuestions, configuredReviewPolicy, reviewPolicy, savedSessions, pendingBackup, editor, normalizeGradingValue, startSession, makeSessionSnapshot, getNextInstance: () => nextSessionInstance },\n');

const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(copy(actual), copy(expected), message);
const choice = (id, type = 'single', correctKeys = ['A']) => ({
  id, type, stem: `${id} 选择题回归`, correctKeys,
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }],
  explanation: '仅用于测试的解析', sourceFile: 'fixture.docx'
});
const fill = (id, blankAnswers = [['甲']]) => ({
  id, type: 'fill', stem: `${id} ${blankAnswers.map(() => '（____）').join('与')}`,
  blankAnswers, options: [], correctKeys: [], explanation: '填空测试解析', sourceFile: 'fixture.docx'
});
const report = () => ({ sourceName: '测试题库', fileCount: 1, skipped: [], notices: [], failedFiles: [] });
// Authorized release baseline; subsequent local-only work must not overwrite it.
const sourceHashBefore = '1310ec552acf07c28118c84041df7e7264dab94318fc4d947af61e6370ef4108';

async function createHarness({ questions = [], factory = new IDBFactory(), initialNow = 1700000000000, parseFixture = null } = {}) {
  const mounted = [];
  const beforeUnmount = [];
  const listeners = new Map();
  const intervals = new Map();
  const timeouts = new Set();
  const watchers = [];
  const downloads = [];
  const confirmations = [];
  const blobs = new Map();
  const uiCalls = [];
  let confirmResult = true;
  let now = initialNow;
  let intervalId = 0;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Element {
    constructor(tagName = 'DIV') { this.tagName = tagName; this.isContentEditable = false; }
    click() { if (this.tagName === 'A') downloads.push({ name: this.download, blob: blobs.get(this.href) }); }
    remove() {}
    setAttribute(name, value) { this[name] = value; }
    appendChild() {}
    focus(options) { uiCalls.push({ kind: 'focus', target: this, options: copy(options) }); }
    scrollIntoView(options) { uiCalls.push({ kind: 'scrollIntoView', target: this, options: copy(options) }); }
  }
  const browserTimeout = (callback, delay = 0) => {
    const id = setTimeout(() => { timeouts.delete(id); callback(); }, delay);
    timeouts.add(id); return id;
  };
  const clearBrowserTimeout = (id) => { clearTimeout(id); timeouts.delete(id); };
  const url = {
    createObjectURL(blob) { const key = `blob:fixture-${blobs.size + 1}`; blobs.set(key, blob); return key; },
    revokeObjectURL() {}
  };
  const context = {
    console, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder, Error, DOMException,
    structuredClone, Blob, URL: url, Date: Clock, HTMLElement: Element,
    setTimeout: browserTimeout, clearTimeout: clearBrowserTimeout,
    document: { createElement: (tag) => new Element(tag.toUpperCase()), body: new Element('BODY'), hidden: false },
    window: {
      indexedDB: factory, crypto: webcrypto, Blob, URL: url,
      matchMedia: () => ({ matches: true }),
      scrollTo(options) { uiCalls.push({ kind: 'windowScroll', options: copy(options) }); },
      confirm(message) { confirmations.push(message); return confirmResult; },
      setTimeout: browserTimeout, clearTimeout: clearBrowserTimeout,
      setInterval(callback) { intervals.set(++intervalId, callback); return intervalId; },
      clearInterval(id) { intervals.delete(id); },
      addEventListener(name, callback) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name).add(callback);
      },
      removeEventListener(name, callback) { listeners.get(name)?.delete(callback); }
    },
    fetch() { throw new Error('本地会话回归测试禁止网络请求'); }
  };
  const resolveWatch = (source) => Array.isArray(source) ? source.map(resolveWatch)
    : typeof source === 'function' ? source() : source?.value;
  context.Vue = {
    ref: (value) => ({ value }), computed: (getter) => ({ get value() { return getter(); } }),
    onMounted: (callback) => mounted.push(callback),
    onBeforeUnmount: (callback) => beforeUnmount.push(callback),
    nextTick: (callback) => Promise.resolve().then(callback),
    watch(source, callback, options = {}) {
      const watcher = { source, callback, last: JSON.stringify(resolveWatch(source)) };
      watchers.push(watcher);
      if (options.immediate) callback(resolveWatch(source), undefined);
      return () => { const index = watchers.indexOf(watcher); if (index >= 0) watchers.splice(index, 1); };
    },
    createApp: (definition) => ({ mount() { context.app = definition.setup(); } })
  };
  vm.createContext(context);
  const vmSource = parseFixture ? exposedSource.replace('      createApp({',
    `      parseQuestionFile = async () => (${JSON.stringify(parseFixture)});\n      createApp({`) : exposedSource;
  vm.runInContext(vmSource, context, { filename: htmlPath });
  for (const callback of mounted) await callback();
  const app = context.app;
  if (app.loadHistory) await app.loadHistory();
  if (questions.length) { app.bankQuestions.value = copy(questions); app.restartFullBank(); }
  return {
    app, context, factory, confirmations, downloads, uiCalls,
    bindQuizTargets() {
      assert.ok(app.quizCore, '答题核心区必须提供 quizCore ref');
      const core = new Element('ARTICLE'); core.label = 'quiz-core';
      const heading = new Element('H2'); heading.label = 'question-heading';
      app.quizCore.value = core; app.pageHeading.value = heading;
      return { core, heading };
    },
    clearUI() { uiCalls.length = 0; },
    confirm(value) { confirmResult = value; },
    tick(seconds) { now += seconds * 1000; for (const callback of intervals.values()) callback(); },
    async settle(milliseconds = 0) {
      for (const watcher of watchers) {
        const next = JSON.stringify(resolveWatch(watcher.source));
        if (next !== watcher.last) { const previous = watcher.last; watcher.last = next; await watcher.callback(resolveWatch(watcher.source), JSON.parse(previous || 'null')); }
      }
      await Promise.resolve();
      if (milliseconds) await new Promise((resolve) => setTimeout(resolve, milliseconds));
      await Promise.resolve();
    },
    async emit(name, event = {}) { for (const callback of listeners.get(name) || []) await callback(event); },
    async downloadedJSON() {
      assert.ok(downloads.length, '应生成可下载的备份');
      return JSON.parse(await downloads.at(-1).blob.text());
    },
    dispose() { for (const id of timeouts) clearTimeout(id); timeouts.clear(); intervals.clear(); },
    async unmount() { for (const callback of beforeUnmount) await callback(); this.dispose(); }
  };
}

async function saveFixtureBank(harness, questions, title = 'fixture.docx') {
  const { app } = harness;
  app.bankQuestions.value = copy(questions);
  app.fileName.value = title;
  app.importReport.value = report();
  await app.saveCurrentBankToHistory([{ name: title, questionCount: questions.length }]);
  assert.equal(app.historyError.value, '', 'fixture 题库应可保存');
  assert.ok(app.currentBankId.value);
  return app.currentBankId.value;
}

async function expectQuizPosition(harness, targets, action, label, { closePanels = true } = {}) {
  const { app } = harness;
  assert.ok(app.quizMoreOpen, '答题附加功能必须提供 quizMoreOpen ref');
  if (closePanels) { app.quizMoreOpen.value = true; app.showImportReport.value = true; }
  harness.clearUI();
  await action(); await harness.settle();
  assert.equal(app.phase.value, 'quiz', `${label} 应停留在答题页`);
  if (closePanels) {
    assert.equal(app.quizMoreOpen.value, false, `${label} 应收起附加功能`);
    assert.equal(app.showImportReport.value, false, `${label} 应收起导入报告`);
  }
  const focus = harness.uiCalls.filter((call) => call.kind === 'focus');
  const scroll = harness.uiCalls.filter((call) => call.kind === 'scrollIntoView');
  assert.equal(focus.length, 1, `${label} 只聚焦当前题一次`);
  assert.strictEqual(focus[0].target, targets.heading, `${label} 应聚焦题干标题`);
  same(focus[0].options, { preventScroll: true });
  assert.equal(scroll.length, 1, `${label} 只定位答题核心区一次`);
  assert.strictEqual(scroll[0].target, targets.core);
  same(scroll[0].options, { block: 'start', behavior: 'instant' });
  assert.equal(harness.uiCalls.filter((call) => call.kind === 'windowScroll').length, 0, `${label} 不应滚到页面工具区顶部`);
  assert.ok(harness.uiCalls.indexOf(focus[0]) < harness.uiCalls.indexOf(scroll[0]), '应先 preventScroll 聚焦，再定位核心区');
}

let passed = 0;
let failed = 0;
async function test(name, callback) {
  try { await callback(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}`); console.error(error); }
}

async function run() {
  await test('本地预览未恢复查看全部答案入口', async () => {
    const template = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    assert.doesNotMatch(template, /@click\s*=\s*["']\s*showAnswers\b/);
    assert.doesNotMatch(template, /openHistory\s*\(\s*entry\.id\s*,\s*["']answers["']\s*\)/);
    assert.equal([...template.matchAll(/@click\s*=\s*["']\s*toggleCurrentAnswer\s*["']/g)].length, 1);
    assert.match(template, /<title>文档刷题<\/title>/);
  });


  await test('断点恢复多空草稿、导航、隐藏后的已查看标记，且不重复统计', async () => {
    const fixture = [choice('s1'), fill('f1', [['甲'], ['乙']])];
    const first = await createHarness();
    const bankId = await saveFixtureBank(first, fixture);
    first.app.restartFullBank();
    first.app.chooseOption('A');
    first.app.goNext();
    first.app.setBlankValue(0, '待修改');
    first.app.setBlankValue(1, '乙');
    first.app.toggleCurrentAnswer();
    first.app.toggleCurrentAnswer();
    const instanceId = first.app.currentSessionItem.value.instanceId;
    first.app.goPrevious(); first.app.goNext();
    assert.equal(first.app.currentAnswerRevealed.value, false);
    assert.equal(first.app.__test.everRevealed.value[instanceId], true);
    first.tick(37);
    assert.equal(await first.app.pauseSession(), true);
    assert.equal(first.app.phase.value, 'upload');
    assert.equal(first.app.formattedElapsed.value, '00:37');
    const snapshot = await first.app.__test.historyStore.loadSession(bankId);
    assert.equal(snapshot.currentIndex, 1);
    assert.equal(snapshot.elapsedMs, 37000);
    same(snapshot.answers[instanceId].blankValues, ['待修改', '乙']);
    const factory = first.factory;
    first.tick(3600);
    assert.equal(first.app.formattedElapsed.value, '00:37', '显式暂停期间不应继续计时');
    first.dispose();
    const second = await createHarness({ factory, initialNow: 1700004000000 });
    try {
      assert.equal(await second.app.resumeSavedSession(bankId), true);
      assert.equal(second.app.currentSessionItem.value.instanceId, instanceId);
      same(second.app.currentAnswer.value.blankValues, ['待修改', '乙']);
      assert.equal(second.app.currentAnswerRevealed.value, false);
      assert.equal(second.app.__test.everRevealed.value[instanceId], true);
      assert.equal(second.app.canGoNext.value, false);
      assert.equal(second.app.correctCount.value, 1);
      assert.equal(second.app.getQuestionStatistics('s1').attemptCount, 1);
      second.app.goPrevious(); second.app.submitCurrentAnswer(); second.app.goNext();
      assert.equal(second.app.getQuestionStatistics('s1').attemptCount, 1, '恢复已提交题后不可重复记录');
      second.tick(12);
      assert.equal(second.app.formattedElapsed.value, '00:49', '离开和暂停的时间不计入恢复后的有效用时');
      second.app.setBlankValue(0, '甲'); second.app.submitCurrentAnswer();
      assert.equal(second.app.currentAnswer.value.assisted, true, '收起后恢复仍是辅助作答');
      assert.equal(second.app.getQuestionStatistics('f1').assistedAttemptCount, 1);
      assert.equal(second.app.getQuestionStatistics('f1').independentAttemptCount, 0);
      assert.equal(second.app.getQuestionStatistics('f1').correctStreak, 0);
      await second.app.flushPracticeStatistics();
    } finally { second.dispose(); }
  });

  await test('多选未提交草稿和可见答案恢复，恢复本身不新建答题记录', async () => {
    const first = await createHarness();
    const bankId = await saveFixtureBank(first, [choice('m1', 'multiple', ['A', 'C'])]);
    first.app.restartFullBank(); first.app.chooseOption('C'); first.app.toggleCurrentAnswer();
    const instanceId = first.app.currentSessionItem.value.instanceId;
    await first.app.pauseSession();
    const factory = first.factory; first.dispose();
    const second = await createHarness({ factory });
    try {
      assert.equal(await second.app.resumeSavedSession(bankId), true);
      assert.equal(second.app.currentSessionItem.value.instanceId, instanceId);
      same(second.app.currentAnswer.value.selectedKeys, ['C']);
      assert.equal(second.app.currentAnswerRevealed.value, true);
      assert.equal(second.app.currentAnswer.value.submitted, false);
      assert.equal(second.app.getQuestionStatistics('m1').attemptCount, 0);
      second.app.chooseOption('A'); second.app.submitCurrentAnswer();
      assert.equal(second.app.currentAnswer.value.isCorrect, true);
      assert.equal(second.app.currentAnswer.value.assisted, true);
      assert.equal(second.app.independentAccuracy.value, null, '只有辅助作答时不伪装为 100% 独立正确率');
      await second.app.flushPracticeStatistics();
    } finally { second.dispose(); }
  });

  await test('错题复现队列恢复；辅助答对不能完成连续两次独立巩固', async () => {
    const first = await createHarness();
    const bankId = await saveFixtureBank(first, [choice('s1')]);
    first.app.restartFullBank();
    first.app.chooseOption('B'); first.app.goNext();
    first.app.chooseOption('A'); first.app.goNext();
    assert.equal(first.app.getQuestionStatistics('s1').correctStreak, 1);
    first.app.toggleCurrentAnswer(); first.app.toggleCurrentAnswer(); first.app.chooseOption('A');
    assert.equal(first.app.currentAnswer.value.assisted, true);
    assert.equal(first.app.getQuestionStatistics('s1').correctStreak, 0);
    assert.equal(first.app.wrongSummary.value[0].mastered, false);
    const before = copy(first.app.__test.makeSessionSnapshot());
    await first.app.pauseSession();
    const factory = first.factory; first.dispose();
    const second = await createHarness({ factory });
    try {
      assert.equal(await second.app.resumeSavedSession(bankId), true);
      same(second.app.__test.sessionItems.value, before.sessionItems);
      same(second.app.__test.answers.value, before.answers);
      assert.equal(second.app.getQuestionStatistics('s1').attemptCount, 3);
      const seen = new Set(second.app.__test.sessionItems.value.map((item) => item.instanceId));
      assert.equal(seen.size, second.app.sessionTotal.value);
      for (let index = 0; index < 2; index += 1) {
        second.app.goNext();
        assert.equal(second.app.currentAnswerRevealed.value, false, '新的复现实例不能继承答案可见状态');
        assert.equal(second.app.__test.everRevealed.value[second.app.currentSessionItem.value.instanceId], undefined);
        second.app.chooseOption('A');
        assert.equal(second.app.currentAnswer.value.assisted, false);
        assert.equal(second.app.getQuestionStatistics('s1').correctStreak, index + 1);
        assert.equal(second.app.wrongSummary.value[0].mastered, index === 1);
      }
      second.app.goNext();
      assert.equal(second.app.phase.value, 'result');
      assert.equal(second.app.getQuestionStatistics('s1').attemptCount, 5);
      assert.equal(second.app.getQuestionStatistics('s1').independentAttemptCount, 4);
      assert.equal(second.app.getQuestionStatistics('s1').assistedAttemptCount, 1);
      await second.app.saveSessionNow();
      const third = await createHarness({ factory });
      try { assert.equal(await third.app.resumeSavedSession(bankId), false, '已结束的一轮不能从断点继续'); }
      finally { third.dispose(); }
    } finally { second.dispose(); }
  });

  await test('快照题库版本不一致或引用损坏时拒绝恢复，不能静默恢复旧题答案', async () => {
    const harness = await createHarness();
    try {
      const bankId = await saveFixtureBank(harness, [choice('s1')]);
      harness.app.restartFullBank(); await harness.app.pauseSession();
      const bank = await harness.app.__test.historyStore.get(bankId);
      bank.questions[0].correctKeys = ['B'];
      await harness.app.__test.historyStore.save(bank);
      assert.equal(await harness.app.resumeSavedSession(bankId), false);
      assert.match(harness.app.historyError.value, /变化|变更|不一致|失效|重新开始/);
      assert.equal(harness.app.phase.value, 'upload');
    } finally { harness.dispose(); }
  });

  await test('默认旧调用仍按原顺序全量；配置限量后原题进度与待复现分离', async () => {
    const harness = await createHarness({ questions: [choice('s1'), fill('f1'), choice('s2')] });
    try {
      const app = harness.app;
      same(app.__test.sessionItems.value.map((item) => item.questionId), ['s1', 'f1', 's2']);
      app.__test.roundLimit.value = '2'; app.__test.configuredReviewPolicy.value = 'off';
      assert.equal(app.__test.startSession(['s1', 'f1', 's2'], 'all', { configured: true }), true);
      same(app.__test.originalQuestionIds.value, ['s1', 'f1']);
      assert.equal(app.__test.reviewPolicy.value, 'inline', '新一轮不能沿用已移除的关闭复现配置');
      app.chooseOption('B');
      assert.equal(app.sessionTotal.value, 4, '新一轮错误仍安排两次间隔穿插复现');
      assert.equal(app.pendingReviewCount.value, 2);
      assert.equal(app.originalCompleted.value, 1);
      assert.equal(app.progressPercent.value, 50);
      app.__test.startSession(['s1', 'f1', 's2'], 'all');
      assert.equal(app.sessionTotal.value, 3, '旧签名不意外沿用配置的限量');
      assert.equal(app.__test.reviewPolicy.value, 'inline');
      same(app.__test.everRevealed.value, {});
    } finally { harness.dispose(); }
  });

  await test('填空默认严格，宽容标点也不能忽略负号、小数、百分数、词序', async () => {
    const harness = await createHarness();
    try {
      const normalize = harness.app.__test.normalizeGradingValue;
      assert.notEqual(normalize('甲，乙'), normalize('甲乙'));
      assert.equal(normalize('甲，乙', 'punctuation'), normalize('甲乙', 'punctuation'));
      for (const [left, right] of [['-1', '1'], ['1.5', '15'], ['10%', '10'], ['1/2', '12'], ['甲乙', '乙甲'], ['2026', '2025']]) {
        assert.notEqual(normalize(left, 'punctuation'), normalize(right, 'punctuation'), `${left} 与 ${right} 不应被误判相等`);
      }
      assert.equal(normalize(' ＡＢＣ　１２３ '), normalize('abc123'));
    } finally { harness.dispose(); }
  });

  await test('题库包不含个人内容，学习备份包含断点与分类统计，下载内容等同返回值', async () => {
    const harness = await createHarness();
    try {
      const question = { ...fill('f1'), note: '私密学习笔记', favorite: true, reviewNotes: [{ note: '私密复核' }], sourceFile: '/Users/fixture/private.docx' };
      const bankId = await saveFixtureBank(harness, [question]);
      harness.app.restartFullBank(); harness.app.toggleCurrentAnswer(); harness.app.setBlankValue(0, '甲'); harness.app.submitCurrentAnswer();
      const share = await harness.app.exportPreviewBundle('bank');
      assert.ok(share); assert.equal(share.kind, 'bank');
      assert.equal(Object.hasOwn(share, 'practice'), false);
      assert.equal(Object.hasOwn(share, 'sessions'), false);
      const sharedQuestion = share.banks[0].questions[0];
      for (const key of ['note', 'favorite', 'reviewNotes', 'manualReview', 'editHistory']) assert.equal(Object.hasOwn(sharedQuestion, key), false);
      assert.equal(sharedQuestion.sourceFile, 'private.docx');
      assert.doesNotMatch(JSON.stringify(share), /私密学习|私密复核|\/Users\/fixture/);
      same(await harness.downloadedJSON(), share);
      const learning = await harness.app.exportPreviewBundle('learning');
      assert.ok(learning); assert.equal(learning.kind, 'learning');
      assert.equal(learning.banks[0].questions[0].note, '私密学习笔记');
      assert.equal(learning.practice.find((record) => record.id === bankId).statistics.q1.assistedAttemptCount, 1);
      assert.ok(learning.sessions.some((snapshot) => snapshot.bankId === bankId));
      same(await harness.downloadedJSON(), learning);
    } finally { harness.dispose(); }
  });

  await test('学习备份恢复先预览不写入、可取消同标识覆盖，并能跨空数据库恢复断点', async () => {
    const original = await createHarness();
    const bankId = await saveFixtureBank(original, [fill('f1')]);
    original.app.restartFullBank(); original.app.setBlankValue(0, '草稿'); original.app.toggleCurrentAnswer(); original.tick(21);
    const bundle = await original.app.exportPreviewBundle('learning');
    const restored = await createHarness();
    try {
      const event = { target: { value: 'fixture.json', files: [{ name: 'fixture.json', size: JSON.stringify(bundle).length, async text() { return JSON.stringify(bundle); } }] } };
      await restored.app.onBackupFileChange(event);
      assert.equal(event.target.value, '');
      assert.ok(restored.app.__test.pendingBackup.value);
      assert.equal(restored.app.historyEntries.value.length, 0, '读取备份应只预览，确认之前不落盘');
      restored.confirm(false);
      assert.equal(await restored.app.confirmBackupRestore(), false);
      assert.equal(restored.app.historyEntries.value.length, 0);
      restored.confirm(true);
      assert.equal(await restored.app.confirmBackupRestore(), true);
      assert.equal(restored.app.historyEntries.value.length, 1);
      assert.equal(await restored.app.resumeSavedSession(bankId), true);
      same(restored.app.currentAnswer.value.blankValues, ['草稿']);
      assert.equal(restored.app.currentAnswerRevealed.value, true);
      assert.equal(restored.app.formattedElapsed.value, '00:21');
      await restored.app.onBackupFileChange(event);
      restored.confirm(false);
      assert.equal(await restored.app.confirmBackupRestore(), false);
      assert.match(restored.confirmations.at(-1), /覆盖|替换/);
      same(restored.app.currentAnswer.value.blankValues, ['草稿'], '取消覆盖不改变现有练习');
    } finally { original.dispose(); restored.dispose(); }
  });

  await test('错误格式和过大 JSON 备份不能进入确认状态', async () => {
    const harness = await createHarness();
    try {
      for (const file of [
        { name: 'wrong.txt', size: 5, async text() { return '{}'; } },
        { name: 'huge.json', size: 26 * 1024 * 1024, async text() { throw new Error('不应读取过大文件'); } },
        { name: 'broken.json', size: 6, async text() { return '{oops'; } },
        { name: 'shape.json', size: 2, async text() { return '{}'; } }
      ]) {
        await harness.app.onBackupFileChange({ target: { value: file.name, files: [file] } });
        assert.equal(harness.app.__test.pendingBackup.value, null);
        assert.match(harness.app.backupStatus.value, /无法读取/);
        assert.equal(harness.app.historyEntries.value.length, 0);
      }
    } finally { harness.dispose(); }
  });

  await test('新轮固定穿插复现，跳过不计错且可返回补答', async () => {
    const harness = await createHarness({ questions: [choice('s1'), choice('s2'), fill('f1')] });
    try {
      const app = harness.app;
      app.__test.configuredReviewPolicy.value = 'after-original';
      app.__test.startSession(['s1', 's2', 'f1'], 'all', { configured: true });
      assert.equal(app.__test.reviewPolicy.value, 'inline', '新轮不能启用旧集中巩固配置');
      app.chooseOption('B');
      same(app.__test.sessionItems.value.slice(0, 3).map((item) => item.questionId), ['s1', 's2', 'f1']);
      assert.equal(app.pendingReviewCount.value, 2);
      app.goNext(); app.skipCurrentQuestion();
      assert.equal(app.currentQuestion.value.id, 'f1');
      assert.equal(app.correctCount.value + app.wrongCount.value, 1, '跳过不应被当成一次作答');
      assert.equal(app.getQuestionStatistics('s2').attemptCount, 0);
      app.goPrevious();
      assert.equal(app.currentQuestion.value.id, 's2');
      assert.equal(app.currentAnswer.value.skipped, true);
      app.chooseOption('A');
      assert.equal(app.currentAnswer.value.skipped, false);
      assert.equal(app.getQuestionStatistics('s2').attemptCount, 1);
      assert.equal(app.correctCount.value, 1);
    } finally { harness.dispose(); }
  });

  await test('暂停失败保留当前草稿与运行计时，可重试保存后继续', async () => {
    const harness = await createHarness();
    try {
      await saveFixtureBank(harness, [fill('f1')]);
      harness.app.restartFullBank(); harness.app.setBlankValue(0, '尚未保存的草稿'); harness.tick(11);
      const store = harness.app.__test.historyStore;
      const originalSave = store.saveSession;
      store.saveSession = async () => { throw new Error('测试配额不足'); };
      assert.equal(await harness.app.pauseSession(), false);
      assert.equal(harness.app.phase.value, 'quiz');
      same(harness.app.currentAnswer.value.blankValues, ['尚未保存的草稿']);
      assert.match(harness.app.sessionSaveError.value, /保存|不足/);
      harness.tick(4);
      assert.equal(harness.app.formattedElapsed.value, '00:15');
      store.saveSession = originalSave;
      assert.equal(await harness.app.saveSessionNow(), true);
      assert.equal(harness.app.sessionSaveError.value, '');
    } finally { harness.dispose(); }
  });

  await test('暂停 A 后打开 B 不串题、不串断点；结束后刷新不新增作答', async () => {
    const harness = await createHarness();
    try {
      const bankA = await saveFixtureBank(harness, [fill('a1')], 'bank-a.docx');
      harness.app.restartFullBank(); harness.app.setBlankValue(0, 'A 的草稿'); await harness.app.pauseSession();
      const bankB = await saveFixtureBank(harness, [choice('b1')], 'bank-b.docx');
      harness.app.restartFullBank(); harness.app.chooseOption('A'); harness.app.goNext(); await harness.app.saveSessionNow();
      const aSnapshot = await harness.app.__test.historyStore.loadSession(bankA);
      assert.equal(aSnapshot.sessionItems[0].questionId, 'a1');
      same(aSnapshot.answers[aSnapshot.sessionItems[0].instanceId].blankValues, ['A 的草稿']);
      assert.equal(aSnapshot.endedAt, null);
      const bSnapshot = await harness.app.__test.historyStore.loadSession(bankB);
      assert.ok(bSnapshot.endedAt);
      const statsBefore = await harness.app.__test.historyStore.loadPractice(bankB);
      await harness.emit('pagehide');
      same(await harness.app.__test.historyStore.loadPractice(bankB), statsBefore);
      assert.equal(await harness.app.resumeSavedSession(bankA), true);
      assert.equal(harness.app.currentQuestion.value.id, 'a1');
      same(harness.app.currentAnswer.value.blankValues, ['A 的草稿']);
      assert.equal(harness.app.correctCount.value + harness.app.wrongCount.value, 0);
    } finally { harness.dispose(); }
  });

  await test('个人笔记收藏不使断点失效；暂停题目保留原题号与累计统计映射', async () => {
    const harness = await createHarness();
    try {
      const bankId = await saveFixtureBank(harness, [choice('s1'), choice('s2')]);
      const app = harness.app;
      app.restartFullBank(); app.chooseOption('B'); await app.pauseSession();
      const snapshot = await app.__test.historyStore.loadSession(bankId);
      const withPersonalNotes = app.bankQuestions.value.map((question, index) => index === 0 ? { ...question, note: '只属于本机的笔记', favorite: true } : question);
      assert.equal(await app.persistBankQuestions(withPersonalNotes), false);
      assert.ok(await app.__test.historyStore.loadSession(bankId));
      assert.equal((await app.__test.historyStore.loadSession(bankId)).bankRevision, snapshot.bankRevision);
      const suspended = app.bankQuestions.value.map((question, index) => index === 0 ? { ...question, suspended: true } : question);
      assert.equal(await app.persistBankQuestions(suspended, 0), true);
      same(app.bankQuestions.value.map((question) => question.id), ['s1', 's2']);
      assert.equal(app.getQuestionStatistics('s1').attemptCount, 1);
      assert.equal(app.getQuestionStatistics('s1').wrongCount, 1);
      assert.equal(app.getQuestionStatistics('s2').attemptCount, 0);
      assert.equal(await app.__test.historyStore.loadSession(bankId), null);
      app.restartFullBank();
      same(app.__test.sessionItems.value.map((item) => item.questionId), ['s2']);
    } finally { harness.dispose(); }
  });

  await test('编辑多选乱序答案归一化，纠正教学内容清断点但保留累计次数', async () => {
    const harness = await createHarness();
    try {
      const bankId = await saveFixtureBank(harness, [choice('m1', 'multiple', ['A', 'C'])]);
      const app = harness.app;
      app.restartFullBank(); app.chooseOption('B'); app.submitCurrentAnswer(); await app.pauseSession();
      await app.openHistory(bankId, 'manage');
      app.editQuestion(app.bankQuestions.value[0]);
      app.__test.editor.value.answerText = 'C,A';
      app.__test.editor.value.stem += '（修订）';
      assert.equal(await app.saveQuestionEditor(), true);
      same(app.bankQuestions.value[0].correctKeys, ['A', 'C']);
      assert.equal(app.getQuestionStatistics('m1').attemptCount, 1);
      assert.equal(app.getQuestionStatistics('m1').wrongCount, 1);
      assert.equal(app.getQuestionStatistics('m1').correctStreak, 0);
      assert.equal(await app.__test.historyStore.loadSession(bankId), null);
      app.restartFullBank(); app.chooseOption('C'); app.chooseOption('A'); app.submitCurrentAnswer();
      assert.equal(app.currentAnswer.value.isCorrect, true);
      await app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('填空自评与疑问记录保留原始判分，不偷偷改写独立正确率', async () => {
    const harness = await createHarness();
    try {
      await saveFixtureBank(harness, [fill('f1')]);
      const app = harness.app;
      app.restartFullBank(); app.setBlankValue(0, '不同答案'); app.submitCurrentAnswer();
      const statistics = copy(app.bankStatistics.value);
      const total = app.sessionTotal.value;
      app.reviewNoteDraft.value = '认为含义相同，等待核对';
      assert.equal(await app.markManualReview('accepted'), true);
      assert.equal(app.currentAnswer.value.isCorrect, false);
      assert.equal(app.currentAnswer.value.manualReview.originalIsCorrect, false);
      assert.equal(app.currentAnswer.value.manualReview.status, 'accepted');
      same(app.bankStatistics.value, statistics);
      assert.equal(app.independentAccuracy.value, 0);
      assert.equal(app.sessionTotal.value, total);
      assert.equal(await app.markManualReview('questioned'), true);
      assert.equal(app.currentAnswer.value.manualReview.status, 'questioned');
      assert.equal(app.bankQuestions.value[0].reviewNotes.length, 2);
    } finally { harness.dispose(); }
  });

  await test('删除已暂停题库删除断点与统计，pagehide 不会复活已删除记录', async () => {
    const harness = await createHarness();
    try {
      const bankId = await saveFixtureBank(harness, [choice('s1')]);
      harness.app.restartFullBank(); harness.app.chooseOption('B'); await harness.app.pauseSession();
      await harness.app.deleteHistory(bankId);
      assert.match(harness.confirmations.at(-1), /累计错题统计.*未完成断点/);
      assert.equal(harness.app.historyEntries.value.length, 0);
      assert.equal(harness.app.currentBankId.value, '');
      assert.equal(await harness.app.__test.historyStore.get(bankId), null);
      assert.equal(await harness.app.__test.historyStore.loadSession(bankId), null);
      same(await harness.app.__test.historyStore.loadPractice(bankId), {});
      await harness.emit('pagehide');
      assert.equal(await harness.app.__test.historyStore.get(bankId), null);
      assert.equal(await harness.app.__test.historyStore.loadSession(bankId), null);
    } finally { harness.dispose(); }
  });

  await test('反向判断题仅修改个人笔记不会反转选项语义或正确答案', async () => {
    const harness = await createHarness();
    try {
      const question = { ...choice('j1', 'judgment', ['B']),
        options: [{ key: 'A', text: '错误' }, { key: 'B', text: '正确' }] };
      const bankId = await saveFixtureBank(harness, [question]);
      await harness.app.openHistory(bankId, 'manage');
      harness.app.editQuestion(harness.app.bankQuestions.value[0]);
      harness.app.__test.editor.value.note = '只增加笔记，不修改判断语义';
      assert.equal(await harness.app.saveQuestionEditor(), true);
      same(harness.app.bankQuestions.value[0].options, question.options);
      same(harness.app.bankQuestions.value[0].correctKeys, ['B']);
      assert.equal(harness.app.bankQuestions.value[0].note, '只增加笔记，不修改判断语义');
      harness.app.restartFullBank(); harness.app.chooseOption('B');
      assert.equal(harness.app.currentAnswer.value.isCorrect, true);
      await harness.app.flushPracticeStatistics();
    } finally { harness.dispose(); }
  });

  await test('导入备份中的多选正确答案反序仍按集合判分', async () => {
    const original = await createHarness();
    const restored = await createHarness();
    try {
      const question = choice('m1', 'multiple', ['B', 'A']);
      const bankId = await saveFixtureBank(original, [question]);
      const bundle = await original.app.exportPreviewBundle('bank');
      assert.ok(bundle);
      same(bundle.banks[0].questions[0].correctKeys, ['B', 'A']);
      await restored.app.onBackupFileChange({ target: { value: 'reversed.json', files: [{ name: 'reversed.json', size: JSON.stringify(bundle).length, async text() { return JSON.stringify(bundle); } }] } });
      assert.equal(await restored.app.confirmBackupRestore(), true);
      await restored.app.openHistory(bankId);
      restored.app.chooseOption('A'); restored.app.chooseOption('B'); restored.app.submitCurrentAnswer();
      same(restored.app.currentAnswer.value.selectedKeys, ['A', 'B']);
      assert.equal(restored.app.currentAnswer.value.isCorrect, true, '答案顺序不同不应误判多选集合');
      await restored.app.flushPracticeStatistics();
    } finally { original.dispose(); restored.dispose(); }
  });

  await test('保存断点被拒绝时学习备份仍包含内存最新草稿，而不是旧断点', async () => {
    const harness = await createHarness();
    try {
      const bankId = await saveFixtureBank(harness, [fill('f1')]);
      const app = harness.app;
      app.restartFullBank(); app.setBlankValue(0, '磁盘旧草稿'); await app.saveSessionNow();
      const instanceId = app.currentSessionItem.value.instanceId;
      app.setBlankValue(0, '未能落盘的最新草稿'); app.toggleCurrentAnswer(); harness.tick(7);
      const store = app.__test.historyStore;
      const originalSave = store.saveSession;
      store.saveSession = async () => { throw new Error('测试拒绝写入断点'); };
      const bundle = await app.exportPreviewBundle('learning');
      assert.ok(bundle, '当前题库已保存时应可抢救内存断点');
      const snapshot = bundle.sessions.find((item) => item.bankId === bankId);
      assert.ok(snapshot, '不能宣称学习备份成功却遗漏本轮');
      same(snapshot.answers[instanceId].blankValues, ['未能落盘的最新草稿']);
      assert.equal(snapshot.everRevealed[instanceId], true);
      assert.equal(snapshot.revealedAnswerInstances[instanceId], true);
      assert.equal(snapshot.elapsedMs, 7000);
      same((await store.loadSession(bankId)).answers[instanceId].blankValues, ['磁盘旧草稿'], '确实未写入，而非测试误把保存失败忽略');
      same(await harness.downloadedJSON(), bundle);
      store.saveSession = originalSave;
    } finally { harness.dispose(); }
  });

  await test('相同文件重复导入复用既有题库，保留本机纠错、笔记、收藏和统计', async () => {
    const harness = await createHarness();
    try {
      const originalQuestions = [choice('s1')];
      const bankId = await saveFixtureBank(harness, originalQuestions, '重复导入.docx');
      const app = harness.app;
      app.restartFullBank(); app.chooseOption('B'); await app.pauseSession();
      const corrected = app.bankQuestions.value.map((question) => ({ ...question,
        correctKeys: ['B'], stem: '本地修订后的题干', note: '不能被重新导入抹掉的笔记', favorite: true }));
      await app.persistBankQuestions(corrected, 0);
      assert.equal(app.getQuestionStatistics('s1').attemptCount, 1);
      // The parser emits the untouched original file again; the content-derived bank ID
      // must find the locally corrected bank rather than overwrite it with this array.
      app.bankQuestions.value = copy(originalQuestions);
      app.fileName.value = '重复导入.docx'; app.importReport.value = report();
      await app.saveCurrentBankToHistory([{ name: '重复导入.docx', questionCount: 1 }]);
      assert.equal(app.currentBankId.value, bankId);
      assert.equal(app.historyEntries.value.length, 1);
      assert.equal(app.bankQuestions.value[0].stem, '本地修订后的题干');
      same(app.bankQuestions.value[0].correctKeys, ['B']);
      assert.equal(app.bankQuestions.value[0].note, '不能被重新导入抹掉的笔记');
      assert.equal(app.bankQuestions.value[0].favorite, true);
      assert.equal(app.getQuestionStatistics('s1').attemptCount, 1);
      assert.equal(app.getQuestionStatistics('s1').wrongCount, 1);
      assert.match(app.historyStatus.value, /相同.*保留/);
    } finally { harness.dispose(); }
  });

  await test('本轮 10 题限制切换题型仍保持，但新轮及切题型固定启用穿插复现', async () => {
    const fixture = [...Array.from({ length: 12 }, (_, index) => fill(`f${index + 1}`)),
      ...Array.from({ length: 12 }, (_, index) => choice(`s${index + 1}`))];
    const harness = await createHarness({ questions: fixture });
    try {
      const app = harness.app;
      app.__test.roundLimit.value = '10'; app.__test.configuredReviewPolicy.value = 'off';
      assert.equal(app.__test.startSession(fixture.map((question) => question.id), 'all', { configured: true }), true);
      assert.equal(app.sessionTotal.value, 10);
      assert.equal(app.__test.reviewPolicy.value, 'inline');
      assert.equal(app.switchPracticeType('choice'), true);
      assert.equal(app.sessionTotal.value, 10);
      assert.equal(app.__test.reviewPolicy.value, 'inline');
      assert.ok(app.__test.sessionItems.value.every((item) => item.questionId.startsWith('s')));
      app.chooseOption('B');
      assert.equal(app.pendingReviewCount.value, 2, '新轮及题型切换必须按默认穿插规则安排复现');
      assert.equal(app.switchPracticeType('fill'), true);
      assert.equal(app.sessionTotal.value, 10);
      assert.equal(app.__test.reviewPolicy.value, 'inline');
      assert.ok(app.__test.sessionItems.value.every((item) => item.questionId.startsWith('f')));
    } finally { harness.dispose(); }
  });

  await test('多文件全部无效仍保留完整失败清单，下次导入重置旧错误报告', async () => {
    const harness = await createHarness();
    try {
      const files = [
        { name: '第一份.doc', size: 0 },
        { name: '第二份.pdf', size: 0 },
        { name: '第三份.txt', size: 10 },
        { name: '第四份.xlsx', size: 31 * 1024 * 1024 }
      ].map((file) => ({ ...file, async arrayBuffer() { throw new Error('校验失败的文件不应进入读取'); } }));
      await harness.app.importFiles(files);
      assert.equal(harness.app.phase.value, 'upload');
      assert.equal(harness.app.bankQuestions.value.length, 0);
      assert.equal(harness.app.historyEntries.value.length, 0);
      assert.ok(harness.app.importError.value);
      assert.ok(harness.app.failedImportReport, '全部失败时也应提供独立完整错误报告');
      const failed = harness.app.failedImportReport.value;
      same(failed.failedFiles.map((item) => item.name), files.map((file) => file.name));
      assert.ok(failed.failedFiles.every((item) => typeof item.reason === 'string' && item.reason.length > 0));
      assert.equal(failed.fileCount, 4);
      assert.match(failed.failedFiles.at(-1).reason, /30 MB/);
      assert.match(html, /v-for="[^"\n]*failedImportReport\.failedFiles/, '上传页需要显示全部失败项，不只显示前三条摘要');
      await harness.app.importFiles([{ name: '新的一份.pdf', size: 0, async arrayBuffer() { throw new Error('不应读取'); } }]);
      same(harness.app.failedImportReport.value.failedFiles.map((item) => item.name), ['新的一份.pdf']);
      assert.equal(harness.app.failedImportReport.value.fileCount, 1);
      assert.equal(harness.app.isImporting.value, false);
    } finally { harness.dispose(); }
  });

  await test('两个页面同时续答时旧写入被乐观锁拒绝，不覆盖新断点且仍能导出自身草稿', async () => {
    const first = await createHarness();
    let second;
    try {
      const bankId = await saveFixtureBank(first, [fill('f1')]);
      first.app.restartFullBank(); first.app.setBlankValue(0, '共同的初始草稿');
      assert.equal(await first.app.saveSessionNow(), true);
      const instanceId = first.app.currentSessionItem.value.instanceId;
      const initialSnapshot = await first.app.__test.historyStore.loadSession(bankId);
      second = await createHarness({ factory: first.factory });
      assert.equal(await second.app.resumeSavedSession(bankId), true);
      first.app.setBlankValue(0, '第一个页面的新草稿');
      assert.equal(await first.app.saveSessionNow(), true);
      const latest = await first.app.__test.historyStore.loadSession(bankId);
      assert.ok(latest.updatedAt > initialSnapshot.updatedAt, '同一时刻写入也必须递增版本');
      second.app.setBlankValue(0, '第二个页面未保存的冲突草稿');
      assert.equal(await second.app.saveSessionNow(), false, '旧版本不能静默覆盖另一页面的更新');
      assert.match(second.app.sessionSaveError.value, /其他标签页|其他页面|断点.*更新/);
      const afterConflict = await first.app.__test.historyStore.loadSession(bankId);
      assert.equal(afterConflict.updatedAt, latest.updatedAt);
      same(afterConflict.answers[instanceId].blankValues, ['第一个页面的新草稿']);
      same(second.app.currentAnswer.value.blankValues, ['第二个页面未保存的冲突草稿'], '拒绝保存不能吞掉本页面草稿');
      const rescued = await second.app.exportPreviewBundle('learning');
      assert.ok(rescued, '冲突页面仍可单独导出内存学习备份');
      same(rescued.sessions.find((snapshot) => snapshot.bankId === bankId).answers[instanceId].blankValues, ['第二个页面未保存的冲突草稿']);
      same((await first.app.__test.historyStore.loadSession(bankId)).answers[instanceId].blankValues, ['第一个页面的新草稿']);
    } finally { first.dispose(); second?.dispose(); }
  });

  await test('旧轮 inline、after-original、off 恢复原队列政策；重开或切题型统一 inline', async () => {
    for (const policy of ['inline', 'after-original', 'off']) {
      const original = await createHarness();
      let resumed;
      try {
        const bankId = await saveFixtureBank(original, Array.from({ length: 6 }, (_, index) => choice(`s${index + 1}`)));
        original.app.restartFullBank(); original.app.chooseOption('B');
        const snapshot = copy(original.app.__test.makeSessionSnapshot());
        snapshot.reviewPolicy = policy;
        await original.app.__test.historyStore.saveSession(snapshot);
        original.dispose();
        resumed = await createHarness({ factory: original.factory });
        assert.equal(await resumed.app.resumeSavedSession(bankId), true);
        assert.equal(resumed.app.reviewPolicy.value, policy, '恢复已有快照不能改掉当时的政策');
        same(resumed.app.__test.sessionItems.value, snapshot.sessionItems, '恢复不能擅自重排既有错题队列');
        same(resumed.app.__test.answers.value, snapshot.answers);
        resumed.app.__test.configuredReviewPolicy.value = policy;
        assert.equal(resumed.app.switchPracticeType('choice'), true);
        assert.equal(resumed.app.reviewPolicy.value, 'inline', '切题型是新一轮，应使用统一的穿插政策');
        assert.equal(resumed.app.pendingReviewCount.value, 0);
        assert.ok(resumed.app.__test.sessionItems.value.every((item) => !item.isReview));
        resumed.app.__test.reviewPolicy.value = policy;
        resumed.app.restartFullBank();
        assert.equal(resumed.app.reviewPolicy.value, 'inline', '重新开始不能继续旧轮的 off 或集中巩固');
      } finally { original.dispose(); resumed?.dispose(); }
    }
  });

  await test('开始、上一题、下一题、跳过与辅助页返回定位题目核心区并收起更多', async () => {
    const harness = await createHarness({ questions: [fill('f1'), fill('f2'), fill('f3')] });
    try {
      const { app } = harness;
      const targets = harness.bindQuizTargets();
      await expectQuizPosition(harness, targets, () => app.restartFullBank(), '开始练习');
      app.setBlankValue(0, '甲'); app.submitCurrentAnswer();
      await expectQuizPosition(harness, targets, () => app.goNext(), '下一题');
      await expectQuizPosition(harness, targets, () => app.goPrevious(), '上一题');
      await expectQuizPosition(harness, targets, () => app.goNext(), '返回下一题');
      await expectQuizPosition(harness, targets, () => app.skipCurrentQuestion(), '跳过未答题');
      assert.equal(app.currentQuestion.value.id, 'f3');
      app.showWrongQuestions(); await harness.settle();
      await expectQuizPosition(harness, targets, () => app.returnFromReference(), '累计错题页返回');
      assert.equal(app.currentQuestion.value.id, 'f3');
      assert.match(html, /ref="quizCore"/, '当前题主体需要稳定的定位锚点');
    } finally { harness.dispose(); }
  });

  await test('继续断点定位当前题，不把用户停留在页面工具区', async () => {
    const original = await createHarness();
    let resumed;
    try {
      const bankId = await saveFixtureBank(original, [choice('s1'), fill('f1')]);
      original.app.restartFullBank(); original.app.chooseOption('A'); original.app.goNext();
      original.app.setBlankValue(0, '需要恢复的草稿'); await original.app.pauseSession();
      resumed = await createHarness({ factory: original.factory });
      const targets = resumed.bindQuizTargets();
      await expectQuizPosition(resumed, targets, () => resumed.app.resumeSavedSession(bankId), '继续断点');
      assert.equal(resumed.app.currentQuestion.value.id, 'f1');
      same(resumed.app.currentAnswer.value.blankValues, ['需要恢复的草稿']);
    } finally { original.dispose(); resumed?.dispose(); }
  });

  await test('编辑草稿、查看或收起答案、提交反馈不改变滚动和焦点', async () => {
    for (const question of [fill('f1'), choice('m1', 'multiple', ['A', 'C']), choice('s1')]) {
      const harness = await createHarness({ questions: [question] });
      try {
        const { app } = harness;
        harness.bindQuizTargets();
        app.quizMoreOpen.value = true; app.showImportReport.value = true;
        harness.clearUI();
        if (question.type === 'fill') app.setBlankValue(0, '甲');
        else if (question.type === 'multiple') app.chooseOption('A');
        app.toggleCurrentAnswer(); app.toggleCurrentAnswer();
        await harness.settle();
        assert.equal(app.quizMoreOpen.value, true, '内容编辑不是导航，不应擅自收起用户展开的工具');
        assert.equal(app.showImportReport.value, true);
        same(harness.uiCalls, [], '草稿与查看答案不能滚动或抢焦点');
        if (question.type === 'multiple') app.chooseOption('C');
        if (question.type === 'single') app.chooseOption('A');
        else app.submitCurrentAnswer();
        await harness.settle();
        assert.equal(app.currentAnswer.value.submitted, true);
        same(harness.uiCalls, [], '提交后反馈应留在当前位置，不主动跳走');
      } finally { harness.dispose(); }
    }
  });

  await test('结果页及首页仍定位页面顶部，过渡完成不误定位旧核心区', async () => {
    const harness = await createHarness({ questions: [choice('s1')] });
    try {
      const { app } = harness;
      // Returning from results now requires a saved bank, just like a real import.
      await saveFixtureBank(harness, [choice('s1')]); app.restartFullBank(); await harness.settle();
      const targets = harness.bindQuizTargets();
      const transitionHandler = html.match(/<transition\b[^>]*@after-enter="([A-Za-z_$][\w$]*)"/)?.[1];
      assert.ok(transitionHandler, '页面切换需要 after-enter 定位函数');
      assert.equal(typeof app[transitionHandler], 'function', '过渡回调必须在 setup 返回中可用');
      await expectQuizPosition(harness, targets, () => app[transitionHandler](), '答题页过渡完成', { closePanels: false });
      app.chooseOption('A'); harness.clearUI(); app.goNext(); await harness.settle();
      assert.equal(app.phase.value, 'result');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'windowScroll').length, 1, '结果页应回到页面顶部');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'scrollIntoView').length, 0);
      same(harness.uiCalls.find((call) => call.kind === 'windowScroll').options, { top: 0, behavior: 'auto' });
      harness.clearUI(); await app.requestNewBank(); await harness.settle();
      assert.equal(app.phase.value, 'upload');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'windowScroll').length, 1, '首页沿用页面顶部定位');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'scrollIntoView').length, 0);
      harness.clearUI(); app[transitionHandler](); await harness.settle();
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'windowScroll').length, 0, '非答题页过渡只聚焦，不重复滚动');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'scrollIntoView').length, 0, '首页过渡不应定位旧答题核心区');
      assert.equal(harness.uiCalls.filter((call) => call.kind === 'focus').length, 1);
    } finally { harness.dispose(); }
  });

  await test('导入直接进入答题并默认收起报告；重复导入有断点时自动续答不清草稿', async () => {
    const fixture = { questions: [fill('f1')], sourceName: '测试正文', skipped: [], notices: ['用于验证报告默认收起'], headerRow: 1 };
    const harness = await createHarness({ parseFixture: fixture });
    try {
      const file = { name: '重复续答.docx', size: 1, async arrayBuffer() { return Uint8Array.of(1).buffer; } };
      await harness.app.importFiles([file]); await harness.settle();
      assert.equal(harness.app.phase.value, 'quiz', '一般成功导入不应先跳到题库管理页');
      assert.equal(harness.app.showImportReport.value, false);
      assert.ok(harness.app.importReport.value.notices.length, '报告内容保留，只是默认折叠');
      assert.equal(harness.app.reviewPolicy.value, 'inline');
      const bankId = harness.app.currentBankId.value;
      const instanceId = harness.app.currentSessionItem.value.instanceId;
      harness.app.setBlankValue(0, '已经填写但未提交'); harness.app.toggleCurrentAnswer();
      harness.tick(17); await harness.app.pauseSession();
      const saved = await harness.app.__test.historyStore.loadSession(bankId);
      await harness.app.importFiles([file]); await harness.settle();
      assert.equal(harness.app.phase.value, 'quiz');
      assert.equal(harness.app.currentBankId.value, bankId);
      assert.equal(harness.app.currentSessionItem.value.instanceId, instanceId);
      same(harness.app.__test.sessionItems.value, saved.sessionItems);
      same(harness.app.currentAnswer.value.blankValues, ['已经填写但未提交']);
      assert.equal(harness.app.currentAnswerRevealed.value, true);
      assert.equal(harness.app.__test.everRevealed.value[instanceId], true);
      assert.equal(harness.app.formattedElapsed.value, '00:17');
      assert.equal(harness.app.getQuestionStatistics(harness.app.currentQuestion.value.id).attemptCount, 0);
      assert.equal(harness.app.showImportReport.value, false);
      assert.equal(harness.app.historyEntries.value.length, 1);
    } finally { harness.dispose(); }
  });

  await test('核心区未渲染或已断开时不定位旧节点，过渡完成再定位当前题', async () => {
    const harness = await createHarness({ questions: [fill('f1')] });
    try {
      const { app } = harness;
      const targets = harness.bindQuizTargets();
      targets.core.isConnected = false;
      harness.clearUI(); app.restartFullBank(); await harness.settle();
      same(harness.uiCalls, [], '过渡期间断开的旧核心区不应被滚动或抢焦点');
      targets.core.isConnected = true;
      await expectQuizPosition(harness, targets, () => app.onPageEntered(), '新核心区渲染后', { closePanels: false });
      app.quizCore.value = null;
      harness.clearUI(); app.onPageEntered(); await harness.settle();
      same(harness.uiCalls, [], '核心区不存在时不应聚焦之前的题目标题');
    } finally { harness.dispose(); }
  });

  await test('复用题库所有题均暂停时仅异常回退管理页，提供取消暂停恢复入口', async () => {
    const fixture = { questions: [fill('f1')], sourceName: '测试正文', skipped: [], notices: [] };
    const harness = await createHarness({ parseFixture: fixture });
    try {
      const file = { name: '全部暂停.docx', size: 1, async arrayBuffer() { return Uint8Array.of(1).buffer; } };
      await harness.app.importFiles([file]);
      assert.equal(harness.app.phase.value, 'quiz');
      const bankId = harness.app.currentBankId.value;
      const paused = harness.app.bankQuestions.value.map((question) => ({ ...question, suspended: true }));
      await harness.app.persistBankQuestions(paused, 0);
      await harness.app.requestNewBank();
      await harness.app.importFiles([file]);
      assert.equal(harness.app.phase.value, 'manage', '没有可练题时不能停在空白答题页');
      assert.match(harness.app.historyStatus.value, /所有题目.*暂停.*取消暂停/);
      assert.equal(harness.app.sessionTotal.value, 0);
      assert.equal(harness.app.bankQuestions.value.length, 1);
      assert.equal(harness.app.bankQuestions.value[0].suspended, true);
      await harness.app.requestNewBank();
      await harness.app.openHistory(bankId);
      assert.equal(harness.app.phase.value, 'manage');
      assert.match(harness.app.historyStatus.value, /取消暂停/);
    } finally { harness.dispose(); }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

if (require.main === module) run();
module.exports = { createHarness, saveFixtureBank, copy, same, choice, fill, report, test };
