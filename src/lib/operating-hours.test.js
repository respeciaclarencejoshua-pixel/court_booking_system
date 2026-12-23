import test from 'node:test'
import assert from 'node:assert/strict'
import { buildOperatingHourSlots, isWithinOperatingHours, normalizeWeeklyOperatingHours } from './operating-hours.js'

test('maps weekly midnight sentinel hours to the requested 6 AM to 1 AM schedule', () => {
  assert.deepEqual(normalizeWeeklyOperatingHours({
    open_time: '07:00:00',
    close_time: '24:00:00',
    closed: false,
  }), {
    open_time: '06:00:00',
    close_time: '01:00:00',
    closed: false,
  })
  assert.deepEqual(normalizeWeeklyOperatingHours({
    open_time: '07:00:00',
    close_time: '24:00:00',
    closed: true,
  }), {
    open_time: '07:00:00',
    close_time: '24:00:00',
    closed: true,
  })
})

test('builds a 6 AM to 1 AM schedule without exposing the 1 AM to 6 AM gap', () => {
  const slots = buildOperatingHourSlots('2026-12-23', '06:00', '01:00')
  const fourHourSlots = buildOperatingHourSlots('2026-12-23', '06:00', '01:00', 4)

  assert.equal(slots.length, 19)
  assert.deepEqual(slots[0], { time: '06:00', slotDate: '2026-12-23', overnight: false })
  assert.deepEqual(slots.at(-1), { time: '00:00', slotDate: '2026-12-24', overnight: true })
  assert.equal(slots.some(slot => slot.slotDate === '2026-12-24' && slot.time === '01:00'), false)
  assert.equal(fourHourSlots.length, 16)
  assert.deepEqual(fourHourSlots.at(-1), { time: '21:00', slotDate: '2026-12-23', overnight: false })
})

test('keeps longer bookings within the overnight closing time', () => {
  const hours = { open_time: '06:00', close_time: '01:00', closed: false }

  assert.equal(isWithinOperatingHours('2026-12-24', '2026-12-23', '00:00', 1, hours), true)
  assert.equal(isWithinOperatingHours('2026-12-24', '2026-12-23', '00:00', 2, hours), false)
  assert.equal(isWithinOperatingHours('2026-12-24', '2026-12-23', '01:00', 1, hours), false)
  assert.equal(isWithinOperatingHours('2026-12-23', '2026-12-23', '23:00', 2, hours), true)
  assert.equal(isWithinOperatingHours('2026-12-23', '2026-12-23', '22:00', 4, hours), false)
})

test('continues to honor midnight closing times', () => {
  const slots = buildOperatingHourSlots('2026-12-23', '06:00', '00:00')

  assert.equal(slots.length, 18)
  assert.equal(slots.at(-1).time, '23:00')
  assert.equal(slots.at(-1).slotDate, '2026-12-23')
  assert.equal(isWithinOperatingHours('2026-12-24', '2026-12-23', '00:00', 1, {
    open_time: '06:00',
    close_time: '00:00',
    closed: false,
  }), false)
})
