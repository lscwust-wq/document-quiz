/* Local-only regression tests for independent, assisted, and legacy statistics. */
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');

const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const mainSource = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(mainSource, 'Application script must exist');
const offset = mainSource.search(/\n\s*createApp\(\{/);
assert.ok(offset > 0, 'Application initialization boundary must exist');
const source = mainSource.slice(0, offset)
  + '\nglobalThis.__statistics = { normalizePracticeAnswerSnapshot, normalizePracticeStatistics, applyPracticeAttempt };\n})();';
const sandbox = { console, Vue: {}, Date, setTimeout, clearTimeout };
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: htmlPath });
const { normalizePracticeAnswerSnapshot: snapshot, normalizePracticeStatistics: normalize,
  applyPracticeAttempt: apply } = sandbox.__statistics;
const copy = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected) => assert.deepEqual(copy(actual), copy(expected));
const attempt = (isCorrect, extra = {}) => ({ isCorrect, selectedKeys: [isCorrect ? 'A' : 'B'],
  blankValues: [], blankResults: [], isReview: false, assisted: false, ...extra });
const freeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
function valid(row) {
  for (const field of ['attemptCount', 'wrongCount', 'reviewCount', 'independentAttemptCount',
    'independentCorrectCount', 'assistedAttemptCount', 'assistedCorrectCount',
    'legacyAttemptCount', 'lastAnsweredAt', 'correctStreak', 'legacyCorrectStreak']) {
    assert.ok(Number.isSafeInteger(row[field]) && row[field] >= 0, `${field} must be a nonnegative safe integer`);
  }
  assert.equal(row.independentAttemptCount + row.assistedAttemptCount + row.legacyAttemptCount, row.attemptCount);
  assert.ok(row.wrongCount <= row.attemptCount);
  assert.ok(row.reviewCount <= row.attemptCount);
  assert.ok(row.independentCorrectCount <= row.independentAttemptCount);
  assert.ok(row.assistedCorrectCount <= row.assistedAttemptCount);
  assert.ok(row.independentCorrectCount + row.assistedCorrectCount <= row.attemptCount - row.wrongCount);
  assert.ok(row.independentAttemptCount - row.independentCorrectCount
    + row.assistedAttemptCount - row.assistedCorrectCount <= row.wrongCount);
  assert.ok(row.correctStreak <= 2 && row.legacyCorrectStreak <= 2);
}
let passed = 0;
function test(name, run) {
  run(); passed += 1; console.log(`PASS ${name}`);
}

test('legacy totals remain unclassified and legacy streak is not independent mastery', () => {
  const old = { q1: { attemptCount: 5, wrongCount: 2, reviewCount: 3, correctStreak: 2,
    lastAnsweredAt: 123, lastWrongAnswer: { selectedKeys: ['B'] } } };
  const migrated = normalize(old).q1;
  valid(migrated);
  assert.equal(migrated.attemptCount, 5);
  assert.equal(migrated.wrongCount, 2);
  assert.equal(migrated.reviewCount, 3);
  assert.equal(migrated.legacyAttemptCount, 5);
  assert.equal(migrated.independentAttemptCount, 0);
  assert.equal(migrated.independentCorrectCount, 0);
  assert.equal(migrated.correctStreak, 0);
  assert.equal(migrated.legacyCorrectStreak, 2);
  same(normalize({ q1: migrated }).q1, migrated);
  assert.equal(old.q1.correctStreak, 2);
});

test('new attempts classify without changing legacy totals or fabricating old correct results', () => {
  const old = { q1: { attemptCount: 10, wrongCount: 6, correctStreak: 1 } };
  const independent = apply(old, 'q1', attempt(true)).q1;
  valid(independent);
  assert.equal(independent.legacyAttemptCount, 10);
  assert.equal(independent.independentAttemptCount, 1);
  assert.equal(independent.independentCorrectCount, 1);
  assert.equal(independent.correctStreak, 1);
  assert.equal(independent.legacyCorrectStreak, 1);
  const assisted = apply({ q1: independent }, 'q1', attempt(false, { assisted: true })).q1;
  valid(assisted);
  assert.equal(assisted.attemptCount, 12);
  assert.equal(assisted.wrongCount, 7);
  assert.equal(assisted.assistedAttemptCount, 1);
  assert.equal(assisted.assistedCorrectCount, 0);
  assert.equal(assisted.legacyAttemptCount, 10);
});

