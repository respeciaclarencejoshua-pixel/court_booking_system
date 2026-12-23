import test from 'node:test'
import assert from 'node:assert/strict'
import { getReportDateRange } from './report-period.js'

test('today report includes only the selected day', () => {
  assert.deepEqual(getReportDateRange('today', '2026-12-23'), {
    from: '2026-12-23',
    to: '2026-12-23',
  })
})

test('week report starts Sunday and ends on the selected day', () => {
  assert.deepEqual(getReportDateRange('week', '2026-12-23'), {
    from: '2026-12-20',
    to: '2026-12-23',
  })
})

test('month report starts on the first and ends on the selected day', () => {
  assert.deepEqual(getReportDateRange('month', '2026-12-23'), {
    from: '2026-12-01',
    to: '2026-12-23',
  })
})
