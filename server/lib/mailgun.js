const allowedApiHosts = new Set(['api.mailgun.net', 'api.eu.mailgun.net'])

export function buildBookingConfirmationEmail({ name, bookings, venueName = 'Pickle Me Court', timeZone = 'Asia/Manila' }) {
  if (!Array.isArray(bookings) || bookings.length === 0) throw new Error('At least one confirmed booking is required for an email.')

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])
  const formatClock = minutes => {
    const dayMinutes = ((minutes % 1440) + 1440) % 1440
    const hour = Math.floor(dayMinutes / 60)
    return `${hour % 12 || 12}:${String(dayMinutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
  }
  const bookingDetails = bookings.map(booking => {
    const startMinutes = Number(booking.start_time?.slice(0, 2)) * 60 + Number(booking.start_time?.slice(3, 5))
    const durationHours = Number(booking.duration_hours)
    if (!booking.booking_date || !Number.isFinite(startMinutes) || !Number.isInteger(durationHours) || durationHours < 1) {
      throw new Error(`Booking ${booking.id || '(unknown)'} has incomplete schedule details.`)
    }
    const date = new Date(`${booking.booking_date}T12:00:00Z`)
    if (!Number.isFinite(date.getTime())) throw new Error(`Booking ${booking.id || '(unknown)'} has an invalid date.`)
    const dateLabel = new Intl.DateTimeFormat('en-PH', {
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date)
    const endMinutes = startMinutes + durationHours * 60
    return {
      court: booking.courts?.name || 'Court',
      date: dateLabel,
      time: `${formatClock(startMinutes)} - ${formatClock(endMinutes)}${endMinutes >= 1440 ? ' (next day)' : ''}`,
      duration: `${durationHours} ${durationHours === 1 ? 'hour' : 'hours'}`,
      amount: new Intl.NumberFormat('en-PH', { style: 'currency', currency: booking.currency || 'PHP' }).format(Number(booking.total_price) || 0),
      id: booking.id,
    }
  })
  const greeting = name?.trim() || 'there'
  const subject = bookingDetails.length === 1 ? `Your booking is confirmed - ${venueName}` : `Your bookings are confirmed - ${venueName}`
  const text = [
    `Hello ${greeting},`,
    '',
    bookingDetails.length === 1 ? 'Your court booking is confirmed.' : 'Your court bookings are confirmed.',
    '',
    ...bookingDetails.flatMap((booking, index) => [
      `Booking ${index + 1}`,
      `Court: ${booking.court}`,
      `Date: ${booking.date}`,
      `Time: ${booking.time}`,
      `Duration: ${booking.duration}`,
      `Amount: ${booking.amount}`,
      `Reference: ${booking.id}`,
      '',
    ]),
    `Thank you for booking with ${venueName}.`,
  ].join('\n')
  const htmlBookings = bookingDetails.map((booking, index) => `
    <section style="margin:16px 0;padding:16px;border:1px solid #e5eae2;border-radius:8px">
      <h2 style="margin:0 0 10px;font-size:16px">Booking ${index + 1}</h2>
      <p style="margin:5px 0"><strong>Court:</strong> ${escapeHtml(booking.court)}</p>
      <p style="margin:5px 0"><strong>Date:</strong> ${escapeHtml(booking.date)}</p>
      <p style="margin:5px 0"><strong>Time:</strong> ${escapeHtml(booking.time)}</p>
      <p style="margin:5px 0"><strong>Duration:</strong> ${escapeHtml(booking.duration)}</p>
      <p style="margin:5px 0"><strong>Amount:</strong> ${escapeHtml(booking.amount)}</p>
      <p style="margin:5px 0;color:#68746a;font-size:12px"><strong>Reference:</strong> ${escapeHtml(booking.id)}</p>
    </section>`).join('')
  const html = `
    <div style="max-width:600px;margin:0 auto;padding:24px;font-family:Arial,sans-serif;color:#26342c">
      <h1 style="font-size:22px">${escapeHtml(venueName)}</h1>
      <p>Hello ${escapeHtml(greeting)},</p>
      <p>${bookingDetails.length === 1 ? 'Your court booking is confirmed.' : 'Your court bookings are confirmed.'}</p>
      ${htmlBookings}
      <p>Thank you for booking with ${escapeHtml(venueName)}.</p>
    </div>`

  return { subject, text, html }
}

export async function sendMailgunEmail({ to, subject, text, html }) {
  const apiKey = process.env.MAILGUN_API_KEY
  const domain = process.env.MAILGUN_DOMAIN
  const from = process.env.MAILGUN_FROM
  if (!apiKey || !domain || !from) {
    throw new Error('Mailgun is not configured. Set MAILGUN_API_KEY, MAILGUN_DOMAIN, and MAILGUN_FROM in the server environment.')
  }
  if (!to || !subject || (!text && !html)) throw new Error('Mailgun email requires a recipient, subject, and message body.')

  const baseUrl = new URL(process.env.MAILGUN_API_BASE_URL || 'https://api.mailgun.net')
  if (baseUrl.protocol !== 'https:' || !allowedApiHosts.has(baseUrl.hostname) || baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
    throw new Error('MAILGUN_API_BASE_URL must be https://api.mailgun.net or https://api.eu.mailgun.net.')
  }
  const form = new FormData()
  form.append('from', from)
  form.append('to', to)
  form.append('subject', subject)
  if (text) form.append('text', text)
  if (html) form.append('html', html)

  const response = await fetch(`${baseUrl.origin}/v3/${encodeURIComponent(domain)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}` },
    body: form,
  })
  const responseText = await response.text()
  let responseBody
  try {
    responseBody = responseText ? JSON.parse(responseText) : {}
  } catch {
    responseBody = { message: responseText }
  }
  if (!response.ok) {
    const detail = String(responseBody.message || `HTTP ${response.status}`).slice(0, 500)
    throw new Error(`Mailgun rejected the email: ${detail}`)
  }
  return responseBody
}
