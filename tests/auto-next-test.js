/* Correct-answer auto-next contracts. Uses a deterministic virtual clock and
 * memory-only persistence adapters: no real browser data, files or network. */
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(source, 'application script exists');
const boundary = source.lastIndexOf('\n          return {\n');
assert.ok(boundary > source.indexOf('createApp({'), 'application setup boundary exists');
const instrumented = source.slice(0, boundary) + source.slice(boundary).replace('\n          return {\n',
  '\n          return { __test: { historyStore, sessionItems, answers, startedAt, endedAt, everRevealed, originalQuestionIds, startSession, applyPracticeAttempt },\n');
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepEqual(copy(actual), copy(expected), message);
const question = (id, type = 'single') => type === 'fill'
  ? { id, type, stem: `${id}答案是（____）`, explanation: '测试解析', options: [], correctKeys: [], blankAnswers: [['甲']] }
  : { id, type, stem: `${id}自动下一题测试`, explanation: '测试解析',
    options: [{ key: 'A', text: type === 'judgment' ? '正确' : '甲' }, { key: 'B', text: type === 'judgment' ? '错误' : '乙' },
      ...(type === 'judgment' ? [] : [{ key: 'C', text: '丙' }])],
    correctKeys: type === 'multiple' ? ['A', 'C'] : ['A'] };

async function harness(questions = [question('one'), question('two'), question('three')], memory = {}) {
  let now = 1700000000000, sequence = 0, notifying = false, confirmations = true;
  const tasks = new Map(), watchers = [], mounted = [], unmounted = [], listeners = new Map();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Element {
    constructor(tagName = 'DIV') { this.tagName = tagName; this.isConnected = true; this.isContentEditable = false; }
    focus() {} scrollIntoView() {} click() {} remove() {} appendChild() {} setAttribute() {}
  }
  function addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); }
  function removeEventListener(name, callback) { listeners.get(name)?.delete(callback); }
  function schedule(callback, delay = 0, interval = 0) {
    const id = ++sequence;
    tasks.set(id, { callback, due: now + Number(delay || 0), interval }); return id;
  }
  const clear = id => tasks.delete(id);
  const resolve = value => Array.isArray(value) ? value.map(resolve) : typeof value === 'function' ? value() : value?.value;
  function notify() {
    if (notifying) return;
    notifying = true;
    try {
      for (let round = 0; round < 25; round++) {
        let changed = false;
        for (const watcher of [...watchers]) {
          const next = resolve(watcher.sources), key = JSON.stringify(next);
          if (key !== watcher.key) {
            const previous = watcher.previous; watcher.previous = copy(next); watcher.key = key;
            watcher.callback(next, previous); changed = true;
          }
        }
        if (!changed) break;
        if (round === 24) throw new Error('watchers failed to settle');
      }
    } finally { notifying = false; }
  }
  const context = {
    console, Date: Clock, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, DOMException, Error, Blob, structuredClone,
    HTMLElement: Element,
    setTimeout: (callback, delay) => schedule(callback, delay), clearTimeout: clear,
    setInterval: (callback, delay) => schedule(callback, delay, Number(delay || 1)), clearInterval: clear,
    document: { hidden: false, body: new Element('BODY'), getElementById: () => null,
      createElement: tag => new Element(tag.toUpperCase()), addEventListener, removeEventListener },
    window: {
      indexedDB: { open() { throw new Error('test must use its memory-only persistence adapter'); } },
      confirm: () => confirmations, scrollTo() {}, matchMedia: () => ({ matches: true }),
      setTimeout: (callback, delay) => schedule(callback, delay), clearTimeout: clear,
      setInterval: (callback, delay) => schedule(callback, delay, Number(delay || 1)), clearInterval: clear,
      addEventListener, removeEventListener
    },
    fetch() { throw new Error('automatic navigation tests must not make network requests'); }
  };
  context.Vue = {
    ref(initial) {
      let value = initial;
      return { get value() { return value; }, set value(next) { value = next; notify(); } };
    },
    computed: getter => ({ get value() { return getter(); } }),
    watch(sources, callback, options = {}) {
      const initial = resolve(sources), watcher = { sources, callback, previous: copy(initial), key: JSON.stringify(initial) };
      watchers.push(watcher); if (options.immediate) callback(initial, undefined);
      return () => { const index = watchers.indexOf(watcher); if (index >= 0) watchers.splice(index, 1); };
    },
    onMounted: callback => mounted.push(callback), onBeforeUnmount: callback => unmounted.push(callback),
    nextTick: callback => Promise.resolve().then(callback),
    createApp: definition => ({ mount() { context.app = definition.setup(); } })
  };
  vm.createContext(context); vm.runInContext(instrumented, context, { filename: htmlPath });
  const app = context.app, store = app.__test.historyStore;
  const report = { sourceName: 'fixture', fileCount: 1, skipped: [], notices: [], failedFiles: [] };
  memory.bank ||= { schemaVersion: 1, id: 'auto-next-fixture', title: '自动翻题测试', createdAt: now, importedAt: now,
    files: [{ name: 'fixture.docx', questionCount: questions.length }], questions: copy(questions), report };
  memory.statistics ||= {};
  store.list = async () => [{ id: memory.bank.id, title: memory.bank.title, questionCount: memory.bank.questions.length }];
  store.listSessions = async () => memory.session ? [copy(memory.session)] : [];
  store.listSessionIndex = async () => ({ sessions: memory.session ? [copy(memory.session)] : [], issues: [] });
  store.get = async () => copy(memory.bank);
  store.loadPractice = async () => copy(memory.statistics);
  store.loadSession = async () => copy(memory.session || null);
  store.saveSession = async snapshot => {
    if (memory.failSave) throw new Error('fixture save failure');
    memory.session = copy(snapshot); return copy(snapshot);
  };
  store.recordPracticeAttempt = async (_bankId, key, attempt) => {
    memory.statistics = copy(app.__test.applyPracticeAttempt(memory.statistics, key, attempt)); return copy(memory.statistics);
  };
  for (const callback of mounted) await callback();
  app.pageHeading.value = new Element('H1'); app.quizCore.value = new Element('ARTICLE');
  app.bankQuestions.value = copy(memory.bank.questions); app.fileName.value = memory.bank.title; app.importReport.value = copy(report);
  app.currentBankId.value = memory.bank.id; app.bankStatistics.value = copy(memory.statistics); app.restartFullBank();
  async function settle() {
    notify();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    notify();
  }
  await settle();
  return {
    app, context, memory, tasks,
    confirm(value) { confirmations = value; },
    settle,
    async advance(milliseconds) {
      const target = now + milliseconds; let count = 0;
      await settle();
      while (true) {
        const next = [...tasks.entries()].filter(([, task]) => task.due <= target).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
        if (!next) break;
        if (++count > 2000) throw new Error('runaway virtual timer');
        const [id, task] = next; now = task.due;
        if (task.interval) task.due += task.interval; else tasks.delete(id);
        await task.callback(); await settle();
      }
      now = target; await settle();
    },
    async emit(name) { for (const callback of [...(listeners.get(name) || [])]) await callback({}); await settle(); },
    async unmount() { for (const callback of unmounted) await callback(); tasks.clear(); },
    dispose() { tasks.clear(); }
  };
}

