import express from 'express'
import cors from 'cors'
import { z } from 'zod'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { admin, requireAdmin, requireStaff, requireUser } from './lib/supabase.js'
import { sendConfirmedBookingEmails } from './lib/booking-email.js'
import { summarizeCustomerBookings } from './lib/customer-metrics.js'
import { businessDateForCalendarSlot, isBookableSlotStart, withBookingOwnerGroups } from '../src/lib/booking-calendar.js'
import { isWithinOperatingHours, normalizeWeeklyOperatingHours } from '../src/lib/operating-hours.js'

const app = express()
const port = Number(process.env.API_PORT || 3001)
const frontendOrigin = process.env.WEB_ORIGIN || 'http://localhost:5173'
app.use(cors({ origin: frontendOrigin, credentials: true }))
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
app.use(express.json({ limit: '100kb', verify: (req, _res, buffer) => { if (req.originalUrl.startsWith('/api/webhooks/paymongo')) req.rawBody = Buffer.from(buffer) } }))

const fail = (res, error, status = 400) => res.status(status).json({ error: error?.message || 'The request could not be completed.' })
const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
async function trySendBookingConfirmationEmails(bookingIds, source) {
  try {
    const result = await sendConfirmedBookingEmails(bookingIds)
    return { emailStatus: 'queued', emailsQueued: result.sent }
  } catch (error) {
    console.error(`${source} booking confirmation email failed:`, error.message)
    return { emailStatus: 'failed', emailError: error.message }
  }
}
const profileSchema = z.object({ fullName: z.string().min(2).max(100).optional(), phone: z.string().min(7).max(30).optional() })
const holdSchema = z.object({ courtId: z.string().uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startTime: z.string().regex(/^\d{2}:\d{2}$/), durationHours: z.number().int().min(1).max(4) })
const batchHoldSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), durationHours: z.number().int().min(1).max(4), slots: z.array(z.object({ courtId: z.string().uuid(), startTime: z.string().regex(/^\d{2}:\d{2}$/), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })).min(1).max(20) })
const groupPaymentSchema = z.object({ bookingIds: z.array(z.string().uuid()).min(1).max(20) })
const paymongoMethods = new Set(['qrph', 'gcash', 'paymaya', 'grab_pay', 'shopee_pay', 'card', 'dob', 'brankas', 'billease'])

function paymongoHeaders() {
  const secret = process.env.PAYMONGO_SECRET_KEY
  if (!secret) throw new Error('PayMongo is not configured. Add PAYMONGO_SECRET_KEY to the server .env file.')
  return { Authorization: `Basic ${Buffer.from(`${secret}:`).toString('base64')}`, 'Content-Type': 'application/json' }
}

async function paymongoRequest(path, options = {}) {
  const response = await fetch(`https://api.paymongo.com/v2${path}`, { ...options, headers: { ...paymongoHeaders(), ...options.headers } })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.errors?.[0]?.detail || body.errors?.[0]?.code || `PayMongo returned HTTP ${response.status}.`)
  return body.data
}
const requestSchema = z.object({ bookingId: z.string().uuid(), type: z.enum(['CANCELLATION', 'RESCHEDULING']), message: z.string().min(3).max(2000) })
const supportSchema = z.object({ message: z.string().min(8).max(4000) })
const adjustmentSchema = z.object({ bookingId: z.string().uuid().optional(), paymentId: z.string().uuid().optional(), type: z.enum(['APPLIED_TO_BOOKING', 'REFUND_ARRANGED']), amount: z.number().positive(), reference: z.string().max(255).optional(), staffNote: z.string().min(3).max(2000) })
const adminBookingSchema = z.object({ action: z.enum(['CREATE','HOLD','RESCHEDULE','CANCEL']), bookingId: z.string().uuid().nullable().optional(), playerId: z.string().uuid().nullable().optional(), guestName: z.string().trim().min(2).max(100).nullable().optional(), guestPhone: z.string().trim().min(7).max(30).nullable().optional(), guestEmail: z.string().trim().email().max(254).nullable().optional(), directBook: z.boolean().default(false), courtId: z.string().uuid().nullable().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), startTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), durationHours: z.number().int().min(1).max(4).nullable().optional(), reason: z.string().min(2).max(2000), acknowledgePaidChange: z.boolean().default(false) }).refine(value => value.action !== 'CREATE' || value.playerId || (value.guestName && value.guestPhone && value.guestEmail), { message: 'Enter the walk-in customer name, phone, and email before reserving.' }).refine(value => !value.directBook || value.action === 'CREATE', { message: 'Direct booking must create a booking.' })
const manualPaymentSchema = z.object({ bookingIds: z.array(z.string().uuid()).min(1).max(20), amount: z.number().positive(), method: z.string().min(2).max(40), reference: z.string().min(2).max(255), staffNote: z.string().min(3).max(2000), receiptPath: z.string().max(500).nullable().optional() })
const refundSchema = z.object({ paymentId: z.string().uuid(), amount: z.number().positive(), reference: z.string().min(2).max(255), staffNote: z.string().min(3).max(2000) })
const maintenanceSchema = z.object({ courtId: z.string().uuid().nullable(), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), reason: z.string().min(2).max(500) }).refine(value => new Date(value.endsAt) > new Date(value.startsAt), { message: 'End time must be after start time.' })
const priceOverrideSchema = z.object({ courtId: z.string().uuid(), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), pricePerHour: z.number().nonnegative(), reason: z.string().min(2).max(500) }).refine(value => new Date(value.endsAt) > new Date(value.startsAt), { message: 'End time must be after start time.' })
const exceptionSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), closed: z.boolean(), openTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(), closeTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(), note: z.string().max(500).default('') }).refine(value => value.closed || (value.openTime && value.closeTime && value.closeTime !== value.openTime), { message: 'Set different opening and closing times, or mark the venue closed.' })

function zonedTimeToUtc(date, time, timeZone) {
  const target = Date.parse(`${date}T${time}Z`)
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(target))
  const local = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]))
  const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second)
  return new Date(target - (represented - target))
}

function dateKeyInTimeZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function shiftDateKey(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

async function getOperatingHoursForDate(date) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
  const [weeklyResult, exceptionResult] = await Promise.all([
    admin.from('operating_hours').select('open_time,close_time,closed').eq('weekday', weekday).maybeSingle(),
    admin.from('operating_hour_exceptions').select('open_time,close_time,closed').eq('exception_date', date).maybeSingle(),
  ])
  const failed = [weeklyResult, exceptionResult].find(result => result.error)
  if (failed) return { hours: null, error: failed.error }
  return { hours: exceptionResult.data || normalizeWeeklyOperatingHours(weeklyResult.data), error: null }
}

async function getVenueTimezone() {
  const { data, error } = await admin.from('venue_settings').select('timezone').eq('id', 1).maybeSingle()
  if (error) return { timezone: null, error }
  return { timezone: data?.timezone || 'Asia/Manila', error: null }
}

