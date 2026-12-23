import test from 'node:test'
import assert from 'node:assert/strict'
import { getPaymentMode, summarizeConfirmedPayments } from './transactions.js'

test('categorizes staff payments and online gateway transactions by payment mode', () => {
  assert.equal(getPaymentMode('STAFF_RECORDED:CASH'), 'cash')
  assert.equal(getPaymentMode('STAFF_RECORDED:BANK_TRANSFER'), 'bank_transfer')
  assert.equal(getPaymentMode('PAYMONGO:GCASH'), 'e_wallet')
  assert.equal(getPaymentMode('PAYMONGO'), 'gateway')
  assert.equal(getPaymentMode('STAFF_RECORDED:OTHER'), 'other')
})

test('summarizes only confirmed payments with exact cent totals by mode', () => {
  const result = summarizeConfirmedPayments([
    { status: 'CONFIRMED', provider: 'STAFF_RECORDED:CASH', amount: 125.1 },
    { status: 'CONFIRMED', provider: 'STAFF_RECORDED:BANK_TRANSFER', amount: 80.25 },
    { status: 'CONFIRMED', provider: 'PAYMONGO', amount: 49.99 },
    { status: 'PENDING', provider: 'PAYMONGO', amount: 300 },
  ])

  assert.equal(result.count, 3)
  assert.equal(result.total, 255.34)
  assert.deepEqual(result.modes.cash, { amount: 125.1, count: 1 })
  assert.deepEqual(result.modes.bank_transfer, { amount: 80.25, count: 1 })
  assert.deepEqual(result.modes.gateway, { amount: 49.99, count: 1 })
})
