export const localSlotStart = (date, time, timeZone) => {
  const [year, month, day] = date.split('-').map(Number), [hour, minute = '00'] = time.split(':').map(Number)
  const target = Date.UTC(year, month - 1, day, hour, minute)
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(target))
  const local = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]))
  return new Date(target - (Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - target))
}

export const LATE_BOOKING_GRACE_MS = 60 * 60 * 1000

export function isBookableSlotStart(start, now = Date.now()) {
  return Number.isFinite(start) && start > now - LATE_BOOKING_GRACE_MS
}

export const formatBookingRange = (start, end, timeZone) => {
  const label = value => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric' }).format(new Date(value)).replace(/\s/g, '')
  return `BOOKED ${label(start)}-${label(end)}`
}

export function businessDateForCalendarSlot(dateKey, hour) {
  if (hour !== 0) return dateKey
  const date = new Date(`${dateKey}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

export function calendarOwnerKey(booking) {
  if (booking.player_id) return `player:${booking.player_id}`
  if (booking.guest_name?.trim()) return `guest:${booking.guest_name.trim().toLowerCase()}:${booking.guest_phone?.trim().toLowerCase() || ''}:${booking.guest_email?.trim().toLowerCase() || ''}`
  return `booking:${booking.id}`
}

export function withBookingOwnerGroups(bookings) {
  const ownerGroups = new Map()
  return bookings.map(booking => {
    const publicBooking = { ...booking }
    delete publicBooking.player_id
    delete publicBooking.guest_name
    delete publicBooking.guest_phone
    delete publicBooking.guest_email
    if (booking.status !== 'CONFIRMED') return publicBooking
    const owner = calendarOwnerKey(booking)
    if (!ownerGroups.has(owner)) ownerGroups.set(owner, `owner-${ownerGroups.size + 1}`)
    return { ...publicBooking, ownerGroup: ownerGroups.get(owner) }
  })
}

export function groupConfirmedTransactions(bookings, timeZone) {
  const bookingsByOwner = new Map()
  for (const booking of bookings) {
    if (booking.status !== 'CONFIRMED') continue
    const owner = booking.ownerGroup || calendarOwnerKey(booking)
    const key = JSON.stringify([booking.court_id, owner])
    const entries = bookingsByOwner.get(key) || []
    const start = localSlotStart(booking.booking_date, booking.start_time.slice(0, 5), timeZone).getTime()
    const durationHours = Math.max(1, Number(booking.duration_hours) || 1)
    entries.push({ booking, start, end: start + durationHours * 3600000 })
    bookingsByOwner.set(key, entries)
  }

  const blocks = []
  for (const entries of bookingsByOwner.values()) {
    entries.sort((a, b) => a.start - b.start)
    let current = null
    for (const entry of entries) {
      if (current && entry.start === current.end) {
        current.end = entry.end
      } else {
        if (current && current.end - current.start > 3600000) blocks.push(current)
        current = { courtId: entry.booking.court_id, date: entry.booking.booking_date, start: entry.start, end: entry.end }
      }
    }
    if (current && current.end - current.start > 3600000) blocks.push(current)
  }

  return blocks.map(block => ({ ...block, label: formatBookingRange(block.start, block.end, timeZone) }))
}
