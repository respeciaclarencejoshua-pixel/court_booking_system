import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBookingConfirmationEmail, sendMailgunEmail } from './mailgun.js'

test('booking confirmation email includes booking details and escapes HTML', () => {
  const message = buildBookingConfirmationEmail({
    name: '<Customer>',
    venueName: 'Pickle Me Court',
    timeZone: 'Asia/Manila',
    bookings: [{
      id: 'booking-1',
      booking_date: '2026-12-23',
      start_time: '23:00:00',
      duration_hours: 2,
      total_price: 1200,
      courts: { name: '<Court>' },
    }],
  })

  assert.match(message.subject, /booking is confirmed/)
  assert.match(message.text, /11:00 PM - 1:00 AM \(next day\)/)
  assert.match(message.text, /1,200\.00/)
  assert.match(message.html, /&lt;Customer&gt;/)
  assert.match(message.html, /&lt;Court&gt;/)
})

test('Mailgun uses the configured domain and server-side Basic authentication', async () => {
  const names = ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'MAILGUN_FROM', 'MAILGUN_API_BASE_URL']
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  let request
  try {
    process.env.MAILGUN_API_KEY = 'test-secret'
    process.env.MAILGUN_DOMAIN = 'sandbox.example.mailgun.org'
    process.env.MAILGUN_FROM = 'Pickle Me Court <no-reply@example.com>'
    process.env.MAILGUN_API_BASE_URL = 'https://api.mailgun.net'
    globalThis.fetch = async (url, options) => {
      request = { url, options }
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'queued' }) }
    }

    const response = await sendMailgunEmail({ to: 'player@example.com', subject: 'Confirmed', text: 'Details' })

    assert.equal(response.id, 'queued')
    assert.equal(request.url, 'https://api.mailgun.net/v3/sandbox.example.mailgun.org/messages')
    assert.equal(request.options.headers.Authorization, `Basic ${Buffer.from('api:test-secret').toString('base64')}`)
    assert.equal(request.options.body.get('to'), 'player@example.com')
    assert.equal(request.options.body.get('text'), 'Details')
  } finally {
    globalThis.fetch = originalFetch
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})

test('Mailgun errors clearly when its server credentials are missing', async () => {
  const names = ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'MAILGUN_FROM']
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]))
  try {
    for (const name of names) delete process.env[name]
    await assert.rejects(
      sendMailgunEmail({ to: 'player@example.com', subject: 'Confirmed', text: 'Details' }),
      /Mailgun is not configured/,
    )
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
})