function isWithinLateBookingLimit(date, time, timezone) {
  return isBookableSlotStart(zonedTimeToUtc(date, time, timezone).getTime())
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', configured: Boolean(admin) }))

app.get('/api/courts', async (_req, res) => {
  if (!admin) return res.status(503).json({ error: 'Court service is not configured.' })
  const { data, error } = await admin.from('courts').select('id,name,description,price_per_hour').eq('active', true).order('name')
  if (error) return fail(res, error, 503)
  res.json(data)
})

app.get('/api/availability', async (req, res) => {
  if (!admin) return res.status(503).json({ error: 'Court service is not configured.' })
  const parsedDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.date)
  if (!parsedDate.success) return res.status(400).json({ error: 'A valid booking date is required.' })
  const date = parsedDate.data
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
  const { data: settings, error: settingsError } = await admin.from('venue_settings').select('timezone,venue_name').eq('id', 1).maybeSingle()
  if (settingsError) return fail(res, settingsError, 503)
  const timeZone = settings?.timezone || 'Asia/Manila'
  const dayStart = zonedTimeToUtc(date, '00:00:00', timeZone)
  const previousDate = new Date(`${date}T12:00:00Z`)
  previousDate.setUTCDate(previousDate.getUTCDate() - 1)
  const previousDateKey = previousDate.toISOString().slice(0, 10)
  const nextDate = new Date(`${date}T12:00:00Z`)
  nextDate.setUTCDate(nextDate.getUTCDate() + 1)
  const nextDateKey = nextDate.toISOString().slice(0, 10)
  const followingDate = new Date(nextDate)
  followingDate.setUTCDate(followingDate.getUTCDate() + 1)
  const followingDateKey = followingDate.toISOString().slice(0, 10)
  const availabilityEnd = zonedTimeToUtc(followingDateKey, '00:00:00', timeZone)
  const nextWeekday = nextDate.getUTCDay()
  const [courtsResult, hoursResult, exceptionResult, nextHoursResult, nextExceptionResult, bookingsResult, maintenanceResult, pricesResult, rateRulesResult] = await Promise.all([
    admin.from('courts').select('id,name,description,price_per_hour').eq('active', true).order('name'),
    admin.from('operating_hours').select('open_time,close_time,closed').eq('weekday', weekday).maybeSingle(),
    admin.from('operating_hour_exceptions').select('open_time,close_time,closed,note').eq('exception_date', date).maybeSingle(),
    admin.from('operating_hours').select('open_time,close_time,closed').eq('weekday', nextWeekday).maybeSingle(),
    admin.from('operating_hour_exceptions').select('open_time,close_time,closed,note').eq('exception_date', nextDateKey).maybeSingle(),
    admin.from('bookings').select('id,court_id,booking_date,start_time,duration_hours,status,hold_expires_at,player_id,guest_name,guest_phone,guest_email').in('booking_date', [previousDateKey, date, nextDateKey]).in('status', ['HOLD', 'CONFIRMED']),
    admin.from('unavailable_periods').select('id,court_id,starts_at,ends_at').lt('starts_at', availabilityEnd.toISOString()).gt('ends_at', dayStart.toISOString()),
    admin.from('court_price_overrides').select('id,court_id,starts_at,ends_at,price_per_hour,reason').lt('starts_at', availabilityEnd.toISOString()).gt('ends_at', dayStart.toISOString()),
    admin.from('court_rate_rules').select('id,court_id,start_time,end_time,price_per_hour,weekdays').order('start_time'),
  ])
  const failed = [courtsResult, hoursResult, exceptionResult, nextHoursResult, nextExceptionResult, bookingsResult, maintenanceResult, pricesResult, rateRulesResult].find(result => result.error)
  if (failed) return fail(res, failed.error, 503)
  const now = Date.now()
  const bookings = withBookingOwnerGroups((bookingsResult.data || []).filter(row => row.status === 'CONFIRMED' || !row.hold_expires_at || new Date(row.hold_expires_at).getTime() > now))
  res.set('Cache-Control', 'no-store')
  res.json({ venueName: settings?.venue_name || 'Pickle Me Court', courts: courtsResult.data || [], hours: exceptionResult.data || normalizeWeeklyOperatingHours(hoursResult.data), nextHours: nextExceptionResult.data || normalizeWeeklyOperatingHours(nextHoursResult.data), timezone: timeZone, bookings, maintenance: maintenanceResult.data || [], priceOverrides: pricesResult.data || [], rateRules: rateRulesResult.data || [], updatedAt: new Date(now).toISOString() })
})

app.use('/api/profile', requireUser)
app.get('/api/profile', async (req, res) => {
  const { data, error } = await admin.from('profiles').select('id,full_name,phone,email_verified_at,phone_verified_at,role').eq('id', req.user.id).single()
  if (error) return fail(res, error, 404)
  res.json({ ...data, email: req.user.email, emailVerifiedAt: data.email_verified_at || (req.user.email_confirmed_at ? req.user.email_confirmed_at : null), phoneVerifiedAt: data.phone_verified_at })
})
app.patch('/api/profile', async (req, res) => {
  const result = profileSchema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ error: result.error.issues[0].message })
  const patch = {}
  if (result.data.fullName) patch.full_name = result.data.fullName
  if (result.data.phone) patch.phone = result.data.phone
  const { data, error } = await admin.from('profiles').update(patch).eq('id', req.user.id).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'PROFILE_UPDATED', entity_type: 'profile', entity_id: req.user.id })
  res.json(data)
})

app.use('/api/bookings', requireUser)
app.get('/api/bookings/mine', async (req, res) => {
  const { error: expiryError } = await admin.rpc('expire_booking_holds')
  if (expiryError) return fail(res, expiryError, 503)
  const { data, error } = await admin.from('bookings').select('*,courts(name,description)').eq('player_id', req.user.id).order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})
app.post('/api/bookings/holds', async (req, res) => {
  const parsed = batchHoldSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { hours, error: hoursError } = await getOperatingHoursForDate(parsed.data.date)
  if (hoursError) return fail(res, hoursError, 503)
  if (parsed.data.slots.some(slot => !isWithinOperatingHours(slot.date || parsed.data.date, parsed.data.date, slot.startTime, parsed.data.durationHours, hours))) {
    return res.status(400).json({ error: 'Bookings are available from 6:00 AM through 1:00 AM only.' })
  }
  const { timezone, error: timezoneError } = await getVenueTimezone()
  if (timezoneError) return fail(res, timezoneError, 503)
  if (parsed.data.slots.some(slot => !isWithinLateBookingLimit(slot.date || parsed.data.date, slot.startTime, timezone))) {
    return res.status(400).json({ error: 'Court slots can only be booked for up to one hour after they start.' })
  }
  const { data: profile, error: profileError } = await admin.from('profiles').select('phone_verified_at').eq('id', req.user.id).single()
  if (profileError) return fail(res, profileError)
  if (!req.user.email_confirmed_at && !profile.phone_verified_at) return res.status(403).json({ error: 'Verify your email or phone number before booking.' })
  const { data, error } = await admin.rpc('create_booking_holds', { p_player_id: req.user.id, p_booking_date: parsed.data.date, p_duration_hours: parsed.data.durationHours, p_slots: parsed.data.slots })
  if (error) return fail(res, error, error.message.includes('not available') ? 409 : 400)
  res.status(201).json({ bookings: data })
})
app.post('/api/bookings/hold', async (req, res) => {
  const parsed = holdSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const businessDate = parsed.data.startTime < '06:00' ? shiftDateKey(parsed.data.date, -1) : parsed.data.date
  const { hours, error: hoursError } = await getOperatingHoursForDate(businessDate)
  if (hoursError) return fail(res, hoursError, 503)
  if (!isWithinOperatingHours(parsed.data.date, businessDate, parsed.data.startTime, parsed.data.durationHours, hours)) {
    return res.status(400).json({ error: 'Bookings are available from 6:00 AM through 1:00 AM only.' })
  }
  const { timezone, error: timezoneError } = await getVenueTimezone()
  if (timezoneError) return fail(res, timezoneError, 503)
  if (!isWithinLateBookingLimit(parsed.data.date, parsed.data.startTime, timezone)) {
    return res.status(400).json({ error: 'Court slots can only be booked for up to one hour after they start.' })
  }
  const { data: profile, error: profileError } = await admin.from('profiles').select('phone_verified_at').eq('id', req.user.id).single()
  if (profileError) return fail(res, profileError)
  if (!req.user.email_confirmed_at && !profile.phone_verified_at) return res.status(403).json({ error: 'Verify your email or phone number before booking.' })
  const { data, error } = await admin.rpc('create_booking_hold', { p_player_id: req.user.id, p_court_id: parsed.data.courtId, p_booking_date: parsed.data.date, p_start_time: parsed.data.startTime, p_duration_hours: parsed.data.durationHours })
  if (error) return fail(res, error, error.message.includes('not available') ? 409 : 400)
  res.status(201).json(data)
})

app.post('/api/booking-requests', requireUser, async (req, res) => {
  const parsed = requestSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { data: booking, error: bookingError } = await admin.from('bookings').select('id').eq('id', parsed.data.bookingId).eq('player_id', req.user.id).eq('status', 'CONFIRMED').single()
  if (bookingError || !booking) return res.status(404).json({ error: 'Confirmed booking not found.' })
  const { data, error } = await admin.from('booking_requests').insert({ booking_id: parsed.data.bookingId, type: parsed.data.type, message: parsed.data.message, player_id: req.user.id, status: 'PENDING' }).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: `BOOKING_${parsed.data.type}_REQUESTED`, entity_type: 'booking_request', entity_id: data.id })
  res.status(201).json(data)
})

app.get('/api/booking-requests/mine', requireUser, async (req, res) => {
  const { data, error } = await admin.from('booking_requests').select('*,bookings!booking_requests_booking_id_fkey(booking_date,start_time,status)').eq('player_id', req.user.id).order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})

