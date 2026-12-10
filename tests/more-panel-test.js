/*
 * Static contracts for the local preview's optional More panel.
 * More-panel hierarchy and pause styling contracts. The question-review flow
 * legitimately changes management UI/handlers; configuration and learning core
 * remain frozen to their pre-review baseline captured on 2026-10-16.
 * Run: node work/more-panel-test.js [local-preview/index.html]
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const htmlPath = path.resolve(process.argv[2] || 'dist/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const BASELINE = Object.freeze({
  configuration: '338b647f9269944fd7763a2c8ed74b7460e10471775ec5d641a3d290b78ce6bd',
  learningCore: 'd868fd664aff1a0426e8c503f876e712a812cfd3476699183b0eaf90946ca32c'
});
const tagPattern = /<\/?([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function attributes(token) {
  const attrs = {};
  const inside = token.replace(/^<\/?[\w:-]+/, '').replace(/\/?\s*>$/, '');
  const expression = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of inside.matchAll(expression)) attrs[match[1]] = match[2] ?? match[3] ?? match[4] ?? '';
  return attrs;
}
function findElement(source, predicate) {
  const scan = new RegExp(tagPattern.source, 'gi');
  let match;
  while ((match = scan.exec(source))) {
    if (match[0].startsWith('</') || !predicate(match[1].toLowerCase(), attributes(match[0]))) continue;
    const start = match.index;
    if (voidTags.has(match[1].toLowerCase()) || /\/\s*>$/.test(match[0])) return { start, end: scan.lastIndex, source: match[0] };
    const name = match[1].toLowerCase();
    let depth = 1;
    while ((match = scan.exec(source))) {
      if (match[1].toLowerCase() !== name) continue;
      depth += match[0].startsWith('</') ? -1 : 1;
      if (depth === 0) return { start, end: scan.lastIndex, source: source.slice(start, scan.lastIndex) };
    }
    throw new Error(`Unclosed ${name} element`);
  }
  throw new Error('Expected element was not found');
}
function parse(source) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null, start: 0, end: source.length, source };
  const stack = [root];
  for (const match of source.matchAll(new RegExp(tagPattern.source, 'gi'))) {
    const tag = match[1].toLowerCase();
    if (match[0].startsWith('</')) {
      const current = stack.pop();
      assert.equal(current?.tag, tag, `Balanced markup required around ${tag}`);
      current.end = match.index + match[0].length;
      current.source = source.slice(current.start, current.end);
      continue;
    }
    const node = { tag, attrs: attributes(match[0]), children: [], parent: stack.at(-1), start: match.index,
      end: match.index + match[0].length, source: match[0] };
    stack.at(-1).children.push(node);
    if (!voidTags.has(tag) && !/\/\s*>$/.test(match[0])) stack.push(node);
  }
  assert.equal(stack.length, 1, 'All panel elements must be closed');
  return root.children[0];
}
const descendants = (node, predicate) => node.children.flatMap((child) => [
  ...(predicate(child) ? [child] : []), ...descendants(child, predicate)
]);
const byTag = (node, tag) => descendants(node, (child) => child.tag === tag);
const text = (node) => node.source.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const classes = (node) => (node.attrs.class || '').split(/\s+/);
const has44 = (node) => classes(node).some((value) => /^(?:min-h|h)-(?:11|\[(?:44px|2\.75rem)\])$/.test(value));
const click = (node) => node.attrs['@click'];
const unique = (items, message) => { assert.equal(items.length, 1, message); return items[0]; };

const panelRange = findElement(html, (tag, attrs) => attrs.id === 'quiz-more');
const panel = parse(panelRange.source);
const groups = panel.children;
const findGroup = (id) => unique(groups.filter((node) => node.attrs.id === id), `${id} must appear once as a direct group`);
const common = findGroup('quiz-common-tools');
const nextRound = findGroup('quiz-next-round');
const sessionInfo = findGroup('quiz-session-info');
const actions = findGroup('quiz-round-actions');
let passed = 0;
let failed = 0;
function test(name, callback) {
  try { callback(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}`); console.error(error); }
}

test('CDN dependencies and configuration remain byte-identical', () => {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((match) => match[0]);
  assert.equal(scripts.length, 5, 'Script count must not change');
  assert.equal(hash(scripts.slice(0, -1).join('\n')), BASELINE.configuration, 'The local UI task must not change dependencies or configuration');
});

test('learning core stays byte-identical apart from the authorized post-submit auto-next hook', () => {
  const names = ['persistBankQuestions', 'makeSessionSnapshot', 'submitCurrentAnswer', 'scheduleWrongQuestionReviews', 'recordBankAttempt'];
  const functions = names.map((name) => {
    const match = html.match(new RegExp('^ {10}(?:async )?function ' + name + '\\([\\s\\S]*?^ {10}\\}', 'm'));
    assert.ok(match, `Missing protected function ${name}`);
    // The 2026-11-10 request adds navigation after correct submission, not a
    // grading change. Strip only its exact single hook before comparing the
    // original frozen grading/persistence/review bytes (never rebase the hash).
    const hook = '\n            if (answer.isCorrect) scheduleAutoNext(item.instanceId);';
    if (name === 'submitCurrentAnswer' && match[0].includes(hook)) {
      assert.equal(match[0].split(hook).length, 2, 'Only one post-submit hook is allowed');
      return match[0].replace(hook, '');
    }
    return match[0];
  });
  assert.equal(hash(functions.join('\n')), BASELINE.learningCore, 'Question-management UI must not change the learning or persistence rules');
});

test('save-and-return shares the neutral styling of Wrong and More without adding a quiz toolbar', () => {
  const pause = parse(findElement(html, (tag, attrs) => tag === 'button' && attrs[':aria-label']?.includes('返回首页并保存进度')).source);
  const wrong = parse(findElement(html, (tag, attrs) => tag === 'button' && attrs['@click'] === 'showWrongQuestions').source);
  const more = parse(findElement(html, (tag, attrs) => tag === 'button' && attrs['aria-controls'] === 'quiz-more').source);
  const palette = (node) => classes(node).filter((value) => /^(?:border-(?:slate|brand)-|text-(?:slate|brand)-|hover:bg-)/.test(value)).sort();
  assert.deepEqual(palette(pause), palette(wrong));
  assert.deepEqual(palette(pause), palette(more));
  assert.deepEqual(palette(pause), ['border-slate-200', 'hover:bg-slate-50', 'text-slate-700']);
  assert.equal(pause.attrs[':disabled'], 'isImporting || isHistoryBusy || isNavigatingBack');
  assert.equal(pause.attrs['@click'], 'navigateBack');
  assert.match(pause.attrs[':aria-label'], /返回首页并保存进度/);
  assert.match(pause.source, /navigationBackLabel/);
  assert.ok(classes(pause).includes('disabled:opacity-50'));
  assert.ok(classes(pause).some((value) => value.startsWith('focus-visible:ring-')));
  assert.ok(has44(pause));
});

test('More contains exactly four ordered semantic groups', () => {
  assert.deepEqual(groups.map((node) => node.attrs.id), [
    'quiz-common-tools', 'quiz-next-round', 'quiz-session-info', 'quiz-round-actions'
  ]);
  assert.equal(common.tag, 'section');
  assert.equal(actions.tag, 'section');
  const heading = (group) => unique(descendants(group, (node) => /^h[2-6]$/.test(node.tag)), 'Section needs one heading');
  assert.equal(text(heading(common)), '常用工具');
  assert.equal(text(heading(actions)), '本轮操作');
});

function assertVerticalButtons(group, expected) {
  const buttons = byTag(group, 'button');
  assert.deepEqual(buttons.map(click), expected);
  const parents = [...new Set(buttons.map((button) => button.parent))];
  assert.equal(parents.length, 1, 'Group actions should share one vertical container');
  const layout = classes(parents[0]);
  const flexColumn = layout.includes('flex') && layout.includes('flex-col');
  const oneColumnGrid = layout.includes('grid') && !layout.some((value) => /(?:^|:)grid-cols-(?:[2-9]|\[)/.test(value));
  const blockButtons = buttons.every((button) => classes(button).includes('block') && classes(button).includes('w-full'));
  assert.ok(flexColumn || oneColumnGrid || blockButtons, 'Action rows must stack vertically at every breakpoint');
  assert.ok(!layout.some((value) => /(?:^|:)flex-row/.test(value)), 'Responsive row layouts are outside the vertical action contract');
}

test('common tools puts favorite and current-question correction before whole-bank management', () => {
  assertVerticalButtons(common, ['toggleQuestionFavorite()', 'openCurrentQuestionReview', 'openManage']);
  const buttons = byTag(common, 'button');
  assert.match(buttons[0].source, /currentQuestion\.favorite\s*\?\s*'取消收藏本题'\s*:\s*'收藏本题'/);
  assert.match(text(buttons[1]), /修正本题/);
  assert.match(text(buttons[2]), /整理整个题库/);
});

test('settings and round information use native, initially closed details', () => {
  for (const [group, title] of [[nextRound, '下一轮设置'], [sessionInfo, '本轮信息']]) {
    assert.equal(group.tag, 'details');
    assert.ok(!Object.keys(group.attrs).some((name) => /^(?:open|:open|v-bind:open)$/.test(name)), 'Details must start closed');
    assert.equal(group.children[0].tag, 'summary', 'Native summary must be the first child');
    assert.match(text(group.children[0]), new RegExp(title));
    assert.equal(byTag(group, 'summary').length, 1);
    assert.ok(!Object.keys(group.children[0].attrs).some((name) => name.startsWith('@click')), 'Native summary owns its interaction');
  }
  assert.equal(panel.attrs['v-if'], 'quizMoreOpen', 'Destroying the parent must reset native details when More is reopened');
  assert.ok(!('v-show' in panel.attrs));
});

test('More contains keyboard events so native summaries keep their Enter behavior', () => {
  assert.ok(Object.hasOwn(panel.attrs, '@keydown.stop'), 'More keyboard events must not reach the global fill-answer Enter shortcut');
  assert.equal(panel.attrs['@keydown.stop'], '', 'Contain propagation without replacing native details keyboard behavior');
  assert.ok(!Object.keys(panel.attrs).some((name) => name.startsWith('@keydown') && name.includes('.prevent')), 'Native summary defaults must remain available');
});

test('next round retains the existing limit, shuffle, and start bindings', () => {
  const limit = unique(byTag(nextRound, 'select').filter((node) => node.attrs['v-model'] === 'roundLimit'), 'Round limit binding must remain');
  assert.deepEqual(byTag(limit, 'option').map((node) => node.attrs.value), ['all', '10', '20', '50']);
  assert.deepEqual(byTag(limit, 'option').map(text), ['全部原题', '10 题', '20 题', '50 题']);
  const shuffle = unique(byTag(nextRound, 'input').filter((node) => node.attrs['v-model'] === 'shuffleQuestions'), 'Shuffle binding must remain');
  assert.equal(shuffle.attrs.type, 'checkbox');
  const start = unique(byTag(nextRound, 'button'), 'Settings need exactly one start action');
  assert.equal(click(start), "startConfiguredPractice(['all','fill','choice','favorite'].includes(sessionMode) ? sessionMode : 'all')");
  assert.equal(start.attrs[':disabled'], 'isHistoryBusy');
  assert.match(text(start), /按设置开始新一轮/);
  assert.match(text(nextRound), /开始新一轮会替换当前断点，累计记录保留/);
});

test('round information preserves six key-value rows and every original value', () => {
  const list = unique(byTag(sessionInfo, 'dl'), 'Session information must use a definition list');
  const terms = byTag(list, 'dt');
  const definitions = byTag(list, 'dd');
  assert.equal(terms.length, 6, 'Six labeled information rows are required');
  assert.equal(definitions.length, terms.length);
  for (const term of terms) {
    assert.ok(text(term), 'Every information row needs a label');
    assert.equal(term.parent, definitions[terms.indexOf(term)].parent, 'Each label and value must share a row');
  }
  for (const expression of [
    'originalCompleted', 'originalQuestionIds.length', 'pendingReviewCount', 'assistedAnswers.length',
    'formattedElapsed', "sessionSaveStatus || '自动保存已开启'", 'currentQuestion.sourceFile || fileName', 'currentQuestion.sourceSection'
  ]) assert.ok(list.source.includes(expression), `Missing original information binding: ${expression}`);
  assert.match(list.source, /含暂跳/);
});

test('source has its own labeled line with wrapping and the local storage notice', () => {
  const list = unique(byTag(sessionInfo, 'dl'), 'Session information must use a definition list');
  const source = unique(byTag(list, 'dd').filter((node) => node.source.includes('currentQuestion.sourceFile || fileName')), 'Source must have its own definition');
  assert.match(text(unique(byTag(source.parent, 'dt'), 'Source needs its own label')), /来源/);
  assert.ok(classes(source).includes('break-words') || classes(source).includes('break-all')
    || classes(source.parent).includes('break-words') || classes(source.parent).includes('break-all'), 'Long sources must wrap');
  assert.ok(!['p', 'span'].includes(source.parent.tag), 'Source must be a block row');
  const gridLayout = classes(list).some((value) => /(?:^|:)grid-cols-[2-9]/.test(value));
  if (gridLayout) assert.ok(classes(source.parent).some((value) => /(?:^|:)col-span-(?:2|full)/.test(value)), 'Source must occupy a full row');
  assert.match(text(sessionInfo), /题库和进度仅保存在当前浏览器，不会自动跨设备同步。请定期导出学习备份。/);
});

test('last group keeps end and change-bank vertical and visually neutral', () => {
  assertVerticalButtons(actions, ['endCurrentRound', 'requestNewBank']);
  const buttons = byTag(actions, 'button');
  assert.match(text(buttons[0]), /结束本轮并结算/);
  assert.match(text(buttons[1]), /更换题库/);
  for (const button of buttons) {
    assert.ok(classes(button).includes('text-slate-700'));
    assert.ok(classes(button).includes('hover:bg-slate-50'));
    assert.ok(!classes(button).some((value) => /^(?:bg|text|border)-(?:red|rose|brand)-/.test(value)), 'Final actions must remain secondary');
  }
});

test('new interactive rows retain at least 44px targets and focus indicators', () => {
  const controls = descendants(panel, (node) => ['button', 'select', 'summary', 'input'].includes(node.tag));
  assert.equal(controls.length, 10, 'Six buttons, two summaries, one select, and one checkbox are expected');
  for (const control of controls) {
    if (control.tag === 'input' && control.attrs.type === 'checkbox') {
      let label = control.parent;
      while (label && label.tag !== 'label') label = label.parent;
      assert.ok(label && has44(label), 'Checkbox label must provide a 44px target');
    } else {
      assert.ok(has44(control), `${control.tag} ${click(control) || control.attrs['v-model'] || text(control)} needs a 44px target`);
    }
    if (classes(control).some((value) => /^(?:focus:)?outline-none$/.test(value))) {
      assert.ok(classes(control).some((value) => value.startsWith('focus-visible:')), 'Removing native outlines requires a visible focus replacement');
    }
  }
});

test('optional panel adds only the authorized current-question action', () => {
  const handlers = byTag(panel, 'button').map(click);
  assert.deepEqual([...handlers].sort(), [
    'toggleQuestionFavorite()', 'openCurrentQuestionReview', 'openManage',
    "startConfiguredPractice(['all','fill','choice','favorite'].includes(sessionMode) ? sessionMode : 'all')",
    'endCurrentRound', 'requestNewBank'
  ].sort());
  assert.equal(descendants(panel, (node) => node.attrs['v-model'] !== undefined).length, 2);
  assert.equal(byTag(panel, 'details').length, 2);
});

console.log(`\nMore panel contract tests: ${passed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
