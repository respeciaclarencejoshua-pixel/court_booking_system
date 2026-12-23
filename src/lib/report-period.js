function dateKey(date) {
  return date.toISOString().slice(0, 10)
}

export function getReportDateRange(period, today) {
  if (period === 'today') return { from: today, to: today }
  if (period === 'month') return { from: `${today.slice(0, 7)}-01`, to: today }
  if (period === 'week') {
    const start = new Date(`${today}T12:00:00Z`)
    start.setUTCDate(start.getUTCDate() - start.getUTCDay())
    return { from: dateKey(start), to: today }
  }
  throw new RangeError(`Unsupported report period: ${period}`)
}