test('viewing an answer breaks the consecutive independent-correct chain even when submitted correctly', () => {
  let rows = apply({}, 'q1', attempt(true));
  assert.equal(rows.q1.correctStreak, 1);
  rows = apply(rows, 'q1', attempt(true, { assisted: true, isReview: true }));
  assert.equal(rows.q1.correctStreak, 0);
  rows = apply(rows, 'q1', attempt(true, { isReview: true }));
  valid(rows.q1);
  assert.equal(rows.q1.correctStreak, 1);
  assert.equal(rows.q1.independentAttemptCount, 2);
  assert.equal(rows.q1.independentCorrectCount, 2);
  assert.equal(rows.q1.assistedAttemptCount, 1);
  assert.equal(rows.q1.assistedCorrectCount, 1);
  assert.equal(rows.q1.reviewCount, 2);
});

test('two independent correct reviews consolidate while repeated errors never do', () => {
  let rows = apply({}, 'q1', attempt(false));
  for (let index = 0; index < 4; index += 1) {
    rows = apply(rows, 'q1', attempt(false, { isReview: true, assisted: index % 2 === 0 }));
    assert.equal(rows.q1.correctStreak, 0);
  }
  rows = apply(rows, 'q1', attempt(true, { isReview: true }));
  rows = apply(rows, 'q1', attempt(true, { isReview: true }));
  assert.equal(rows.q1.correctStreak, 2);
  rows = apply(rows, 'q1', attempt(true, { isReview: true }));
  assert.equal(rows.q1.correctStreak, 2);
  rows = apply(rows, 'q1', attempt(false, { isReview: true, assisted: true }));
  valid(rows.q1);
  assert.equal(rows.q1.correctStreak, 0);
  assert.equal(rows.q1.wrongCount, 6);
  assert.equal(rows.q1.attemptCount, 9);
});

test('wrong snapshots preserve review/assisted flags and never alias source arrays', () => {
  const raw = attempt(false, { assisted: true, isReview: true,
    selectedKeys: ['B', null, 'not-a-key'], blankValues: ['草稿', null], blankResults: [false, true] });
  const stored = apply({}, 'q1', raw).q1.lastWrongAnswer;
  raw.selectedKeys[0] = 'A'; raw.blankValues[0] = '后来修改'; raw.blankResults[0] = true;
  same(stored, { selectedKeys: ['B'], blankValues: ['草稿', ''], blankResults: [false, true],
    assisted: true, isReview: true });
  assert.equal(snapshot({ assisted: 'true', isReview: 1 }).assisted, false);
  assert.equal(snapshot({ assisted: 'true', isReview: 1 }).isReview, false);
  assert.equal(snapshot(null), null);
});

test('frozen previous statistics and attempt snapshots are not mutated', () => {
  const previous = freeze({ q1: apply({}, 'q1', attempt(false)).q1 });
  const before = copy(previous);
  const next = apply(previous, 'q2', freeze(attempt(false, { isReview: true, assisted: true })));
  same(previous, before);
  assert.notEqual(next, previous);
  assert.notEqual(next.q1, previous.q1);
  assert.notEqual(next.q1.lastWrongAnswer, previous.q1.lastWrongAnswer);
  assert.notEqual(next.q1.lastWrongAnswer.selectedKeys, previous.q1.lastWrongAnswer.selectedKeys);
  const afterCorrect = apply(next, 'q1', attempt(true));
  same(afterCorrect.q1.lastWrongAnswer, next.q1.lastWrongAnswer);
  assert.notEqual(afterCorrect.q1.lastWrongAnswer, next.q1.lastWrongAnswer);
});