app.post('/api/support-messages', requireUser, async (req, res) => {
  const parsed = supportSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { data, error } = await admin.from('support_messages').insert({ player_id: req.user.id, message: parsed.data.message, contact_email: req.user.email, status: 'OPEN' }).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'SUPPORT_MESSAGE_CREATED', entity_type: 'support_message', entity_id: data.id })
  res.status(201).json(data)
})
app.get('/api/notifications/mine', requireUser, async (req, res) => {
  const { data, error } = await admin.from('notification_log').select('id,type,payload,created_at').eq('player_id', req.user.id).order('created_at', { ascending: false }).limit(20)
  if (error) return fail(res, error)
  res.json(data || [])
})

app.post('/api/payments/checkout', requireUser, async (req, res) => {
  const bookingId = z.string().uuid().safeParse(req.body.bookingId)
  if (!bookingId.success) return res.status(400).json({ error: 'A valid booking ID is required.' })
  const { data, error } = await admin.rpc('prepare_payment_checkout', { p_player_id: req.user.id, p_booking_id: bookingId.data })
  if (error) return fail(res, error, 409)
  if (!process.env.XENDIT_SECRET_KEY && !process.env.PAYMONGO_SECRET_KEY) return res.json({ checkoutUrl: null, booking: data, message: 'Payment provider credentials are not configured.' })
  return res.status(501).json({ error: 'The payment provider is selected but checkout is not configured. Add provider credentials and webhook secrets before accepting payments.' })
})

app.post('/api/payments/checkout-group', requireUser, async (req, res) => {
  const parsed = groupPaymentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Choose between 1 and 20 active payment holds.' })
  const bookingIds = [...new Set(parsed.data.bookingIds)]
  if (bookingIds.length !== parsed.data.bookingIds.length) return res.status(400).json({ error: 'A booking was included more than once.' })
  const paymongoMode = (process.env.PAYMONGO_MODE || 'test').toLowerCase()
  const secretKey = process.env.PAYMONGO_SECRET_KEY || ''
  if (!['test', 'live'].includes(paymongoMode)) return res.status(500).json({ error: 'PAYMONGO_MODE must be test or live.' })
  if (!secretKey || !process.env.PAYMONGO_WEBHOOK_SECRET) return res.status(503).json({ error: 'Add the PayMongo secret key and webhook signing secret to the server .env before enabling checkout.' })
  if (!secretKey.startsWith(paymongoMode === 'live' ? 'sk_live_' : 'sk_test_')) return res.status(503).json({ error: `PAYMONGO_MODE=${paymongoMode} does not match the configured PayMongo secret key.` })
  const methods = (process.env.PAYMONGO_PAYMENT_METHODS || 'qrph').split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  if (!methods.length || methods.some(method => !paymongoMethods.has(method))) return res.status(500).json({ error: 'PAYMONGO_PAYMENT_METHODS contains an unsupported method.' })
  const { data: existingItems, error: existingError } = await admin.from('payment_group_items')
    .select('payment_group_id,payment_groups!inner(id,player_id,status,provider_checkout_id,checkout_url,amount)')
    .in('booking_id', bookingIds).eq('payment_groups.player_id', req.user.id).eq('payment_groups.status', 'PENDING')
  if (existingError) return fail(res, existingError, 503)
  if (existingItems?.length) {
    const existingGroup = existingItems[0].payment_groups
    if (existingItems.length !== bookingIds.length || existingItems.some(item => item.payment_group_id !== existingGroup.id)) return res.status(409).json({ error: 'Some holds already belong to a different payment checkout. Refresh My bookings and try again.' })
    if (!existingGroup.provider_checkout_id || !existingGroup.checkout_url) return res.status(409).json({ error: 'A checkout is already being prepared for these holds. Refresh My bookings in a moment.' })
    return res.json({ checkoutUrl: existingGroup.checkout_url, paymentGroupId: existingGroup.id, amount: existingGroup.amount, reused: true })
  }
  const { data: group, error: groupError } = await admin.rpc('create_paymongo_payment_group', { p_player_id: req.user.id, p_booking_ids: bookingIds })
  if (groupError) return fail(res, groupError, 409)
  const amountCents = Math.round(Number(group.amount) * 100)
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return res.status(400).json({ error: 'The booking total is invalid.' })
  const origin = process.env.WEB_ORIGIN || 'http://localhost:5173'
  const successUrl = process.env.PAYMONGO_SUCCESS_URL || `${origin}/?payment=success&payment_group=${group.id}`
  const cancelUrl = process.env.PAYMONGO_CANCEL_URL || `${origin}/?payment=cancelled&payment_group=${group.id}`
  try {
    const checkout = await paymongoRequest('/checkout_sessions', {
      method: 'POST',
      body: JSON.stringify({ data: { attributes: {
        line_items: [{ name: `${group.booking_count} court booking${group.booking_count === 1 ? '' : 's'}`, amount: amountCents, currency: 'PHP', quantity: 1 }],
        payment_method_types: methods,
        description: 'Pickle Me Court reservation',
        reference_number: group.id,
        metadata: { payment_group_id: group.id },
        success_url: successUrl,
        cancel_url: cancelUrl,
        send_email_receipt: false,
        show_description: true,
        show_line_items: true,
      } } }),
    })
    const checkoutUrl = checkout.attributes?.checkout_url
    if (!checkout.id || !checkoutUrl) throw new Error('PayMongo did not return a checkout URL.')
    const { error: attachError } = await admin.rpc('attach_paymongo_checkout', { p_group_id: group.id, p_checkout_id: checkout.id, p_checkout_url: checkoutUrl })
    if (attachError) throw attachError
    res.json({ checkoutUrl, paymentGroupId: group.id, amount: group.amount, currency: 'PHP' })
  } catch (error) {
    console.error('PayMongo checkout creation failed:', error.message)
    const { data: failedGroup } = await admin.from('payment_groups').update({ status: 'FAILED', updated_at: new Date().toISOString() })
      .eq('id', group.id).eq('status', 'PENDING').is('provider_checkout_id', null).select('id').maybeSingle()
    if (failedGroup) {
      const { data: failedItems } = await admin.from('payment_group_items').select('payment_id').eq('payment_group_id', group.id)
      await admin.from('payment_group_items').delete().eq('payment_group_id', group.id)
      if (failedItems?.length) await admin.from('payments').update({ provider: 'PENDING_PROVIDER', updated_at: new Date().toISOString() }).in('id', failedItems.map(item => item.payment_id)).eq('status', 'PENDING')
    }
    res.status(502).json({ error: `Could not create PayMongo checkout: ${error.message}` })
  }
})

app.get('/api/payments/groups/:id', requireUser, async (req, res) => {
  const groupId = z.string().uuid().safeParse(req.params.id)
  if (!groupId.success) return res.status(400).json({ error: 'A valid payment group ID is required.' })
  const { data, error } = await admin.from('payment_groups').select('id,status,amount,currency,player_id').eq('id', groupId.data).eq('player_id', req.user.id).maybeSingle()
  if (error) return fail(res, error, 503)
  if (!data) return res.status(404).json({ error: 'Payment group was not found.' })
  res.json({ id: data.id, status: data.status, amount: data.amount, currency: data.currency })
})

