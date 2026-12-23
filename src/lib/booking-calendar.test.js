import test from 'node:test'
import assert from 'node:assert/strict'
import { businessDateForCalendarSlot, groupConfirmedTransactions, isBookableSlotStart, LATE_BOOKING_GRACE_MS, localSlotStart, withBookingOwnerGroups } from './booking-calendar.js'

const booking = (id, start_time, duration_hours, player_id) => ({
  id,
  court_id: 'court-1',
  booking_date: '2026-12-23',
  start_time,
  duration_hours,
  player_id,
  status: 'CONFIRMED',
})

test('maps the final midnight calendar row to the following booking date', () => {
  assert.equal(businessDateForCalendarSlot('2026-12-23', 23), '2026-12-23')
  assert.equal(businessDateForCalendarSlot('2026-12-23', 0), '2026-12-24')
})

test('allows a 4 PM slot at 4:03 PM venue time', () => {
  const now = localSlotStart('2026-12-23', '16:03', 'Asia/Manila').getTime()
  const slotStart = localSlotStart('2026-12-23', '16:00', 'Asia/Manila').getTime()
  assert.equal(isBookableSlotStart(slotStart, now), true)
  assert.equal(isBookableSlotStart(now, now), true)
  assert.equal(isBookableSlotStart(now - LATE_BOOKING_GRACE_MS + 1, now), true)
})

test('closes late booking at the one-hour boundary', () => {
  const now = Date.parse('2026-12-23T08:03:00Z')
  assert.equal(isBookableSlotStart(now - LATE_BOOKING_GRACE_MS, now), false)
  assert.equal(isBookableSlotStart(now - LATE_BOOKING_GRACE_MS - 1, now), false)
})

test('merges consecutive bookings by the same player without merging another player', () => {
  const bookings = withBookingOwnerGroups([
    booking('solo', '20:00:00', 1, 'player-a'),
    booking('group-1', '21:00:00', 1, 'player-b'),
    booking('group-2', '22:00:00', 1, 'player-b'),
    booking('group-3', '23:00:00', 1, 'player-b'),
  ])
  const blocks = groupConfirmedTransactions(bookings, 'Asia/Manila')

  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].label, 'BOOKED 9PM-12AM')
})

test('keeps adjacent multi-hour bookings as separate blocks', () => {
  const bookings = withBookingOwnerGroups([
    booking('first', '18:00:00', 2, 'player-a'),
    booking('second', '20:00:00', 3, 'player-b'),
  ])
  const blocks = groupConfirmedTransactions(bookings, 'Asia/Manila')

  assert.deepEqual(blocks.map(block => block.label), ['BOOKED 6PM-8PM', 'BOOKED 8PM-11PM'])
})

test('merges adjacent multi-hour bookings belonging to the same player', () => {
  const bookings = withBookingOwnerGroups([
    booking('first', '18:00:00', 2, 'player-a'),
    booking('second', '20:00:00', 3, 'player-a'),
  ])
  const blocks = groupConfirmedTransactions(bookings, 'Asia/Manila')

  assert.deepEqual(blocks.map(block => block.label), ['BOOKED 6PM-11PM'])
})

test('exposes only opaque grouping tokens, not player or guest identity', () => {
  const bookings = withBookingOwnerGroups([
    { ...booking('one', '18:00:00', 1, 'player-a'), guest_name: 'Private Name', guest_email: 'private@example.com' },
    { ...booking('two', '19:00:00', 1, 'player-a'), guest_name: 'Private Name', guest_email: 'private@example.com' },
    { ...booking('three', '20:00:00', 1, 'player-b'), guest_name: 'Another Name', guest_email: 'another@example.com' },
  ])

  assert.equal(bookings[0].ownerGroup, bookings[1].ownerGroup)
  assert.notEqual(bookings[0].ownerGroup, bookings[2].ownerGroup)
  assert.equal(Object.hasOwn(bookings[0], 'player_id'), false)
  assert.equal(Object.hasOwn(bookings[0], 'guest_name'), false)
  assert.equal(Object.hasOwn(bookings[0], 'guest_email'), false)
})
