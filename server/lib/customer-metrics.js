export function summarizeCustomerBookings(bookings) {
  const customers = new Map()

  for (const booking of bookings) {
    if (!booking.player_id) continue

    const metrics = customers.get(booking.player_id) || {
      totalBookings: 0,
      confirmedBookings: 0,
      cancelledBookings: 0,
      confirmedPayments: 0,
      pendingPayments: 0,
      paymentsToReview: 0,
      paidAmount: 0,
      lastBookingDate: null,
      lastConfirmedBookingDate: null,
    }

    metrics.totalBookings += 1
    if (booking.status === 'CONFIRMED') {
      metrics.confirmedBookings += 1
      if (!metrics.lastConfirmedBookingDate || booking.booking_date > metrics.lastConfirmedBookingDate) {
        metrics.lastConfirmedBookingDate = booking.booking_date
      }
    }
    if (booking.status === 'CANCELLED') metrics.cancelledBookings += 1
    if (!metrics.lastBookingDate || booking.booking_date > metrics.lastBookingDate) {
      metrics.lastBookingDate = booking.booking_date
    }

    for (const payment of booking.payments || []) {
      if (payment.status === 'CONFIRMED') {
        metrics.confirmedPayments += 1
        metrics.paidAmount += Number(payment.amount) || 0
      } else if (payment.status === 'PENDING') {
        metrics.pendingPayments += 1
      } else if (payment.status === 'REVIEW_REQUIRED') {
        metrics.paymentsToReview += 1
      }
    }

    customers.set(booking.player_id, metrics)
  }

  return customers
}
