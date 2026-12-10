const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');

const htmlPath = process.argv[2] || 'dist/index.html';
const html = fs.readFileSync(htmlPath, 'utf8');
const source = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
assert.ok(source, '主脚本存在');
const context = vm.createContext({
  Vue: { createApp() { throw new Error('不应挂载应用'); } },
  TextDecoder,
  console
});
vm.runInContext(source.replace('      createApp({', `
      globalThis.fillTest = { findHeader, parseSheet, parseQuestionText, parseStructuredRecords, parseAnnotatedParagraphs,
        declaredQuestionType, normalizeFillAnswer, normalizeFillStem, parseFillAnswers };
      return;
      createApp({`), context, { filename: htmlPath });
const api = context.fillTest;
const plain = (value) => JSON.parse(JSON.stringify(value));
const parseRows = (rows) => plain(api.parseSheet(rows, api.findHeader(rows, '填空测试'), '填空测试'));
const parseText = (text) => plain(api.parseStructuredRecords(api.parseQuestionText(text), '正文测试'));

for (const type of ['填空', '填空题', 'fill', 'fillblank', 'cloze', 'FILL BLANK']) {
  assert.equal(api.declaredQuestionType(type), 'fill', `识别题型 ${type}`);
}
assert.equal(api.normalizeFillAnswer(' Ａ B\nＣ　，甲、乙。 '), 'abc,甲、乙。', '规范空白及全角字符并保留标点');
assert.notEqual(api.normalizeFillAnswer('甲、乙'), api.normalizeFillAnswer('甲乙'), '不能忽略标点');
assert.deepEqual(plain(api.normalizeFillStem('甲（ ）乙【空】丙＿＿＿＿丁____。')), {
  stem: '甲____乙____丙____丁____。', blankCount: 4
});

const valid = parseRows([
  ['题目类型', '题目内容', '选项A', '选项B', '正确答案', '解析'],
  ['填空', '第一空____，第二空（ ）。', '', '', '中国|中华人民共和国；2026', '两空答案按顺序填写。'],
  ['', '列表为【空】。', '', '', '甲、乙,丙', ''],
  ['fillblank', '缩写是____。', '', '', 'ＡＢＣ|abc|Abc', ''],
  ['cloze', '____和____。', '', '', '甲\n乙', ''],
  ['单选', '____属于选择题。', '甲', '乙', 'A', ''],
  ['', '这是一道判断题。', '', '', '正确', ''],
  ['', '该词的内容是____。', '', '', '正确', '']
]);
assert.equal(valid.questions.length, 7, '混合题库应完整保留');
assert.equal(valid.skipped.length, 0);
assert.deepEqual(valid.questions.map((question) => question.type), ['fill', 'fill', 'fill', 'fill', 'single', 'judgment', 'fill']);
assert.deepEqual(valid.questions[0].blankAnswers, [['中国', '中华人民共和国'], ['2026']]);
assert.equal(valid.questions[0].stem, '第一空____，第二空____。');
assert.deepEqual(valid.questions[0].options, []);
assert.deepEqual(valid.questions[0].correctKeys, []);
assert.deepEqual(valid.questions[1].blankAnswers, [['甲、乙,丙']], '逗号和顿号不是空与空之间的分隔符');
assert.deepEqual(valid.questions[2].blankAnswers, [['ＡＢＣ']], '相同可接受答案规范化后去重');
assert.deepEqual(valid.questions[3].blankAnswers, [['甲'], ['乙']]);

const invalid = parseRows([
  ['题目类型', '题目内容', '选项A', '选项B', '正确答案'],
  ['填空', '____和____。', '', '', '甲'],
  ['填空', '没有空格标记。', '', '', '甲'],
  ['填空', '____。', '甲', '乙', '甲'],
  ['填空', '____。', '', '', '甲|'],
  ['填空', '____和____。', '', '', '甲；；乙'],
  ['填空', '____。', '', '', ''],
  ['', '没有空格，不应推断。', '', '', '甲']
]);
assert.equal(invalid.questions.length, 0);
assert.equal(invalid.skipped.length, 7, '无效题目逐题报告');
assert.match(invalid.skipped[0].reason, /2 个空.*1 组答案/);
assert.match(invalid.skipped[1].reason, /缺少空格标记/);
assert.match(invalid.skipped[2].reason, /不应填写选项/);
assert.match(invalid.skipped[3].reason, /空的可接受答案/);
assert.match(invalid.skipped[4].reason, /存在空答案/);
assert.match(invalid.skipped[5].reason, /正确答案为空/);
assert.match(invalid.skipped[6].reason, /至少需要两个/);

