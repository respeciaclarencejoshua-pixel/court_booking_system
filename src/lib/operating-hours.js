function minutesFromTime(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || '').slice(0, 5))
  if (!match) throw new RangeError(`Invalid operating time: ${value}`)
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes !== 0)) {
    throw new RangeError(`Invalid operating time: ${value}`)
  }
  return hours * 60 + minutes
}

function closingMinute(openMinute, closeMinute) {
  if (closeMinute > openMinute) return closeMinute
  if (closeMinute === 0 && openMinute > 0) return 1440
  return closeMinute + 1440
}

function shiftDate(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function normalizeWeeklyOperatingHours(hours) {
  if (!hours || hours.closed || !hours.open_time || !hours.close_time || minutesFromTime(hours.close_time) !== 1440) return hours

  return { ...hours, open_time: '06:00:00', close_time: '01:00:00' }
}

export function buildOperatingHourSlots(date, openTime, closeTime, durationHours = 1) {
  const openMinute = minutesFromTime(openTime)
  const closeMinute = closingMinute(openMinute, minutesFromTime(closeTime))
  const durationMinutes = Number(durationHours) * 60
  if (!Number.isInteger(durationMinutes) || durationMinutes < 60) {
    throw new RangeError('Booking duration must be at least one whole hour.')
  }

  const slots = []
  for (let start = openMinute; start + durationMinutes <= closeMinute; start += 60) {
    const dayOffset = Math.floor(start / 1440)
    const hour = Math.floor((start % 1440) / 60)
    slots.push({
      time: `${String(hour).padStart(2, '0')}:00`,
      slotDate: shiftDate(date, dayOffset),
      overnight: dayOffset > 0,
    })
  }
  return slots
}

export function isWithinOperatingHours(slotDate, currentDate, time, durationHours, hours) {
  if (!hours || hours.closed || !hours.open_time || !hours.close_time) return false

  const openMinute = minutesFromTime(hours.open_time)
  const endMinute = closingMinute(openMinute, minutesFromTime(hours.close_time))
  const [hour, minute] = time.slice(0, 5).split(':').map(Number)
  const startMinute = hour * 60 + minute
  const durationMinutes = Number(durationHours) * 60

  if (slotDate === currentDate) {
    return startMinute >= openMinute && startMinute + durationMinutes <= endMinute
  }

  const nextDate = shiftDate(currentDate, 1)
  if (slotDate !== nextDate || endMinute <= 1440) return false
  return startMinute + durationMinutes <= endMinute - 1440
}
