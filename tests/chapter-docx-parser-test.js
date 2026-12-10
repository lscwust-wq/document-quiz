// Bounded synthetic regressions for Word chapters with a separate answer section.
// These fixtures intentionally contain no content copied from a teaching document.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const htmlPath = process.argv[2] || 'dist/index.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const mainSource = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(mainSource, 'main application script exists');
const sandbox = vm.createContext({ Vue: {}, TextDecoder, TextEncoder, console });
vm.runInContext(mainSource.replace('      createApp({', `
      globalThis.chapterTest = { parseAnnotatedParagraphs, parseQuestionText, parseStructuredRecords, docxNumberingMetadata };
      return;
      createApp({`), sandbox, { filename: htmlPath });
assert.ok(sandbox.chapterTest, 'parser exposure hook matches the application');
const api = sandbox.chapterTest;
const plain = value => JSON.parse(JSON.stringify(value));
const paragraphs = text => text.trim().split('\n').map(text => ({ text, runs: [{ text, underline: false }] }));
const parse = text => plain(api.parseStructuredRecords(api.parseAnnotatedParagraphs(paragraphs(text)), '章节正文测试'));
const signature = parsed => parsed.questions.map(question => [question.stem, question.type, question.correctKeys.join('')]);
let passed = 0;
let failed = 0;
function test(name, run) {
  try {
    run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n${error.stack}`);
  }
}

test('chapter and type scope prevent repeated numbers from cross-pairing', () => {
  const parsed = parse(`
绪论习题
一、单项选择题
1. 绪论单选一。
A. 甲 B. 乙 C. 丙 D. 丁
2. 绪论单选二。
A. 甲 B. 乙 C. 丙 D. 丁
二、多项选择题
1. 绪论多选一。
A. 甲 B. 乙 C. 丙 D. 丁
2. 绪论多选二。
A. 甲 B. 乙 C. 丙 D. 丁
绪论参考答案
一、单项选择题
1.D 2.B
二、多项选择题
1.AC 2.BD
第一章 习题
一、单项选择题
1. 第一章单选一。
A. 甲 B. 乙 C. 丙 D. 丁
2. 第一章单选二。
A. 甲 B. 乙 C. 丙 D. 丁
二、多项选择题
1. 第一章多选一。
A. 甲 B. 乙 C. 丙 D. 丁
2. 第一章多选二。
A. 甲 B. 乙 C. 丙 D. 丁
第一章 参考答案
一、单项选择题
1.A 2.C
二、多项选择题
1.AB 2.ACD`);
  assert.deepEqual(signature(parsed), [
    ['绪论单选一。', 'single', 'D'], ['绪论单选二。', 'single', 'B'],
    ['绪论多选一。', 'multiple', 'AC'], ['绪论多选二。', 'multiple', 'BD'],
    ['第一章单选一。', 'single', 'A'], ['第一章单选二。', 'single', 'C'],
    ['第一章多选一。', 'multiple', 'AB'], ['第一章多选二。', 'multiple', 'ACD']
  ]);
  assert.equal(parsed.skipped.length, 0);
});

test('compact answer lines retain NBSP and full-width normalization boundaries', () => {
  const parsed = parse(`
第二章习题
一、单项选择题
1. 普通答案行。
A. 甲 B. 乙 C. 丙 D. 丁
2. 不换行空格答案。
A. 甲 B. 乙 C. 丙 D. 丁
3. 全角字符答案。
A. 甲 B. 乙 C. 丙 D. 丁
第二章参考答案
一、单项选择题
1.d\u00a02.b
３．Ｃ`);
  assert.deepEqual(parsed.questions.map(question => question.correctKeys), [['D'], ['B'], ['C']]);
  assert.equal(parsed.skipped.length, 0);
});

test('separate option paragraphs, a continuation and compact option lines preserve text', () => {
  const parsed = parse(`
第三章习题
一、单项选择题
1. 选项跨段测试。
A. 首个选项
B. 第二选项首行
第二选项续行
C. 第三个选项 D. 最后选项
第三章参考答案
一、单项选择题
1.B`);
  assert.equal(parsed.questions.length, 1);
  assert.deepEqual(parsed.questions[0].options, [
    { key: 'A', text: '首个选项' },
    { key: 'B', text: '第二选项首行\n第二选项续行' },
    { key: 'C', text: '第三个选项' },
    { key: 'D', text: '最后选项' }
  ]);
  assert.ok(!parsed.questions[0].options.some(option => /参考答案/.test(option.text)), 'answer heading must not become the last option');
});

test('missing numbered answer skips only that question and never shifts following answers', () => {
  const parsed = parse(`
绪论习题
一、单项选择题
1. 缺失答案的题。
A. 甲 B. 乙
2. 仍然有效的题。
A. 甲 B. 乙
绪论参考答案
一、单项选择题
2.B`);
  assert.deepEqual(signature(parsed), [['仍然有效的题。', 'single', 'B']]);
  assert.ok(parsed.skipped.some(item => /1/.test(item.label) && /答案/.test(item.reason)));
});

test('invalid answer letters reject only the affected question rather than guessing', () => {
  const parsed = parse(`
第一章习题
一、单项选择题
1. 错误答案标号。
A. 甲 B. 乙
2. 有效答案标号。
A. 甲 B. 乙
第一章参考答案
一、单项选择题
1.Z 2.A`);
  assert.deepEqual(signature(parsed), [['有效答案标号。', 'single', 'A']]);
  assert.ok(parsed.skipped.some(item => /Z/.test(item.reason)));
});

test('conflicting duplicate answer numbers do not silently use last-write-wins', () => {
  const parsed = parse(`
第一章习题
一、单项选择题
1. 冲突答案题。
A. 甲 B. 乙
2. 独立有效题。
A. 甲 B. 乙
第一章参考答案
一、单项选择题
1.A 2.B
1.B`);
  assert.deepEqual(signature(parsed), [['独立有效题。', 'single', 'B']]);
  assert.ok(parsed.skipped.some(item => /冲突|重复|不一致/.test(item.reason)));
});

test('identical duplicate keys can be deduplicated without changing the answer', () => {
  const parsed = parse(`
第一章习题
二、多项选择题
1. 相同重复答案题。
A. 甲 B. 乙 C. 丙
第一章参考答案
二、多项选择题
1.CA
1.AC`);
  assert.deepEqual(signature(parsed), [['相同重复答案题。', 'multiple', 'AC']]);
  assert.equal(parsed.skipped.length, 0);
});

test('extra answer numbers never synthesize questions or pollute the next chapter', () => {
  const parsed = parse(`
绪论习题
一、单项选择题
1. 绪论唯一题。
A. 甲 B. 乙
绪论参考答案
一、单项选择题
1.A 99.B
第一章习题
一、单项选择题
1. 第一章唯一题。
A. 甲 B. 乙
第一章参考答案
一、单项选择题
1.B`);
  assert.deepEqual(signature(parsed), [['绪论唯一题。', 'single', 'A'], ['第一章唯一题。', 'single', 'B']]);
  assert.ok(parsed.questions.every(question => !/99\.|参考答案/.test(question.stem)));
});

test('duplicate source question numbers are ambiguous instead of receiving one shared answer', () => {
  const parsed = parse(`
第一章习题
一、单项选择题
1. 重复编号甲。
A. 甲 B. 乙
1. 重复编号乙。
A. 甲 B. 乙
2. 有效编号。
A. 甲 B. 乙
第一章参考答案
一、单项选择题
1.A 2.B`);
  assert.deepEqual(signature(parsed), [['有效编号。', 'single', 'B']]);
  assert.ok(parsed.skipped.some(item => /重复|冲突|无法.*对应/.test(item.reason)));
});

test('an answer section with another chapter name cannot supply a missing answer', () => {
  const parsed = parse(`
绪论习题
一、单项选择题
1. 确定对应题。
A. 甲 B. 乙
绪论参考答案
一、单项选择题
1.A
第一章习题
一、单项选择题
1. 无对应章节答案题。
A. 甲 B. 乙
第二章参考答案
一、单项选择题
1.B`);
  assert.deepEqual(signature(parsed), [['确定对应题。', 'single', 'A']]);
  assert.ok(parsed.skipped.some(item => /答案/.test(item.reason)));
});

test('single-choice compact ranges match explicit numbers in a bounded interval', () => {
  const questionLines = Array.from({ length: 10 }, (_, index) => `${index + 1}. 区间单选第${index + 1}题。\nA. 甲 B. 乙 C. 丙 D. 丁`).join('\n');
  const parsed = parse(`第一章 习题\n一、单项选择题\n${questionLines}\n第一章 参考答案\n一、单项选择题\n1-5 DCCDA 6-10 ACDAC`);
  assert.deepEqual(parsed.questions.map(question => question.correctKeys.join('')), 'DCCDAACDAC'.split(''));
  assert.ok(parsed.questions.every(question => question.type === 'single'));
  assert.equal(parsed.skipped.length, 0);
});

test('missing punctuation is repaired only for the exact next question with its own option block', () => {
  const parsed = parse(`第一章习题
一、单项选择题
1. 第一题。
A. 甲
B. 乙
C. 丙
D. 丁
2第二题缺点号。
A. 第二甲
B. 第二乙
C. 第二丙
D. 第二丁
3. 第三题编号正常。
A. 第三甲 B. 第三乙 C. 第三丙 D. 第三丁
第一章参考答案
一、单项选择题
1.A 2.B 3.C`);
  assert.deepEqual(signature(parsed), [['第一题。', 'single', 'A'], ['第二题缺点号。', 'single', 'B'], ['第三题编号正常。', 'single', 'C']]);
  assert.deepEqual(parsed.questions[1].options.map(option => option.text), ['第二甲', '第二乙', '第二丙', '第二丁']);
  assert.equal(parsed.skipped.length, 0);
});

test('an ordinary year or number-led option continuation is not a new question', () => {
  const parsed = parse(`第一章习题
一、单项选择题
1. 第一题。
A. 甲
B. 乙
C. 丙
D. 丁
2026年仍应留在选项中。
2种方法均适用。
2. 真正的第二题。
A. 第二甲 B. 第二乙 C. 第二丙 D. 第二丁
第一章参考答案
一、单项选择题
1.D 2.B`);
  assert.deepEqual(signature(parsed), [['第一题。', 'single', 'D'], ['真正的第二题。', 'single', 'B']]);
  assert.equal(parsed.questions[0].options.find(option => option.key === 'D').text, '丁\n2026年仍应留在选项中。\n2种方法均适用。');
  assert.equal(parsed.skipped.length, 0);
});

test('range length mismatch, reversed and excessive intervals never create shifted valid answers', () => {
  for (const malformed of ['1-3 AB', '3-1 ABC', '1-999999999 A']) {
    const parsed = parse(`绪论习题
一、单项选择题
1. 不可推测区间一。
A. 甲 B. 乙 C. 丙
2. 不可推测区间二。
A. 甲 B. 乙 C. 丙
3. 不可推测区间三。
A. 甲 B. 乙 C. 丙
4. 正常对照题。
A. 甲 B. 乙 C. 丙
绪论参考答案
一、单项选择题
${malformed}
4.C`);
    assert.deepEqual(signature(parsed), [['正常对照题。', 'single', 'C']], malformed);
    assert.ok(parsed.skipped.length >= 3, 'malformed range must leave its questions visibly unresolved');
  }
});

test('single-choice and multiple-choice answer payloads cannot be silently interchanged', () => {
  const parsed = parse(`绪论习题
一、单项选择题
1. 单选不能使用两项答案。
A. 甲 B. 乙 C. 丙
2. 有效单选题。
A. 甲 B. 乙 C. 丙
二、多项选择题
1. 多选需要完整答案集合。
A. 甲 B. 乙 C. 丙
绪论参考答案
一、单项选择题
1.AB 2.C
二、多项选择题
1.BA`);
  assert.deepEqual(signature(parsed), [['有效单选题。', 'single', 'C'], ['多选需要完整答案集合。', 'multiple', 'AB']]);
  assert.ok(parsed.skipped.some(item => /单选|单项|答案/.test(item.reason)));
});

test('a separated multiple-choice answer cannot be silently truncated to its first letter', () => {
  for (const payload of ['A,C', 'A/C', 'A、C', 'A C']) {
    const parsed = parse(`绪论习题
二、多项选择题
1. 分隔答案集合。
A. 甲 B. 乙 C. 丙
2. 正常对照集合。
A. 甲 B. 乙 C. 丙
绪论参考答案
二、多项选择题
1.${payload} 2.BC`);
    const candidate = parsed.questions.find(question => question.stem === '分隔答案集合。');
    assert.ok(!candidate || candidate.correctKeys.join('') === 'AC', `must parse the entire ${payload} set or skip it, never import an incorrect subset`);
    if (!candidate) assert.ok(parsed.skipped.some(item => /1/.test(item.label) && /答案/.test(item.reason)), 'a rejected malformed answer remains visible in the report');
    assert.deepEqual(parsed.questions.find(question => question.stem === '正常对照集合。').correctKeys, ['B', 'C']);
  }
});

test('unknown answer suffix invalidates the associated token instead of approving its prefix', () => {
  const parsed = parse(`绪论习题
二、多项选择题
1. 不可推测的答案集合。
A. 甲 B. 乙 C. 丙
2. 未受影响的答案集合。
A. 甲 B. 乙 C. 丙
绪论参考答案
二、多项选择题
1.A?C 2.BC`);
  assert.deepEqual(signature(parsed), [['未受影响的答案集合。', 'multiple', 'BC']]);
  assert.ok(parsed.skipped.some(item => /1/.test(item.label) && /答案|识别/.test(item.reason)));
});

test('an entirely unusable chapter reports an import error instead of false success', () => {
  assert.throws(() => parse(`绪论习题
一、单项选择题
1. 无有效答案的题。
A. 甲 B. 乙
绪论参考答案
一、单项选择题
1.Z`), /没有可用题目.*(?:答案|Z)/);
});

test('judgment answer numbers may use spaced and adjacent checks or crosses', () => {
  const questionLines = Array.from({ length: 6 }, (_, index) => `${index + 1}. 判断第${index + 1}题。`).join('\n');
  const parsed = parse(`第二章习题\n三、判断题\n${questionLines}\n第二章参考答案\n三、判断题\n1.√ 2.X 3.×\n4 √ 5√\n6 √`);
  assert.deepEqual(parsed.questions.map(question => [question.type, question.correctKeys.join('')]), [
    ['judgment', 'A'], ['judgment', 'B'], ['judgment', 'B'],
    ['judgment', 'A'], ['judgment', 'A'], ['judgment', 'A']
  ]);
  assert.equal(parsed.skipped.length, 0);
});

// Minimal namespace-aware DOM/ZIP fixtures exercise numbering logic without an
// added dependency, an actual teacher file or changing the production parser.
function numberingFixture({ paragraphs: paragraphSpecs, definitions, instances }) {
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const node = (localName, attrs = {}, children = [], textContent = '') => ({
    namespaceURI: ns, localName, children, textContent,
    getAttributeNS(_namespace, name) { return attrs[name] ?? null; },
    getElementsByTagNameNS(namespace, name) {
      return children.flatMap(child => [
        ...(child.namespaceURI === namespace && child.localName === name ? [child] : []),
        ...child.getElementsByTagNameNS(namespace, name)
      ]);
    }
  });
  const document = documentElement => ({
    documentElement,
    getElementsByTagName() { return []; },
    getElementsByTagNameNS(namespace, name) { return documentElement.getElementsByTagNameNS(namespace, name); }
  });
  const documentXml = document(node('document', {}, [node('body', {}, paragraphSpecs.map(spec => node('p', {}, [
    ...(spec.numId ? [node('pPr', {}, [node('numPr', {}, [node('numId', { val: spec.numId }), node('ilvl', { val: '0' })])])] : []),
    node('r', {}, [node('t', {}, [], spec.text)])
  ])))]));
  const numberingXml = document(node('numbering', {}, [
    ...definitions.map(spec => node('abstractNum', { abstractNumId: spec.id }, [node('lvl', { ilvl: '0' }, [
      node('start', { val: String(spec.start) }), node('numFmt', { val: spec.format }), node('lvlText', { val: spec.template || '%1.' })
    ])])),
    ...instances.map(spec => node('num', { numId: spec.id }, [
      node('abstractNumId', { val: spec.abstractId }),
      ...(spec.overrideStart ? [node('lvlOverride', { ilvl: '0' }, [node('startOverride', { val: String(spec.overrideStart) })])] : [])
    ]))
  ]));
  sandbox.DOMParser = class { parseFromString(marker) { return marker === 'source' ? documentXml : numberingXml; } };
  sandbox.window = { XLSX: { CFB: { read() { return {
    FullPaths: ['Root Entry/word/document.xml', 'Root Entry/word/numbering.xml'],
    FileIndex: [{ content: new TextEncoder().encode('source') }, { content: new TextEncoder().encode('numbering') }]
  }; } } } };
  return api.docxNumberingMetadata(new ArrayBuffer(0));
}

test('empty automatic-numbering paragraphs still advance authentic Word numbering', () => {
  const metadata = numberingFixture({
    paragraphs: [{ text: '', numId: '5' }, { text: '第一个可见题干', numId: '5' }, { text: '后续可见题干', numId: '5' }],
    definitions: [{ id: '0', start: 7, format: 'decimal' }],
    instances: [{ id: '5', abstractId: '0' }]
  });
  assert.deepEqual(plain(metadata.get('第一个可见题干')), [{ label: '8. ', automaticOption: false }]);
  assert.deepEqual(plain(metadata.get('后续可见题干')), [{ label: '9. ', automaticOption: false }]);
  assert.ok(!metadata.has(''), 'blank paragraphs do not create fake content entries');
});

test('Word start overrides and genuine letter option labels are restored without guessing plain text', () => {
  const metadata = numberingFixture({
    paragraphs: [{ text: '重启编号题干', numId: '5' }, { text: '字母选项', numId: '6' }, { text: '普通未编号段落' }],
    definitions: [{ id: '0', start: 1, format: 'decimal' }, { id: '1', start: 3, format: 'upperLetter' }],
    instances: [{ id: '5', abstractId: '0', overrideStart: 12 }, { id: '6', abstractId: '1' }]
  });
  assert.deepEqual(plain(metadata.get('重启编号题干')), [{ label: '12. ', automaticOption: false }]);
  assert.deepEqual(plain(metadata.get('字母选项')), [{ label: 'C. ', automaticOption: true }]);
  assert.deepEqual(plain(metadata.get('普通未编号段落')), [{ label: '', automaticOption: false }]);
});

test('ordinary inline-answer annotated imports remain unchanged', () => {
  const result = api.parseStructuredRecords(api.parseAnnotatedParagraphs([
    ...paragraphs('一、填空题'),
    { text: '1. 答案是词语。', runs: [{ text: '1. 答案是', underline: false }, { text: '词语', underline: true }, { text: '。', underline: false }] },
    ...paragraphs(`二、单选题
1. 选择题（B）。
A. 甲 B. 乙
三、判断题
1. 常规判断题。（√）`)
  ]), '原格式');
  const parsed = plain(result);
  assert.deepEqual(parsed.questions.map(question => question.type), ['fill', 'single', 'judgment']);
  assert.deepEqual(parsed.questions[0].blankAnswers, [['词语']]);
  assert.deepEqual(parsed.questions[1].correctKeys, ['B']);
  assert.deepEqual(parsed.questions[2].correctKeys, ['A']);
  assert.equal(parsed.skipped.length, 0);
});

test('ordinary labeled text remains in its original parser path', () => {
  const records = api.parseQuestionText(`题目类型：单选
题目内容：独立标签题。
选项A：甲
选项B：乙
正确答案：B
解析：仍应保留原解析。`);
  const parsed = plain(api.parseStructuredRecords(records, '标签正文'));
  assert.deepEqual(signature(parsed), [['独立标签题。', 'single', 'B']]);
  assert.equal(parsed.questions[0].explanation, '仍应保留原解析。');
  assert.equal(parsed.skipped.length, 0);
});

console.log(`Chapter DOCX parser regressions: ${passed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