app.post('/api/webhooks/paymongo', async (req, res) => {
  const webhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET
  const signatureHeader = req.headers['paymongo-signature']
  if (!webhookSecret || !signatureHeader || !req.rawBody) return res.status(401).json({ error: 'PayMongo webhook verification is not configured.' })
  const parts = Object.fromEntries(String(signatureHeader).split(',').map(part => part.trim().split('=')))
  const timestamp = Number(parts.t)
  const event = req.body?.data
  const attributes = event?.attributes
  const livemode = attributes?.livemode === true
  const provided = livemode ? parts.li : parts.te
  if (livemode !== ((process.env.PAYMONGO_MODE || 'test').toLowerCase() === 'live')) return res.status(401).json({ error: 'PayMongo webhook mode does not match this server.' })
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !provided) return res.status(401).json({ error: 'PayMongo webhook signature is invalid or expired.' })
  const expected = createHmac('sha256', webhookSecret).update(`${parts.t}.${req.rawBody.toString('utf8')}`).digest('hex')
  const expectedBuffer = Buffer.from(expected, 'hex'), providedBuffer = Buffer.from(provided, 'hex')
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) return res.status(401).json({ error: 'PayMongo webhook signature is invalid.' })
  if (attributes?.type !== 'checkout_session.payment.paid') return res.json({ received: true, ignored: true })

  const sessionId = attributes.data?.id
  if (!sessionId || !event.id) return res.status(400).json({ error: 'The PayMongo payment event is incomplete.' })
  try {
    const { data: group, error: groupError } = await admin.from('payment_groups').select('id,amount,currency,status,provider_checkout_id').eq('provider_checkout_id', sessionId).maybeSingle()
    if (groupError) return fail(res, groupError, 503)
    if (!group) return res.status(404).json({ error: 'The PayMongo checkout session is not recognized.' })
    const checkout = await paymongoRequest(`/checkout_sessions/${encodeURIComponent(sessionId)}`)
    const checkoutAttributes = checkout.attributes || {}
    if (checkoutAttributes.reference_number !== group.id || checkout.id !== group.provider_checkout_id) return res.status(400).json({ error: 'The PayMongo checkout reference does not match this booking group.' })
    const paidPayments = (checkoutAttributes.payments || []).filter(payment => payment.attributes?.status === 'paid')
    const payment = paidPayments.find(item => Number(item.attributes?.amount) === Math.round(Number(group.amount) * 100) && String(item.attributes?.currency).toUpperCase() === group.currency.toUpperCase())
    if (paidPayments.length !== 1 || !payment) return res.status(400).json({ error: 'The confirmed PayMongo amount does not match the booking total.' })
    const paymentType = payment.attributes?.source?.type || payment.attributes?.payment_method?.type || 'unknown'
    const verifiedPayload = { event_type: attributes.type, livemode, session_id: sessionId, payment_id: payment.id, amount: group.amount, currency: group.currency, payment_method: paymentType }
    const { data: result, error } = await admin.rpc('confirm_paymongo_payment_group', { p_checkout_id: sessionId, p_payment_id: payment.id, p_event_id: event.id, p_payload: verifiedPayload })
    if (error) return fail(res, error, 503)
    let emailResult = { emailStatus: 'not_sent' }
    if (result.status === 'CONFIRMED') {
      const { data: groupItems, error: groupItemsError } = await admin.from('payment_group_items').select('booking_id').eq('payment_group_id', group.id)
      if (groupItemsError) {
        console.error('PayMongo confirmed booking email lookup failed:', groupItemsError.message)
        emailResult = { emailStatus: 'failed', emailError: groupItemsError.message }
      } else if (!groupItems?.length) {
        emailResult = { emailStatus: 'failed', emailError: 'No bookings were found for the confirmed payment.' }
      } else {
        emailResult = await trySendBookingConfirmationEmails(groupItems.map(item => item.booking_id), 'PayMongo')
      }
    }
    if (emailResult.emailStatus === 'failed') return res.status(503).json({ received: false, status: result.status, ...emailResult })
    res.json({ received: true, status: result.status, ...emailResult })
  } catch (error) {
    console.error('PayMongo webhook verification failed:', error.message)
    res.status(502).json({ error: 'Payment confirmation could not be verified. PayMongo can retry this webhook.' })
  }
})
app.get('/api/staff/bookings', requireUser, requireStaff, async (req, res) => {
  const { data, error } = await admin.from('bookings').select('*,profiles!bookings_player_id_fkey(full_name),courts(name)').order('booking_date', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})
app.get('/api/staff/payments', requireUser, requireStaff, async (_req, res) => {
  const { data, error } = await admin.from('payments').select('*,bookings(id,status,payment_status,booking_date,start_time,total_price,guest_name,profiles!bookings_player_id_fkey(full_name),courts(name))').in('status', ['REVIEW_REQUIRED','CONFIRMED']).order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})

app.get('/api/staff/requests', requireUser, requireStaff, async (_req, res) => {
  const { data, error } = await admin.from('booking_requests').select('*,bookings!booking_requests_booking_id_fkey(*),profiles!booking_requests_player_id_fkey(full_name)').order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})
app.patch('/api/staff/requests/:id', requireUser, requireStaff, async (req, res) => {
  const parsed = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), staffNote: z.string().min(2).max(2000) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { data, error } = await admin.rpc('review_booking_request', { p_request_id: req.params.id, p_staff_id: req.user.id, p_decision: parsed.data.decision, p_staff_note: parsed.data.staffNote })
  if (error) return fail(res, error, 409)
  res.json(data)
})
app.get('/api/staff/support-messages', requireUser, requireStaff, async (_req, res) => {
  const { data, error } = await admin.from('support_messages').select('*,profiles!support_messages_player_id_fkey(full_name)').order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})
app.patch('/api/staff/support-messages/:id', requireUser, requireStaff, async (req,res) => {
  const parsed=z.object({status:z.enum(['OPEN','IN_PROGRESS','RESOLVED']),staffNote:z.string().min(2).max(2000)}).safeParse(req.body)
  if(!parsed.success)return res.status(400).json({error:parsed.error.issues[0].message})
  const {data,error}=await admin.from('support_messages').update({status:parsed.data.status,staff_note:parsed.data.staffNote,handled_by:req.user.id,handled_at:new Date().toISOString()}).eq('id',req.params.id).select().single()
  if(error)return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'SUPPORT_MESSAGE_REVIEWED',entity_type:'support_message',entity_id:data.id,metadata:{status:data.status,staff_note:data.staff_note}})
  res.json(data)
})
app.post('/api/staff/payment-adjustments', requireUser, requireStaff, async (req, res) => {
  const parsed = adjustmentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { data, error } = await admin.from('payment_adjustments').insert({ ...parsed.data, staff_id: req.user.id }).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'PAYMENT_ADJUSTMENT_RECORDED', entity_type: 'payment_adjustment', entity_id: data.id, metadata: { type: data.type, amount: data.amount, reference: data.reference } })
  res.status(201).json(data)
})

