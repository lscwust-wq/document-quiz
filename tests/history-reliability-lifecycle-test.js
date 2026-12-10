/* Mobile/background checkpoint regressions. Runs actual app code with the
 * existing zero-dependency virtual clock and memory-only persistence adapters.
 * Never reads or modifies a browser database. */
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
assert.match(html, /factory\.open\(databaseName,\s*3\)/, 'background saving must not upgrade the IndexedDB schema');
const snapshotFields = ['schemaVersion', 'bankId', 'bankRevision', 'sessionItems', 'answers', 'currentIndex', 'sessionMode',
  'startedAt', 'endedAt', 'elapsedMs', 'reviewPolicy', 'roundLimit', 'shuffleQuestions', 'originalQuestionIds',
  'everRevealed', 'revealedAnswerInstances', 'nextSessionInstance', 'updatedAt'].sort();
const prefix = fs.readFileSync(path.join(__dirname, 'auto-next-test.js'), 'utf8').split('let passed = 0, failed = 0;')[0];
const moduleShim = { exports: {} };
vm.runInNewContext(prefix + '\nmodule.exports = { harness, question, submitCorrect };', {
  require, console, module: moduleShim, process: { argv: ['node', 'test', htmlPath] },
  Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, DOMException, Error, Blob, structuredClone
}, { filename: 'history-lifecycle-memory-adapter.js' });
const { harness, question, submitCorrect } = moduleShim.exports;
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
let passed = 0, failed = 0;

async function test(name, run) {
  const fixtures = [];
  const create = async (...args) => {
    const h = await harness(...args);
    const realSave = h.app.__test.historyStore.saveSession;
    h.saveCalls = [];
    h.app.__test.historyStore.saveSession = async (...args) => {
      h.saveCalls.push(plain(args[0])); return realSave(...args);
    };
    fixtures.push(h); return h;
  };
  try { await run(create); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  finally { for (const h of fixtures) h.dispose(); }
}

(async () => {
  await test('hidden flushes an unanswered fill draft before the 180ms debounce', async create => {
    const h = await create([question('fill', 'fill'), question('next')]);
    h.app.setBlankValue(0, '尚未提交的草稿');
    assert.equal(h.memory.session, undefined);
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 1);
    const answer = h.memory.session.answers[h.app.currentSessionItem.value.instanceId];
    assert.deepEqual(plain(answer.blankValues), ['尚未提交的草稿']);
    assert.equal(answer.submitted, false);
    assert.deepEqual(plain(h.memory.statistics), {});
    await h.advance(179);
    assert.equal(h.saveCalls.length, 1, 'flushing removes the obsolete debounced save');
  });

  await test('hidden flushes a multiple-choice selection without submitting or grading it', async create => {
    const h = await create([question('multi', 'multiple'), question('next')]);
    h.app.chooseOption('A'); h.app.chooseOption('C');
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 1);
    const answer = h.memory.session.answers[h.app.currentSessionItem.value.instanceId];
    assert.deepEqual(plain(answer.selectedKeys), ['A', 'C']);
    assert.equal(answer.submitted, false);
    assert.equal(h.app.correctCount.value + h.app.wrongCount.value, 0);
    assert.deepEqual(plain(h.memory.statistics), {});
  });

  await test('hidden captures a just-correct answer, cancels auto-next, and never re-counts statistics', async create => {
    const h = await create([question('one'), question('two')]);
    submitCorrect(h.app); await h.settle();
    assert.equal(h.app.autoNextSeconds.value, 1);
    const before = plain(h.memory.statistics);
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 1);
    assert.equal(h.app.autoNextSeconds.value, 0);
    const saved = h.memory.session;
    assert.equal(saved.currentIndex, 0);
    assert.equal(saved.answers[h.app.currentSessionItem.value.instanceId].isCorrect, true);
    assert.equal(saved.answers[h.app.currentSessionItem.value.instanceId].submitted, true);
    assert.deepEqual(Object.keys(saved).sort(), snapshotFields, 'checkpoint fields stay in the existing schema');
    assert.equal(saved.schemaVersion, 1);
    await h.advance(1000);
    assert.equal(h.app.currentIndex.value, 0, 'old correct-answer timer cannot advance in the background');
    assert.equal(h.app.correctCount.value, 1);
    assert.deepEqual(plain(h.memory.statistics), before);
    assert.ok(!Object.keys(saved).some(key => /visibility|background|autonext|countdown/i.test(key)));
  });

  await test('hidden captures a just-wrong answer and existing review queue without extra attempts', async create => {
    const h = await create([question('one'), question('two')]);
    h.app.chooseOption('B'); await h.settle();
    const items = plain(h.app.__test.sessionItems.value);
    const stats = plain(h.memory.statistics);
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 1);
    assert.deepEqual(plain(h.memory.session.sessionItems), items);
    assert.equal(h.memory.session.answers[h.app.currentSessionItem.value.instanceId].isCorrect, false);
    assert.equal(h.app.wrongCount.value, 1);
    assert.deepEqual(plain(h.memory.statistics), stats);
  });

  await test('becoming visible does not save, navigate, or rearm a cancelled countdown', async create => {
    const h = await create([question('one'), question('two')]);
    submitCorrect(h.app); h.context.document.hidden = true; await h.emit('visibilitychange');
    const calls = h.saveCalls.length;
    h.context.document.hidden = false; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, calls);
    assert.equal(h.app.autoNextSeconds.value, 0);
    await h.advance(1000); assert.equal(h.app.currentIndex.value, 0);
  });

  await test('hidden with no active round does not create a checkpoint', async create => {
    const h = await create();
    await h.app.requestNewBank(); await h.settle();
    assert.equal(h.app.__test.sessionItems.value.length, 0);
    h.saveCalls.length = 0;
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 0);
  });

  await test('hidden after settlement does not rewrite the ended round', async create => {
    const h = await create([question('only')]);
    submitCorrect(h.app); h.app.goNext(); await h.settle();
    assert.equal(h.app.phase.value, 'result');
    const ended = plain(h.memory.session);
    h.saveCalls.length = 0;
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 0);
    assert.deepEqual(plain(h.memory.session), ended);
  });

  await test('background save failure keeps drafts and failed-save warning, without reporting success', async create => {
    const h = await create([question('fill', 'fill'), question('next')]);
    h.app.setBlankValue(0, '保留草稿'); h.memory.failSave = true;
    h.context.document.hidden = true; await h.emit('visibilitychange');
    assert.equal(h.saveCalls.length, 1);
    assert.equal(h.app.currentAnswer.value.blankValues[0], '保留草稿');
    assert.equal(h.app.phase.value, 'quiz');
    assert.match(h.app.sessionSaveError.value, /无法保存|fixture save failure/);
    assert.notEqual(h.app.sessionSaveStatus.value, '本轮已保存');
    assert.equal(h.app.currentAnswer.value.submitted, false);
  });

  console.log(`\nHistory lifecycle reliability: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
