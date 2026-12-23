import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeCustomerBookings } from './customer-metrics.js'

test('summarizes bookings and confirmed payments per registered customer', () => {
  const metrics = summarizeCustomerBookings([
    {
      player_id: 'player-a',
      booking_date: '2026-12-01',
      status: 'CONFIRMED',
      payments: [
        { amount: '300', status: 'CONFIRMED' },
        { amount: '100', status: 'REVIEW_REQUIRED' },
      ],
    },
    {
      player_id: 'player-a',
      booking_date: '2026-12-05',
      status: 'CANCELLED',
      payments: [{ amount: '200', status: 'PENDING' }],
    },
    {
      player_id: 'player-b',
      booking_date: '2026-12-06',
      status: 'CONFIRMED',
      payments: [{ amount: 450, status: 'CONFIRMED' }],
    },
    {
      player_id: null,
      booking_date: '2026-12-07',
      status: 'CONFIRMED',
      payments: [{ amount: 1000, status: 'CONFIRMED' }],
    },
  ])

  assert.deepEqual(metrics.get('player-a'), {
    totalBookings: 2,
    confirmedBookings: 1,
    cancelledBookings: 1,
    confirmedPayments: 1,
    pendingPayments: 1,
    paymentsToReview: 1,
    paidAmount: 300,
    lastBookingDate: '2026-12-05',
    lastConfirmedBookingDate: '2026-12-01',
  })
  assert.equal(metrics.get('player-b').paidAmount, 450)
  assert.equal(metrics.has(null), false)
})