const labeled = parseText(`题目类型：填空题
题目内容：____和【空】。
正确答案：甲|甲方
乙
解析：两个空分别对应答案。
题目类型：单选
题目内容：选择正确答案。
A. 甲
B. 乙
正确答案：B`);
assert.equal(labeled.questions.length, 2);
assert.deepEqual(labeled.questions[0].blankAnswers, [['甲', '甲方'], ['乙']]);
assert.equal(labeled.questions[0].explanation, '两个空分别对应答案。');
assert.equal(labeled.questions[1].type, 'single');

for (const type of ['填空', '填空题', 'fill', 'fillblank', 'cloze']) {
  const prefixed = parseText(`1. [${type}] 答案为____。\n答案：测试`);
  assert.equal(prefixed.questions[0].type, 'fill', `前缀题型 ${type}`);
  const standalone = parseText(`${type}\n1. 答案为____。\n答案：测试`);
  assert.equal(standalone.questions[0].type, 'fill', `独立题型 ${type}`);
}

const inferredText = parseText('1. 两个空____和（ ）。\n答案：甲\n乙');
assert.deepEqual(inferredText.questions[0].blankAnswers, [['甲'], ['乙']]);

const sectionTransition = parseText(`一、填空题
1. 中国首都是____。
正确答案：北京
二、单选题
1. 2+2 等于多少？
A. 4
B. 3
正确答案：A`);
assert.deepEqual(sectionTransition.questions.map((question) => question.type), ['fill', 'single']);
assert.deepEqual(sectionTransition.questions[0].blankAnswers, [['北京']], '章节标题不能被合并进上一道填空答案');
assert.deepEqual(sectionTransition.questions[1].correctKeys, ['A']);
assert.equal(sectionTransition.skipped.length, 0);

const multilineSectionTransition = parseText(`一、填空题（共 2 题）
1. 两空是____和____。
正确答案：甲
乙
2. 单空是____。
正确答案：丙
二、判断题：
1. 后续判断题。
正确答案：正确`);
assert.deepEqual(multilineSectionTransition.questions.map((question) => question.type), ['fill', 'fill', 'judgment']);
assert.deepEqual(multilineSectionTransition.questions[0].blankAnswers, [['甲'], ['乙']], '普通答案跨行仍应保留');
assert.deepEqual(multilineSectionTransition.questions[1].blankAnswers, [['丙']]);
assert.equal(multilineSectionTransition.skipped.length, 0);

const teacherParagraphs = [
  { text: '一、填空题（10空，每空2分）' },
  { text: '这是目标。', runs: [{ text: '这是', underline: false }, { text: '目', underline: true }, { text: '标。', underline: true }] },
  { text: '二、单选题' },
  { text: '1. 请选择（B）。' },
  { text: 'A甲 B乙 C丙' },
  { text: '2. 年份为（2035）。' },
  { text: 'A2025 B2035 C2045' },
  { text: '三、多选题' },
  { text: '1. （A）和（C）是答案。' },
  { text: 'A甲 B乙C丙 D丁' },
  { text: '2. 选择（A）。' },
  { text: 'A甲 B乙' },
  { text: '答案：B' },
  { text: '四、判断题' },
  { text: '1. 判断内容。（√）' },
  { text: '五、简答题' },
  { text: '1. 不应自动判定的简答。' },
  { text: '参考答案：任何文本' }
];
const teacher = plain(api.parseStructuredRecords(api.parseAnnotatedParagraphs(teacherParagraphs), '教师正文'));
assert.deepEqual(teacher.questions.map((question) => question.type), ['fill', 'single', 'single', 'multiple', 'judgment']);
assert.equal(teacher.questions[0].stem, '这是____。');
assert.deepEqual(teacher.questions[0].blankAnswers, [['目标']]);
assert.deepEqual(teacher.questions[1].correctKeys, ['B']);
assert.deepEqual(teacher.questions[2].correctKeys, ['B']);
assert.deepEqual(teacher.questions[3].correctKeys, ['A', 'C']);
assert.equal(teacher.questions[3].options.length, 4);
assert.equal(teacher.skipped.length, 2);
assert.ok(teacher.skipped.some((item) => /答案.*不一致/.test(item.reason)));
assert.ok(teacher.skipped.some((item) => /暂不支持.*简答/.test(item.reason)));
console.log('Fill parser tests passed: mixed table/text imports, alternatives, markers, inference boundaries and invalid rows.');