function submitCorrect(app) {
  if (app.currentQuestion.value.type === 'fill') { app.setBlankValue(0, '甲'); app.submitCurrentAnswer(); }
  else {
    for (const key of app.currentQuestion.value.correctKeys) app.chooseOption(key);
    if (app.currentQuestion.value.type === 'multiple') app.submitCurrentAnswer();
  }
}
let passed = 0, failed = 0;
async function test(name, callback) {
  const all = [];
  const create = async (...args) => { const fixture = await harness(...args); all.push(fixture); return fixture; };
  try { await callback(create); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  finally { all.forEach(fixture => fixture.dispose()); }
}

async function run() {
  await test('visible cancellable correct-answer notice exists in template', async () => {
    assert.match(html, /@click="cancelAutoNext"/);
    assert.match(html, /autoNextSeconds/);
  });
  for (const type of ['single', 'multiple', 'judgment', 'fill']) {
    await test(`${type}: correctly submitted at 0ms stays until 1000ms, then advances exactly one`, async create => {
      const h = await create([question('one', type), question('two'), question('three')]), { app } = h;
      submitCorrect(app); await h.settle();
      assert.equal(app.currentAnswer.value.isCorrect, true); assert.equal(app.autoNextSeconds.value, 1);
      await h.advance(999); assert.equal(app.currentIndex.value, 0);
      await h.advance(1); assert.equal(app.currentIndex.value, 1); assert.equal(app.autoNextSeconds.value, 0);
      assert.equal(app.correctCount.value, 1); await h.advance(6000); assert.equal(app.currentIndex.value, 1);
    });
  }
  await test('incorrect answers stay for review and unsubmitted multi-selection never arms', async create => {
    const h = await create(), { app } = h; app.chooseOption('B'); await h.advance(12000);
    assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0); assert.equal(app.wrongCount.value, 1);
    const multi = await create([question('one', 'multiple'), question('two')]);
    multi.app.chooseOption('A'); multi.app.chooseOption('C'); await multi.advance(10000);
    assert.equal(multi.app.currentIndex.value, 0); assert.equal(multi.app.currentAnswer.value.submitted, false);
    assert.equal(multi.app.autoNextSeconds.value, 0);
  });
  await test('repeat submits neither recount nor restart the one-second deadline', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500);
    app.submitCurrentAnswer(); app.chooseOption('A'); await h.advance(499); assert.equal(app.currentIndex.value, 0);
    await h.advance(1); assert.equal(app.currentIndex.value, 1); assert.equal(app.correctCount.value, 1);
  });
  await test('last correct answer enters results only after one second', async create => {
    const h = await create([question('only')]), { app } = h; submitCorrect(app);
    await h.advance(999); assert.equal(app.phase.value, 'quiz');
    await h.advance(1); assert.equal(app.phase.value, 'result'); assert.equal(app.correctCount.value, 1);
    await h.advance(10000); assert.equal(app.phase.value, 'result');
  });
  await test('manual next and previous cancel old timers, revisiting correct answers does not rearm', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500); app.goNext();
    await h.advance(1000); assert.equal(app.currentIndex.value, 1);
    app.goPrevious(); await h.advance(5000); assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0);
    app.goNext(); submitCorrect(app); await h.advance(500); app.goPrevious(); await h.advance(5000);
    assert.equal(app.currentIndex.value, 0); assert.equal(app.correctCount.value, 2);
  });
  await test('manual skip after a cancelled correct countdown cannot inherit a stale jump', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500); app.goNext(); app.skipCurrentQuestion();
    assert.equal(app.currentIndex.value, 2); await h.advance(5000); assert.equal(app.currentIndex.value, 2);
    assert.equal(app.currentAnswer.value.submitted, false);
  });
  await test('stay-on-question action cancels without changing grade or statistics', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500);
    const before = copy({ stats: app.bankStatistics.value, answers: app.__test.answers.value, items: app.__test.sessionItems.value });
    app.cancelAutoNext(); await h.advance(10000); assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0);
    same({ stats: app.bankStatistics.value, answers: app.__test.answers.value, items: app.__test.sessionItems.value }, before);
  });
  await test('leaving to wrong-question tools and returning does not restart a countdown', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500);
    app.showWrongQuestions(); await h.advance(5000); assert.equal(app.phase.value, 'wrongs');
    app.returnFromReference(); await h.advance(5000); assert.equal(app.phase.value, 'quiz');
    assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0);
  });
  await test('opening optional panels cancels automatic navigation while the user reads tools', async create => {
    for (const property of ['quizMoreOpen', 'showImportReport']) {
      const h = await create(), { app } = h; submitCorrect(app); await h.advance(500); app[property].value = true;
      await h.advance(5000); assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0, property);
    }
  });
  await test('pausing saves a correct answer but no pending countdown; resume requires explicit next', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500);
    assert.equal(await app.pauseSession(), true); assert.equal(app.phase.value, 'upload');
    await h.advance(10000); assert.equal(app.currentIndex.value, 0);
    assert.equal(await app.resumeSavedSession(h.memory.bank.id), true); await h.advance(10000);
    assert.equal(app.phase.value, 'quiz'); assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0);
    assert.equal(app.currentAnswer.value.isCorrect, true); assert.equal(app.correctCount.value, 1);
    assert.ok(!Object.keys(h.memory.session).some(key => /autonext|countdown/i.test(key)), 'transient timers must not change persisted schema');
  });
  await test('pause or manage save failure retains original question without a delayed jump', async create => {
    for (const action of ['pauseSession', 'openManage']) {
      const h = await create(), { app } = h; submitCorrect(app); h.memory.failSave = true;
      assert.equal(await app[action](), false); await h.advance(5000);
      assert.equal(app.phase.value, 'quiz'); assert.equal(app.currentIndex.value, 0); assert.equal(app.autoNextSeconds.value, 0);
      assert.equal(app.currentAnswer.value.isCorrect, true);
    }
  });
  await test('hidden/pagehide lifecycle and unmount clear pending navigation', async create => {
    for (const event of ['visibilitychange', 'pagehide', 'unmount']) {
      const h = await create(), { app } = h; submitCorrect(app); await h.advance(500);
      if (event === 'unmount') await h.unmount();
      else { if (event === 'visibilitychange') h.context.document.hidden = true; await h.emit(event); }
      await h.advance(10000); assert.equal(app.currentIndex.value, 0, event); assert.equal(app.autoNextSeconds.value, 0, event);
    }
  });
  await test('fresh rounds and type switches replace countdown identity without a stale jump', async create => {
    const h = await create(), { app } = h; submitCorrect(app); await h.advance(500); app.restartFullBank();
    assert.equal(app.currentAnswer.value.submitted, false); await h.advance(5000); assert.equal(app.currentIndex.value, 0);
    submitCorrect(app); await h.advance(500); app.switchPracticeType('choice');
    await h.advance(5000); assert.equal(app.currentIndex.value, 0); assert.equal(app.currentAnswer.value.submitted, false);
  });
  await test('review attempts remain independent and auto-next never stops retrying prematurely', async create => {
    const h = await create([question('only')]), { app } = h;
    app.chooseOption('B'); assert.equal(app.sessionTotal.value, 3); await h.advance(5000); assert.equal(app.currentIndex.value, 0);
    app.goNext(); const firstReview = app.currentSessionItem.value.instanceId; submitCorrect(app); await h.advance(1000);
    assert.notEqual(app.currentSessionItem.value.instanceId, firstReview); assert.equal(app.phase.value, 'quiz');
    assert.equal(app.currentAnswer.value.submitted, false); submitCorrect(app); await h.advance(1000);
    assert.equal(app.phase.value, 'result'); assert.equal(app.correctCount.value, 2); assert.equal(app.wrongCount.value, 1);
    assert.equal(app.getQuestionStatistics('only').correctStreak, 2);
  });
  console.log(`\nAuto-next contracts: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}
run().catch(error => { console.error(error); process.exitCode = 1; });