test('invalid and inconsistent counters normalize conservatively with coherent classification totals', () => {
  const raw = {
    q1: { attemptCount: 4, wrongCount: 99, reviewCount: 20, correctStreak: 99,
      independentAttemptCount: Number.MAX_SAFE_INTEGER, independentCorrectCount: 3,
      assistedAttemptCount: 7, assistedCorrectCount: 5, legacyAttemptCount: 99 },
    q2: { attemptCount: 4, wrongCount: 1, independentAttemptCount: 4, independentCorrectCount: 0,
      assistedAttemptCount: 4, assistedCorrectCount: 2, legacyAttemptCount: 0 },
    q3: { attemptCount: Infinity, wrongCount: -4, reviewCount: 1.3, correctStreak: NaN,
      independentAttemptCount: '4', assistedAttemptCount: -2, lastAnsweredAt: Infinity },
    q0: {}, q01: {}, other: {}, q4: null, q5: [],
    q6: Object.defineProperty({}, 'attemptCount', { get() { throw new Error('unreadable'); } })
  };
  const normalized = normalize(raw);
  same(Object.keys(normalized), ['q1', 'q2', 'q3']);
  Object.values(normalized).forEach(valid);
  assert.equal(normalized.q1.wrongCount, 4);
  assert.equal(normalized.q1.independentCorrectCount, 0);
  assert.equal(normalized.q1.reviewCount, 4);
  assert.equal(normalized.q2.legacyAttemptCount, 1);
  same(normalize(normalized), normalized);
});

test('safe-integer saturation cannot overflow totals or break the classification partition', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  let rows = normalize({ q1: { attemptCount: maximum - 1, wrongCount: 0,
    independentAttemptCount: maximum - 1, independentCorrectCount: maximum - 1,
    assistedAttemptCount: 0, assistedCorrectCount: 0, legacyAttemptCount: 0, correctStreak: 2 } });
  rows = apply(rows, 'q1', attempt(false, { assisted: true, isReview: true }));
  valid(rows.q1);
  assert.equal(rows.q1.attemptCount, maximum);
  assert.equal(rows.q1.assistedAttemptCount, 1);
  assert.equal(rows.q1.wrongCount, 1);
  const atCapacity = copy(rows.q1);
  rows = apply(rows, 'q1', attempt(false, { assisted: true, isReview: true }));
  valid(rows.q1);
  for (const field of ['attemptCount', 'wrongCount', 'reviewCount', 'independentAttemptCount',
    'independentCorrectCount', 'assistedAttemptCount', 'assistedCorrectCount', 'legacyAttemptCount']) {
    assert.equal(rows.q1[field], atCapacity[field]);
  }
  same(normalize(rows), rows);
});

test('invalid keys, attempts, proxies and hostile getters do not write or throw', () => {
  const previous = apply({}, 'q1', attempt(true));
  for (const key of ['q0', 'q01', '__proto__', null, 1]) same(apply(previous, key, attempt(false)), previous);
  for (const raw of [null, [], '', 1, { isCorrect: 'true' },
    Object.defineProperty({}, 'isCorrect', { get() { throw new Error('unreadable'); } })]) {
    same(apply(previous, 'q1', raw), previous);
  }
  for (const raw of [null, [], '', 1, new Proxy({}, { ownKeys() { throw new Error('unreadable'); } })]) {
    same(normalize(raw), {});
  }
  assert.equal(snapshot(Object.defineProperty({}, 'selectedKeys', { get() { throw new Error('unreadable'); } })), null);
});

test('normalization is idempotent across mixed legacy and new randomized data', () => {
  let seed = 917;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed % 20; };
  for (let index = 0; index < 150; index += 1) {
    const raw = { attemptCount: random(), wrongCount: random(), reviewCount: random(), correctStreak: random() };
    if (index % 2) Object.assign(raw, { independentAttemptCount: random(), independentCorrectCount: random(),
      assistedAttemptCount: random(), assistedCorrectCount: random(), legacyAttemptCount: random() });
    const rows = normalize({ q1: raw });
    valid(rows.q1);
    same(normalize(rows), rows);
  }
});

console.log(`\n${passed} local preview statistics tests passed.`);
