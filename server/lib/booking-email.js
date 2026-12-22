import { admin } from './supabase.js'
import { buildBookingConfirmationEmail, sendMailgunEmail } from './mailgun.js'

export async function sendConfirmedBookingEmails(bookingIds) {
  if (!admin) throw new Error('The Supabase server is not configured.')
  const ids = [...new Set(bookingIds)]
  if (ids.length === 0) return { sent: 0 }

  const { data: sentNotifications, error: notificationError } = await admin.from('notification_log')
    .select('booking_id')
    .in('booking_id', ids)
    .eq('channel', 'EMAIL')
    .eq('type', 'BOOKING_CONFIRMED')
    .not('sent_at', 'is', null)
  if (notificationError) throw new Error(`Could not check previous booking emails: ${notificationError.message}`)
  const alreadySent = new Set((sentNotifications || []).map(notification => notification.booking_id))
  const pendingIds = ids.filter(id => !alreadySent.has(id))
  if (pendingIds.length === 0) return { sent: 0, alreadySent: alreadySent.size }

  const { data: bookings, error: bookingsError } = await admin.from('bookings')
    .select('id,player_id,guest_name,guest_email,booking_date,start_time,duration_hours,total_price,courts(name),profiles!bookings_player_id_fkey(full_name)')
    .in('id', pendingIds)
    .eq('status', 'CONFIRMED')
  if (bookingsError) throw new Error(`Could not load confirmed booking details for email: ${bookingsError.message}`)
  if ((bookings || []).length !== pendingIds.length) throw new Error('One or more bookings are no longer confirmed; confirmation email was not sent.')

  const { data: venue, error: venueError } = await admin.from('venue_settings').select('venue_name,timezone').eq('id', 1).maybeSingle()
  if (venueError) throw new Error(`Could not load venue details for email: ${venueError.message}`)

  const users = new Map()
  const recipients = new Map()
  for (const booking of bookings) {
    let email = booking.guest_email
    let name = booking.guest_name || booking.profiles?.full_name || ''
    if (booking.player_id) {
      if (!users.has(booking.player_id)) {
        const { data, error } = await admin.auth.admin.getUserById(booking.player_id)
        if (error) throw new Error(`Could not load the booking customer's email: ${error.message}`)
        users.set(booking.player_id, data.user || null)
      }
      const user = users.get(booking.player_id)
      email = user?.email
      name = booking.profiles?.full_name || user?.user_metadata?.full_name || ''
    }
    if (!email) throw new Error(`Booking ${booking.id} has no email address for its customer.`)
    const key = email.trim().toLowerCase()
    if (!recipients.has(key)) recipients.set(key, { email, name, bookings: [] })
    recipients.get(key).bookings.push(booking)
  }

  for (const recipient of recipients.values()) {
    const message = buildBookingConfirmationEmail({
      name: recipient.name,
      bookings: recipient.bookings,
      venueName: venue?.venue_name || 'Pickle Me Court',
      timeZone: venue?.timezone || 'Asia/Manila',
    })
    await sendMailgunEmail({ to: recipient.email, ...message })
    const registeredBookingNotifications = recipient.bookings
      .filter(booking => booking.player_id)
      .map(booking => ({
        player_id: booking.player_id,
        booking_id: booking.id,
        channel: 'EMAIL',
        type: 'BOOKING_CONFIRMED',
        payload: { provider: 'MAILGUN' },
        sent_at: new Date().toISOString(),
      }))
    if (registeredBookingNotifications.length) {
      const { error } = await admin.from('notification_log').insert(registeredBookingNotifications)
      if (error) throw new Error(`Email was accepted by Mailgun but its delivery record could not be saved: ${error.message}`)
    }
  }
  return { sent: recipients.size, alreadySent: alreadySent.size }
}
