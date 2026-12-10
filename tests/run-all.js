'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const targetHtml = path.resolve(process.argv[2] || path.join(rootDir, 'dist', 'index.html'));

const suites = [
  'fill-parser-test.js',
  'chapter-docx-parser-test.js',
  'local-preview-statistics-test.js',
  'more-panel-test.js',
  'auto-next-test.js',
  'back-navigation-test.js',
  'question-edit-ux-test.js',
  'local-preview-session-test.js',
  'history-reliability-storage-test.js',
  'history-reliability-import-test.js',
  'history-reliability-history-test.js',
  'history-reliability-lifecycle-test.js',
];

let passed = 0;
const failed = [];

for (const suite of suites) {
  const scriptPath = path.join(__dirname, suite);
  console.log(`\n=== Running ${suite} ===`);
  try {
    execFileSync(process.execPath, [scriptPath, targetHtml], {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        FAKE_INDEXEDDB_PATH: process.env.FAKE_INDEXEDDB_PATH || 'fake-indexeddb',
      },
    });
    passed += 1;
  } catch (error) {
    failed.push({ suite, status: error.status ?? 1 });
  }
}

console.log(`\n========================================`);
console.log(`Test suites: ${passed} passed, ${failed.length} failed (total ${suites.length})`);
if (failed.length > 0) {
  for (const item of failed) {
    console.error(`  FAILED: ${item.suite} (exit ${item.status})`);
  }
  process.exit(1);
}