app.get('/api/admin/dashboard', requireUser, requireAdmin, async (req, res) => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.date)
  if (!day.success) return res.status(400).json({ error: 'A valid dashboard date is required.' })
  const settingsResult = await admin.from('venue_settings').select('timezone').eq('id', 1).single()
  if (settingsResult.error) return fail(res, settingsResult.error)
  const timezone = settingsResult.data.timezone || 'Asia/Manila'
  const next = new Date(`${day.data}T12:00:00Z`); next.setUTCDate(next.getUTCDate() + 1)
  const endDay = next.toISOString().slice(0, 10)
  const from = zonedTimeToUtc(day.data, '00:00:00', timezone).toISOString(), until = zonedTimeToUtc(endDay, '00:00:00', timezone).toISOString()
  const [bookingsResult, requestsResult, supportResult, maintenanceResult, hoursResult, exceptionResult, reviewPaymentsResult, courtsResult] = await Promise.all([
    admin.from('bookings').select('id,court_id,booking_date,start_time,duration_hours,total_price,status,payment_status,hold_expires_at,player:profiles!bookings_player_id_fkey(full_name),courts(name),payments(amount,status,provider)').eq('booking_date', day.data),
    admin.from('booking_requests').select('id').eq('status', 'PENDING'),
    admin.from('support_messages').select('id').in('status', ['OPEN','IN_PROGRESS']),
    admin.from('unavailable_periods').select('id,court_id,starts_at,ends_at,reason,courts(name)').lt('starts_at', until).gt('ends_at', from),
    admin.from('operating_hours').select('open_time,close_time,closed').eq('weekday', new Date(`${day.data}T12:00:00Z`).getUTCDay()).maybeSingle(),
    admin.from('operating_hour_exceptions').select('open_time,close_time,closed,note').eq('exception_date', day.data).maybeSingle(),
    admin.from('payments').select('id,amount,status,provider,receipt_reference,created_at,booking_id').in('status', ['REVIEW_REQUIRED','FAILED']).order('created_at', { ascending: false }).limit(100),
    admin.from('courts').select('id,name,price_per_hour').eq('active', true).order('name'),
  ])
  const failed = [bookingsResult,requestsResult,supportResult,maintenanceResult,hoursResult,exceptionResult,reviewPaymentsResult,courtsResult].find(result => result.error)
  if (failed) return fail(res, failed.error)
  const bookings = bookingsResult.data || [], now = Date.now()
  const active = bookings.filter(item => item.status === 'CONFIRMED' || (item.status === 'HOLD' && item.hold_expires_at && new Date(item.hold_expires_at).getTime() > now))
  const hours = exceptionResult.data || normalizeWeeklyOperatingHours(hoursResult.data)
  const opensAt=hours?.open_time?Number(hours.open_time.slice(0,2))+Number(hours.open_time.slice(3,5))/60:0
  const closesAt=hours?.close_time?Number(hours.close_time.slice(0,2))+Number(hours.close_time.slice(3,5))/60:0
  const openHours=hours&&!hours.closed?Math.max(0,closesAt<=opensAt?closesAt+24-opensAt:closesAt-opensAt):0
  const bookedHours = active.reduce((sum,item) => sum + Number(item.duration_hours),0)
  const conflicts = active.filter((item,index) => active.slice(index+1).some(other => other.court_id === item.court_id && item.start_time < `${String(Number(other.start_time.slice(0,2))+Number(other.duration_hours)).padStart(2,'0')}:00` && other.start_time < `${String(Number(item.start_time.slice(0,2))+Number(item.duration_hours)).padStart(2,'0')}:00`))
  const expiringHolds = active.filter(item => item.status === 'HOLD' && new Date(item.hold_expires_at).getTime() <= now + 5 * 60_000)
  const cancellationsToday = bookings.filter(item => item.status === 'CANCELLED').length
  const confirmedRevenue = bookings.flatMap(item => item.payments || []).filter(item => item.status === 'CONFIRMED').reduce((sum,item) => sum + Number(item.amount),0)
  const courtSummary=(courtsResult.data||[]).map(court=>{const rows=active.filter(item=>item.court_id===court.id).sort((a,b)=>a.start_time.localeCompare(b.start_time)),confirmed=rows.filter(item=>item.status==='CONFIRMED');return {id:court.id,name:court.name,pricePerHour:Number(court.price_per_hour),confirmedBookings:confirmed.length,holds:rows.filter(item=>item.status==='HOLD').length,bookedHours:confirmed.reduce((sum,item)=>sum+Number(item.duration_hours),0),revenue:confirmed.reduce((sum,item)=>sum+(item.payments||[]).filter(payment=>payment.status==='CONFIRMED').reduce((paid,payment)=>paid+Number(payment.amount),0),0),nextBooking:rows.find(item=>item.start_time>=new Date().toLocaleTimeString('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}))||null}})
  res.json({ date: day.data, courts:courtSummary, bookingsToday: bookings.length, activeBookings: active.length, activeHolds: active.filter(item=>item.status==='HOLD').length, cancellationsToday, occupancy: courtsResult.data?.length && openHours ? Math.min(100, Math.round(bookedHours/(courtsResult.data.length*openHours)*100)) : 0, confirmedRevenue, paymentsToReview: reviewPaymentsResult.data?.length || 0, pendingRequests: requestsResult.data?.length || 0, openSupport: supportResult.data?.length || 0, expiringHolds, conflicts, maintenance: maintenanceResult.data || [], closed: Boolean(hours?.closed), openHours: hours })
})

app.get('/api/admin/bookings', requireUser, requireAdmin, async (req,res) => {
  const from = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.from)
  const to = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.to)
  if (!from.success || !to.success || from.data > to.data) return res.status(400).json({error:'Choose a valid booking date range.'})
  let query = admin.from('bookings').select('*,profiles!bookings_player_id_fkey(full_name),courts(name),payments(id,amount,status,provider,receipt_reference,created_at)').gte('booking_date',from.data).lte('booking_date',shiftDateKey(to.data,1)).neq('status','CANCELLED').order('booking_date').order('start_time')
  if (req.query.status && req.query.status !== 'ALL') query = query.eq('status',req.query.status)
  if (req.query.courtId) query = query.eq('court_id',req.query.courtId)
  const {data,error}=await query.limit(1000)
  if(error) return fail(res,error)
  res.json(data||[])
})
app.get('/api/admin/bookings/:id/customer', requireUser, requireAdmin, async (req,res) => {
  const {data,error}=await admin.from('bookings').select('player_id,guest_name,guest_phone,guest_email,total_price,payment_status,profiles!bookings_player_id_fkey(full_name,phone)').eq('id',req.params.id).maybeSingle()
  if(error) return fail(res,error)
  if(!data) return res.status(404).json({error:'Booking not found.'})
  let email=data.guest_email||null
  if(data.player_id) {
    const {data:userData,error:userError}=await admin.auth.admin.getUserById(data.player_id)
    if(userError) return fail(res,userError)
    email=userData.user?.email||null
  }
  res.json({name:data.guest_name||data.profiles?.full_name||'Customer',phone:data.guest_phone||data.profiles?.phone||null,email,registered:Boolean(data.player_id),player_id:data.player_id,guest_name:data.guest_name,guest_phone:data.guest_phone,guest_email:data.guest_email,total_price:data.total_price,payment_status:data.payment_status})
})
app.get('/api/admin/players', requireUser, requireAdmin, async (req,res) => {
  const search=String(req.query.search||'').trim()
  if(search.length<2) return res.json([])
  const {data,error}=await admin.from('profiles').select('id,full_name,phone,role').eq('role','PLAYER').ilike('full_name',`%${search.replace(/[%_]/g,'')}%`).order('full_name').limit(20)
  if(error) return fail(res,error)
  const players=await Promise.all((data||[]).map(async player=>{const {data:userData}=await admin.auth.admin.getUserById(player.id);return {...player,email:userData.user?.email||null}}))
  res.json(players)
})
app.post('/api/admin/bookings', requireUser, requireAdmin, asyncRoute(async (req,res) => {
  const parsed=adminBookingSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  const value=parsed.data
  if(['CREATE','HOLD'].includes(value.action)&&!value.playerId&&!value.guestName) return res.status(400).json({error:'Choose a registered player or enter a walk-in name.'})
  if(['CREATE','HOLD','RESCHEDULE'].includes(value.action)&&value.date&&value.startTime&&value.durationHours) {
    const businessDate=value.startTime<'06:00'?shiftDateKey(value.date,-1):value.date
    const {hours,error:hoursError}=await getOperatingHoursForDate(businessDate)
    if(hoursError)return fail(res,hoursError,503)
    if(!isWithinOperatingHours(value.date,businessDate,value.startTime,value.durationHours,hours))return res.status(400).json({error:'Bookings are available from 6:00 AM through 1:00 AM only.'})
    const {timezone,error:timezoneError}=await getVenueTimezone()
    if(timezoneError)return fail(res,timezoneError,503)
    if(!isWithinLateBookingLimit(value.date,value.startTime,timezone))return res.status(400).json({error:'Court slots can only be booked for up to one hour after they start.'})
  }
  const createWalkIn=value.action==='CREATE'&&!value.playerId
  let result
  try { result=createWalkIn?await admin.rpc('admin_create_booking_with_contact',{p_actor_id:req.user.id,p_player_id:null,p_guest_name:value.guestName||null,p_guest_phone:value.guestPhone||null,p_guest_email:value.guestEmail||null,p_court_id:value.courtId||null,p_booking_date:value.date||null,p_start_time:value.startTime||null,p_duration_hours:value.durationHours||null,p_reason:value.reason}):await admin.rpc('admin_manage_booking',{p_actor_id:req.user.id,p_action:value.action,p_booking_id:value.bookingId||null,p_player_id:value.playerId||null,p_guest_name:value.guestName||null,p_court_id:value.courtId||null,p_booking_date:value.date||null,p_start_time:value.startTime||null,p_duration_hours:value.durationHours||null,p_reason:value.reason,p_acknowledge_paid_change:value.acknowledgePaidChange}) } catch(error) { console.error('Admin booking RPC failed:',error); return fail(res,error,409) }
  const {data,error}=result
  if(error) return fail(res,error,409)
  const emailResult = value.action === 'CREATE' && data.status === 'CONFIRMED'
    ? await trySendBookingConfirmationEmails([data.id], 'Admin-created')
    : { emailStatus: 'not_applicable' }
  res.json({ booking: data, ...emailResult })
}))
app.get('/api/admin/hours', requireUser, requireAdmin, async (_req,res) => {
  const {data,error}=await admin.from('operating_hours').select('*').order('weekday')
  if(error) return fail(res,error)
  res.json(data||[])
})
app.patch('/api/admin/hours/:weekday', requireUser, requireAdmin, async (req,res) => {
  const weekday=Number(req.params.weekday)
  const parsed=z.object({openTime:z.string().regex(/^\d{2}:\d{2}$/),closeTime:z.string().regex(/^\d{2}:\d{2}$/),closed:z.boolean()}).refine(row=>row.closed||row.closeTime!==row.openTime,{message:'Opening and closing times must differ; an earlier closing time means the following day.'}).safeParse(req.body)
  if(!Number.isInteger(weekday)||weekday<0||weekday>6) return res.status(400).json({error:'Invalid weekday.'})
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0]?.message||'Set different opening and closing hours; closing earlier than opening means next day.'})
  const {data,error}=await admin.from('operating_hours').update({open_time:parsed.data.openTime,close_time:parsed.data.closeTime,closed:parsed.data.closed}).eq('weekday',weekday).select().single()
  if(error) return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'OPERATING_HOURS_UPDATED',entity_type:'operating_hours',entity_id:String(weekday),metadata:data})
  res.json(data)
})
app.get('/api/admin/hour-exceptions', requireUser, requireAdmin, async (req,res) => {
  const {data,error}=await admin.from('operating_hour_exceptions').select('*').order('exception_date').limit(200)
  if(error) return fail(res,error)
  res.json(data||[])
})
app.post('/api/admin/hour-exceptions', requireUser, requireAdmin, async (req,res) => {
  const parsed=exceptionSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  const row=parsed.data
  const {data,error}=await admin.from('operating_hour_exceptions').upsert({exception_date:row.date,open_time:row.closed?null:row.openTime,close_time:row.closed?null:row.closeTime,closed:row.closed,note:row.note,created_by:req.user.id,updated_at:new Date().toISOString()},{onConflict:'exception_date'}).select().single()
  if(error) return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'SPECIAL_HOURS_UPDATED',entity_type:'operating_hour_exception',entity_id:row.date,metadata:row})
  res.json(data)
})
app.get('/api/admin/maintenance', requireUser, requireAdmin, async (req,res) => {
  const {data,error}=await admin.from('unavailable_periods').select('*,courts(name)').order('starts_at',{ascending:false}).limit(500)
  if(error) return fail(res,error)
  res.json(data||[])
})
app.post('/api/admin/maintenance', requireUser, requireAdmin, async (req,res) => {
  const parsed=maintenanceSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  const row=parsed.data
  const {data,error}=await admin.rpc('admin_block_court_period',{p_actor_id:req.user.id,p_court_id:row.courtId,p_starts_at:row.startsAt,p_ends_at:row.endsAt,p_reason:row.reason})
  if(error) return fail(res,error,409)
  const {data:period,error:readError}=await admin.from('unavailable_periods').select('*,courts(name)').eq('id',data.id).single()
  if(readError) return fail(res,readError)
  res.status(201).json(period)
})
app.delete('/api/admin/maintenance/:id', requireUser, requireAdmin, async (req,res) => {
  if(!z.string().uuid().safeParse(req.params.id).success) return res.status(400).json({error:'A valid maintenance block ID is required. Refresh availability and try again.'})
  const {data,error}=await admin.from('unavailable_periods').delete().eq('id',req.params.id).select().single()
  if(error) return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'COURT_BLOCK_REMOVED',entity_type:'unavailable_period',entity_id:data.id,metadata:data})
  res.json({ok:true})
})
app.get('/api/admin/price-overrides', requireUser, requireAdmin, async (_req,res) => {
  const {data,error}=await admin.from('court_price_overrides').select('*,courts(name)').order('starts_at',{ascending:false}).limit(500)
  if(error) return fail(res,error)
  res.json(data||[])
})
app.post('/api/admin/price-overrides', requireUser, requireAdmin, async (req,res) => {
  const parsed=priceOverrideSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  const row=parsed.data
  const {data,error}=await admin.from('court_price_overrides').insert({court_id:row.courtId,starts_at:row.startsAt,ends_at:row.endsAt,price_per_hour:row.pricePerHour,reason:row.reason,created_by:req.user.id}).select('*,courts(name)').single()
  if(error) return fail(res,error,409)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'COURT_PRICE_OVERRIDE_CREATED',entity_type:'court_price_override',entity_id:data.id,metadata:row})
  res.status(201).json(data)
})
app.delete('/api/admin/price-overrides/:id', requireUser, requireAdmin, async (req,res) => {
  const {data,error}=await admin.from('court_price_overrides').delete().eq('id',req.params.id).select().single()
  if(error) return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'COURT_PRICE_OVERRIDE_REMOVED',entity_type:'court_price_override',entity_id:data.id,metadata:data})
  res.json({ok:true})
})
app.get('/api/admin/transactions', requireUser, requireAdmin, async (req,res) => {
  const {timezone,error:timezoneError}=await getVenueTimezone()
  if(timezoneError)return fail(res,timezoneError,503)
  const today=dateKeyInTimeZone(new Date(),timezone)
  const dateKeySchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(`${value}T00:00:00Z`)
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value
  })
  const from=dateKeySchema.safeParse(req.query.from||today)
  const to=dateKeySchema.safeParse(req.query.to||today)
  if(!from.success||!to.success||from.data>to.data)return res.status(400).json({error:'Choose a valid transaction date range.'})
  const {error:expiryError}=await admin.rpc('expire_booking_holds')
  if(expiryError) return fail(res,expiryError,503)
  const paymentFrom=zonedTimeToUtc(from.data,'00:00:00',timezone).toISOString()
  const paymentUntil=zonedTimeToUtc(shiftDateKey(to.data,1),'00:00:00',timezone).toISOString()
  let query=admin.from('payments').select('*,bookings(id,player_id,guest_name,booking_date,start_time,total_price,status,payment_status,profiles!bookings_player_id_fkey(full_name),courts(name))').gte('created_at',paymentFrom).lt('created_at',paymentUntil).order('created_at',{ascending:false}).order('id',{ascending:false})
  if(req.query.status&&req.query.status!=='ALL') query=query.eq('status',req.query.status)
  const payments=[]
  for(let offset=0;;offset+=1000){
    const {data,error}=await query.range(offset,offset+999)
    if(error)return fail(res,error)
    payments.push(...(data||[]))
    if((data||[]).length<1000)break
  }
  res.json(payments)
})
app.get('/api/admin/adjustments', requireUser, requireAdmin, async (_req,res) => {
  const {data,error}=await admin.from('payment_adjustments').select('*,profiles:staff_id(full_name),payments(provider,receipt_reference),bookings(booking_date,start_time,courts(name))').order('created_at',{ascending:false}).limit(500)
  if(error) return fail(res,error)
  res.json(data||[])
})
app.post('/api/admin/transactions/manual-payment', requireUser, requireAdmin, asyncRoute(async (req,res) => {
  const parsed=manualPaymentSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  if(parsed.data.method==='BANK_TRANSFER'&&(!parsed.data.receiptPath||!parsed.data.receiptPath.startsWith(`${req.user.id}/`))) return res.status(400).json({error:'Upload the bank transfer receipt before recording this payment.'})
  const {data:priorBookings,error:priorError}=await admin.from('bookings').select('id,status').in('id',parsed.data.bookingIds)
  if(priorError) return fail(res,priorError)
  let result
  try { result=await admin.rpc('admin_record_manual_payment_with_receipt',{p_actor_id:req.user.id,p_booking_ids:parsed.data.bookingIds,p_amount:parsed.data.amount,p_method:parsed.data.method,p_reference:parsed.data.reference,p_staff_note:parsed.data.staffNote,p_receipt_path:parsed.data.receiptPath||null}) } catch(error) { console.error('Manual payment RPC failed:',error); return fail(res,error,409) }
  const {data,error}=result
  if(error) return fail(res,error,409)
  const newlyConfirmedIds=(priorBookings||[]).filter(booking=>booking.status==='HOLD').map(booking=>booking.id)
  const emailResult=newlyConfirmedIds.length
    ? await trySendBookingConfirmationEmails(newlyConfirmedIds,'Manual payment')
    : {emailStatus:'not_applicable'}
  res.status(201).json({payments:data,...emailResult})
}))
app.post('/api/admin/transactions/refund', requireUser, requireAdmin, async (req,res) => {
  const parsed=refundSchema.safeParse(req.body)
  if(!parsed.success) return res.status(400).json({error:parsed.error.issues[0].message})
  const {data,error}=await admin.rpc('admin_record_refund',{p_actor_id:req.user.id,p_payment_id:parsed.data.paymentId,p_amount:parsed.data.amount,p_reference:parsed.data.reference,p_staff_note:parsed.data.staffNote})
  if(error) return fail(res,error,409)
  res.status(201).json(data)
})
app.get('/api/admin/audit', requireUser, requireAdmin, async (_req,res) => {
  const {data,error}=await admin.from('audit_log').select('id,actor_id,action,entity_type,entity_id,metadata,created_at,profiles(full_name)').order('created_at',{ascending:false}).limit(200)
  if(error) return fail(res,error)
  res.json(data||[])
})

