import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanReport, emailTo } from '../src/shared/support.ts'

void test('a report of an error tells nothing about the person or their pages', () => {
  const report = cleanReport(
    "Error: no https://shop.test/orders?token=abc for ana@shop.test at 'fresta://settings'\n" +
      '    at open (/Users/ana/Apps/Fresta.app/out/main/index.js:10:5)\n' +
      '    at load (file:///Users/ana/Apps/Fresta.app/out/main/index.js:20:5)',
    '/Users/ana',
  )
  assert.doesNotMatch(report, /ana|shop|token/)
  assert.match(report, /at open \(~\/Apps\/Fresta\.app\/out\/main\/index\.js:10:5\)/)
  const windows = cleanReport(
    'at C:\\Users\\ana\\x.js:1 at file:///C:/Users/ana/x.js:2',
    'C:\\Users\\ana',
  )
  assert.doesNotMatch(windows, /ana/)
  const long = emailTo('Fresta: error', cleanReport('at open (index.js:10:5)\n'.repeat(200), '/x'))
  assert.ok(long.length < 2000, String(long.length))
})