app.get('/api/admin/reports', requireUser, requireAdmin, async (req,res) => {
  const from=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.from),to=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(req.query.to)
  if(!from.success||!to.success||from.data>to.data)return res.status(400).json({error:'Choose a valid report date range.'})
  const paymentFrom=new Date(`${from.data}T00:00:00+08:00`).toISOString(),paymentTo=new Date(new Date(`${to.data}T00:00:00+08:00`).getTime()+86400000).toISOString()
  const [bookingsResult,paymentsResult,courtsResult,hoursResult]=await Promise.all([
    admin.from('bookings').select('id,court_id,booking_date,duration_hours,total_price,status,payment_status,guest_name,player:profiles!bookings_player_id_fkey(full_name),courts(name)').gte('booking_date',from.data).lte('booking_date',to.data),
    admin.from('payments').select('id,booking_id,amount,status,provider,receipt_reference,provider_payment_id,created_at,bookings(court_id,booking_date,status,guest_name,player:profiles!bookings_player_id_fkey(full_name),courts(name))').gte('created_at',paymentFrom).lt('created_at',paymentTo).order('created_at',{ascending:false}),
    admin.from('courts').select('id,name').eq('active',true),
    admin.from('operating_hours').select('weekday,open_time,close_time,closed')
  ])
  const failed=[bookingsResult,paymentsResult,courtsResult,hoursResult].find(x=>x.error);if(failed)return fail(res,failed.error)
  const bookings=bookingsResult.data||[],payments=paymentsResult.data||[],confirmed=payments.filter(p=>p.status==='CONFIRMED'),confirmedRevenue=confirmed.reduce((sum,p)=>sum+Number(p.amount),0),bookedRevenue=bookings.filter(b=>b.status==='CONFIRMED').reduce((sum,b)=>sum+Number(b.total_price),0)
  const courtRows=(courtsResult.data||[]).map(c=>{const cb=bookings.filter(b=>b.court_id===c.id),cp=confirmed.filter(p=>p.bookings?.court_id===c.id);return {courtId:c.id,court:c.name,bookings:cb.filter(b=>b.status==='CONFIRMED').length,cancellations:cb.filter(b=>b.status==='CANCELLED').length,bookedRevenue:cb.filter(b=>b.status==='CONFIRMED').reduce((s,b)=>s+Number(b.total_price),0),confirmedRevenue:cp.reduce((s,p)=>s+Number(p.amount),0),bookedHours:cb.filter(b=>b.status==='CONFIRMED').reduce((s,b)=>s+Number(b.duration_hours),0)}})
  const paymentMethods={};for(const p of confirmed){const method=p.provider?.startsWith('STAFF_RECORDED:')?p.provider.slice('STAFF_RECORDED:'.length):p.provider;paymentMethods[method]=(paymentMethods[method]||0)+Number(p.amount)}
  const requestedDays=Math.floor((Date.parse(`${to.data}T00:00:00Z`)-Date.parse(`${from.data}T00:00:00Z`))/86400000)+1
  const timeToHours=value=>{const [hour=0,minute=0]=String(value||'00:00').slice(0,5).split(':').map(Number);return hour+minute/60}
  const hoursByDay=new Map((hoursResult.data||[]).map(h=>{const open=timeToHours(h.open_time),close=timeToHours(h.close_time);return [h.weekday,h.closed?0:Math.max(0,(close<=open?close+24:close)-open)]}))
  let openHours=0
  for(let i=0;i<requestedDays;i++){const date=new Date(`${from.data}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+i);openHours+=hoursByDay.get(date.getUTCDay())||0}
  const capacity=(courtsResult.data||[]).length*openHours
  const result={from:from.data,to:to.data,bookingCount:bookings.filter(b=>b.status==='CONFIRMED').length,cancellationCount:bookings.filter(b=>b.status==='CANCELLED').length,bookedRevenue,confirmedRevenue,reconciliationDifference:bookedRevenue-confirmedRevenue,occupancyHours:courtRows.reduce((s,c)=>s+c.bookedHours,0),utilization:capacity?Math.min(1,courtRows.reduce((s,c)=>s+c.bookedHours,0)/capacity):0,cancellationRate:bookings.length?bookings.filter(b=>b.status==='CANCELLED').length/bookings.length:0,courts:courtRows,paymentMethods,statusTotals:{confirmed:bookings.filter(b=>b.status==='CONFIRMED').length,cancelled:bookings.filter(b=>b.status==='CANCELLED').length,holds:bookings.filter(b=>b.status==='HOLD').length},bookings,payments}
  res.json(result)
})
app.get('/api/admin/customers/summary', requireUser, requireAdmin, async (_req,res)=>{
  const {data:settings,error:settingsError}=await admin.from('venue_settings').select('timezone').eq('id',1).maybeSingle()
  if(settingsError)return fail(res,settingsError)
  const timezone=settings?.timezone||'Asia/Manila'
  const today=dateKeyInTimeZone(new Date(),timezone)
  const activeSince=shiftDateKey(today,-29)
  const [customersResult,bookingsResult,confirmedBookingsResult,pendingPaymentsResult,reviewPaymentsResult,pendingRequestsResult]=await Promise.all([
    admin.from('profiles').select('id',{count:'exact',head:true}).eq('role','PLAYER'),
    admin.from('bookings').select('id',{count:'exact',head:true}),
    admin.from('bookings').select('id',{count:'exact',head:true}).eq('status','CONFIRMED'),
    admin.from('payments').select('id',{count:'exact',head:true}).eq('status','PENDING'),
    admin.from('payments').select('id',{count:'exact',head:true}).eq('status','REVIEW_REQUIRED'),
    admin.from('booking_requests').select('id',{count:'exact',head:true}).eq('status','PENDING'),
  ])
  const failed=[customersResult,bookingsResult,confirmedBookingsResult,pendingPaymentsResult,reviewPaymentsResult,pendingRequestsResult].find(result=>result.error)
  if(failed)return fail(res,failed.error)

  const activePlayers=new Set()
  for(let offset=0;;offset+=1000){
    const {data,error}=await admin.from('bookings').select('player_id').eq('status','CONFIRMED').gte('booking_date',activeSince).lte('booking_date',today).not('player_id','is',null).order('id').range(offset,offset+999)
    if(error)return fail(res,error)
    for(const row of data||[])activePlayers.add(row.player_id)
    if((data||[]).length<1000)break
  }

  let confirmedPaymentCount=0,collectedAmount=0
  for(let offset=0;;offset+=1000){
    const {data,error}=await admin.from('payments').select('amount').eq('status','CONFIRMED').order('id').range(offset,offset+999)
    if(error)return fail(res,error)
    for(const payment of data||[]){confirmedPaymentCount+=1;collectedAmount+=Number(payment.amount)||0}
    if((data||[]).length<1000)break
  }

  res.json({
    registeredCustomers:customersResult.count||0,
    activeCustomers:activePlayers.size,
    activeSince,
    today,
    totalBookings:bookingsResult.count||0,
    confirmedBookings:confirmedBookingsResult.count||0,
    confirmedPayments:confirmedPaymentCount,
    collectedAmount,
    pendingPayments:pendingPaymentsResult.count||0,
    paymentsToReview:reviewPaymentsResult.count||0,
    pendingRequests:pendingRequestsResult.count||0,
    activityWindowDays:30,
    updatedAt:new Date().toISOString(),
  })
})
app.get('/api/admin/customers', requireUser, requireAdmin, async (req,res)=>{
  const term=String(req.query.search||'').trim()
  const parsedPage=z.coerce.number().int().min(1).max(10000).safeParse(req.query.page||1)
  if(!parsedPage.success)return res.status(400).json({error:'Choose a valid customer page.'})
  const page=parsedPage.data,pageSize=25,from=(page-1)*pageSize
  if(term&&term.length<2)return res.json({customers:[],total:0,page,pageSize})
  const {data:settings,error:settingsError}=await admin.from('venue_settings').select('timezone').eq('id',1).maybeSingle()
  if(settingsError)return fail(res,settingsError)
  const timezone=settings?.timezone||'Asia/Manila'
  const today=dateKeyInTimeZone(new Date(),timezone),activeSince=shiftDateKey(today,-29)
  let profileQuery=admin.from('profiles').select('id,full_name,created_at',{count:'exact'}).eq('role','PLAYER').order('created_at',{ascending:false}).order('id',{ascending:false}).range(from,from+pageSize-1)
  if(term){
    const safe=term.replace(/[%,()_]/g,'')
    if(!safe)return res.json({customers:[],total:0,page,pageSize})
    profileQuery=profileQuery.ilike('full_name',`%${safe}%`)
  }
  const {data:profiles,count,error:profilesError}=await profileQuery
  if(profilesError)return fail(res,profilesError)
  const playerIds=(profiles||[]).map(profile=>profile.id)
  const bookingRows=[]
  if(playerIds.length){
    for(let offset=0;;offset+=1000){
      const {data,error}=await admin.from('bookings').select('id,player_id,booking_date,status,payments(amount,status)').in('player_id',playerIds).order('id').range(offset,offset+999)
      if(error)return fail(res,error)
      bookingRows.push(...(data||[]))
      if((data||[]).length<1000)break
    }
  }
  const metrics=summarizeCustomerBookings(bookingRows)
  const customers=(profiles||[]).map(profile=>{
    const customerMetrics=metrics.get(profile.id)||{
      totalBookings:0,confirmedBookings:0,cancelledBookings:0,confirmedPayments:0,
      pendingPayments:0,paymentsToReview:0,paidAmount:0,lastBookingDate:null,lastConfirmedBookingDate:null,
    }
    return {...profile,...customerMetrics,recentlyActive:Boolean(customerMetrics.lastConfirmedBookingDate&&customerMetrics.lastConfirmedBookingDate>=activeSince&&customerMetrics.lastConfirmedBookingDate<=today)}
  })
  res.json({customers,total:count||0,page,pageSize,activeSince,today})
})
app.get('/api/admin/customers/:id', requireUser, requireAdmin, async (req,res)=>{
  const [profileResult,bookingsResult,requestsResult,notesResult]=await Promise.all([
    admin.from('profiles').select('id,full_name,created_at').eq('id',req.params.id).single(),
    admin.from('bookings').select('id,booking_date,start_time,duration_hours,total_price,status,payment_status,courts(name),payments(id,amount,status,provider,receipt_reference)').eq('player_id',req.params.id).order('booking_date',{ascending:false}).limit(200),
    admin.from('booking_requests').select('id,type,status,message,staff_note,created_at,bookings!booking_requests_booking_id_fkey(booking_date,start_time,courts(name))').eq('player_id',req.params.id).order('created_at',{ascending:false}).limit(100),
    admin.from('customer_staff_notes').select('id,note,created_at,profiles:staff_id(full_name)').eq('player_id',req.params.id).order('created_at',{ascending:false}).limit(100)
  ])
  const failed=[profileResult,bookingsResult,requestsResult,notesResult].find(x=>x.error);if(failed)return fail(res,failed.error)
  res.json({profile:profileResult.data,bookings:bookingsResult.data||[],requests:requestsResult.data||[],notes:notesResult.data||[]})
})
app.post('/api/admin/customers/:id/notes', requireUser, requireAdmin, async(req,res)=>{
  const parsed=z.object({note:z.string().trim().min(2).max(2000)}).safeParse(req.body);if(!parsed.success)return res.status(400).json({error:parsed.error.issues[0].message})
  const {data,error}=await admin.from('customer_staff_notes').insert({player_id:req.params.id,staff_id:req.user.id,note:parsed.data.note}).select('id,note,created_at').single();if(error)return fail(res,error)
  await admin.from('audit_log').insert({actor_id:req.user.id,action:'CUSTOMER_NOTE_ADDED',entity_type:'customer_staff_note',entity_id:data.id,metadata:{player_id:req.params.id}});res.status(201).json(data)
})

app.get('/api/admin/settings', requireUser, requireAdmin, async (_req, res) => {
  const { data, error } = await admin.from('venue_settings').select('id,venue_name,timezone,currency_code,contact_email,contact_phone,advance_booking_days,hold_minutes,cancellation_hours,reminder_enabled,reminder_hours,policies,updated_at').single()
  if (error) return fail(res, error)
  res.json(data)
})
app.get('/api/admin/payment-provider-status', requireUser, requireAdmin, async (_req, res) => {
  res.json({
    provider: 'PayMongo',
    mode: process.env.PAYMONGO_MODE === 'live' ? 'live' : 'test',
    configured: Boolean(process.env.PAYMONGO_SECRET_KEY && process.env.PAYMONGO_WEBHOOK_SECRET),
  })
})
app.get('/api/admin/courts', requireUser, requireAdmin, async (_req, res) => {
  const { data, error } = await admin.from('courts').select('*').eq('active', true).order('name')
  if (error) return fail(res, error)
  res.json(data)
})
app.get('/api/admin/staff', requireUser, requireAdmin, async (_req, res) => {
  const { data, error } = await admin.from('profiles').select('id,full_name,role,created_at').in('role', ['STAFF','ADMIN']).order('created_at')
  if (error) return fail(res, error)
  res.json(data)
})
app.patch('/api/admin/staff/:id', requireUser, requireAdmin, async (req, res) => {
  const parsed = z.object({ role: z.enum(['PLAYER','STAFF','ADMIN']) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  if (req.params.id === req.user.id && parsed.data.role !== 'ADMIN') return res.status(400).json({ error: 'You cannot revoke your own admin role.' })
  const { data, error } = await admin.from('profiles').update({ role: parsed.data.role }).eq('id', req.params.id).select('id,full_name,role').single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'STAFF_ROLE_UPDATED', entity_type: 'profile', entity_id: data.id, metadata: { role: data.role } })
  res.json(data)
})



app.patch('/api/admin/settings', requireUser, requireAdmin, async (req, res) => {
  const parsed = z.object({ venueName: z.string().min(2).optional(), timezone:z.string().min(3).max(64).optional(), currencyCode:z.string().regex(/^[A-Z]{3}$/).optional(), contactEmail:z.string().email().max(255).nullable().optional(), contactPhone:z.string().max(40).nullable().optional(), advanceBookingDays: z.number().int().min(1).max(365).optional(), holdMinutes:z.number().int().min(1).max(15).optional(), cancellationHours: z.number().int().min(0).max(720).optional(), reminderHours: z.number().int().min(0).max(168).optional(), reminderEnabled: z.boolean().optional(), contactEmail:z.string().email().max(255).nullable().optional(),contactPhone:z.string().max(40).nullable().optional(),policies: z.record(z.string(), z.unknown()).optional() }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const update = Object.fromEntries(Object.entries(parsed.data).map(([key, value]) => [key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value]))
  const { data, error } = await admin.from('venue_settings').update({ ...update, updated_by: req.user.id }).eq('id', 1).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'VENUE_SETTINGS_UPDATED', entity_type: 'venue_settings', entity_id: String(data.id), metadata: update })
  res.json(data)
})
app.patch('/api/admin/courts/:id', requireUser, requireAdmin, async (req, res) => {
  const parsed = z.object({ name: z.string().min(2).optional(), description: z.string().max(500).optional(), pricePerHour: z.number().positive().optional(), active: z.boolean().optional() }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const update = Object.fromEntries(Object.entries(parsed.data).map(([key, value]) => [key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value]))
  const { data, error } = await admin.from('courts').update(update).eq('id', req.params.id).select().single()
  if (error) return fail(res, error)
  await admin.from('audit_log').insert({ actor_id: req.user.id, action: 'COURT_UPDATED', entity_type: 'court', entity_id: data.id, metadata: update })
  res.json(data)
})
app.get('/api/admin/revenue', requireUser, requireAdmin, async (req, res) => {
  const { data, error } = await admin.from('payments').select('amount,currency,status,created_at').eq('status', 'CONFIRMED').order('created_at', { ascending: false })
  if (error) return fail(res, error)
  res.json(data)
})

app.use('/api', (req, res) => res.status(404).json({ error: `No API route for ${req.method} ${req.path}.` }))
app.use((error, _req, res, _next) => {
  console.error('Unhandled API error:', error)
  res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'The server could not complete this request. Check the API logs.' : error?.message || 'The server could not complete this request.' })
})

if (process.env.VERCEL !== '1' && process.env.CLOUDFLARE_WORKERS !== '1') app.listen(port, '0.0.0.0', () => console.log(`Pickle Me Court API listening on ${port}`))

export default app
