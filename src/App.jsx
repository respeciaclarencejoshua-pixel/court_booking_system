import React, { useEffect, useMemo, useRef, useState  } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Bell, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, CreditCard, Heart, HelpCircle, Home, LogIn, LogOut, Menu, Minus, Plus, Search, Settings2, ShieldCheck, Sparkles, User, Users, X  } from 'lucide-react'
import { supabase  } from './lib/supabase.js'
import LandingPage, { LandingBrand, PublicSiteHeader } from './LandingPage.jsx'
import { businessDateForCalendarSlot, calendarOwnerKey, formatBookingRange, groupConfirmedTransactions, isBookableSlotStart, localSlotStart } from './lib/booking-calendar.js'
import { buildOperatingHourSlots, isWithinOperatingHours } from './lib/operating-hours.js'
import { getReportDateRange } from './lib/report-period.js'
import { getPaymentMode, paymentModeLabels, summarizeConfirmedPayments } from './lib/transactions.js'

const dayOptions = Array.from({ length: 7  }, (_, offset) => {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return { weekday: offset === 0 ? 'Today' : day.toLocaleDateString('en-US', { weekday: 'short'  }), date: day.toLocaleDateString('en-US', { month: 'short', day: '2-digit'  }), number: day.getDate(), month: day.toLocaleDateString('en-US', { month: 'long'  }), year: day.getFullYear()  }
 })

const currency = amount => `\u20B1${new Intl.NumberFormat('en-PH', { maximumFractionDigits: 0  }).format(Number(amount) || 0) }`
const shiftDateKey = (value, days) => {
  const date = new Date(`${value}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
const hourlyPrice = (courtId, date, time, court, rateRules = [], priceOverrides = [], timezone = 'Asia/Manila') => {
  const start = localSlotStart(date, time, timezone), end = new Date(start.getTime() + 3600000)
  const override = priceOverrides.filter(item => item.court_id === courtId && new Date(item.starts_at) <= start && new Date(item.ends_at) >= end).sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at))[0]
  if (override) return Number(override.price_per_hour)
  const hour = Number(time.slice(0, 2)), weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
  const rule = rateRules.find(item => (item.court_id === null || item.court_id === courtId) && (item.weekdays || []).includes(weekday) && (item.start_time < item.end_time ? item.start_time.slice(0, 5) <= time && time < item.end_time.slice(0, 5) : time >= item.start_time.slice(0, 5) || time < item.end_time.slice(0, 5)))
  return Number(rule?.price_per_hour ?? court?.price ?? 0)
}
const formatTime = value => { const hour = Number(value.split(':')[0]); return `${hour % 12 || 12 }:00 ${hour < 12 ? 'AM' : 'PM' }`  }
const formatHourRange = value => {
  const start = Number(value.split(':')[0]), end = (start + 1) % 24
  const label = hour => `${hour % 12 || 12}${hour < 12 ? 'AM' : 'PM'}`
  return `${label(start)}-${label(end)}`
}
const calendarEventPosition = (booking, courts) => {
  const laneCount = Math.max(1, courts.length), lane = Math.max(0, courts.findIndex(court => court.id === booking.court_id))
  return { '--event-left': `${lane * 100 / laneCount}%`, '--event-width': `${100 / laneCount}%` }
}
function calendarOwnerColors(bookings) {
  const owners = [...new Set(bookings.filter(booking => booking.status !== 'CANCELLED').map(calendarOwnerKey))].sort()
  const colors = new Map(), usedColors = new Set()
  const minimumHueDistance = Math.min(22, 350 / Math.max(1, owners.length))
  for (const owner of owners) {
    let hash = 2166136261
    for (let index = 0; index < owner.length; index += 1) hash = Math.imul(hash ^ owner.charCodeAt(index), 16777619) >>> 0
    const saturation = 58 + ((hash >>> 16) % 23), lightness = 38 + ((hash >>> 24) % 13)
    let hue = (hash % 36000) / 100, signature = ''
    for (let attempt = 0; attempt < 36000; attempt += 1) {
      signature = `${hue.toFixed(2)}:${saturation}:${lightness}`
      const hueIsDistinct = [...colors.values()].every(color => {
        const distance = Math.abs(hue - color.hue)
        return Math.min(distance, 360 - distance) >= minimumHueDistance
      })
      if (!usedColors.has(signature) && hueIsDistinct) break
      hue = (hue + 0.01) % 360
    }
    usedColors.add(signature)
    colors.set(owner, { hue, saturation, lightness })
  }
  return colors
}
function calendarBookingColor(booking, colors) {
  const { hue, saturation, lightness } = colors.get(calendarOwnerKey(booking))
  return { '--booking-hue': hue.toFixed(2), '--booking-saturation': `${saturation}%`, '--booking-lightness': `${lightness}%` }
}
const calendarMinutesLabel = value => {
  const minutes = ((value % 1440) + 1440) % 1440
  return formatTime(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
}
function groupCalendarBookings(bookings) {
  const bookingsByOwner = new Map()
  for (const booking of bookings) {
    if (booking.status === 'CANCELLED') continue
    const owner = calendarOwnerKey(booking)
    const key = JSON.stringify([booking.booking_date, booking.court_id, owner, booking.status, booking.payment_status])
    const entries = bookingsByOwner.get(key) || []
    const [hour, minute] = booking.start_time.slice(0, 5).split(':').map(Number)
    const durationHours = Math.max(1, Number(booking.duration_hours) || 1)
    entries.push({ booking, startMinutes: hour * 60 + minute, endMinutes: hour * 60 + minute + durationHours * 60, durationHours })
    bookingsByOwner.set(key, entries)
  }

  const groups = []
  for (const entries of bookingsByOwner.values()) {
    entries.sort((a, b) => a.startMinutes - b.startMinutes)
    let current = null
    for (const entry of entries) {
      if (current && entry.startMinutes === current.endMinutes) {
        current.bookings.push(entry.booking)
        current.endMinutes = entry.endMinutes
        current.durationHours += entry.durationHours
        current.totalPrice += Number(entry.booking.total_price) || 0
      } else {
        if (current) groups.push(current)
        current = {
          bookingDate: entry.booking.booking_date,
          startMinutes: entry.startMinutes,
          endMinutes: entry.endMinutes,
          durationHours: entry.durationHours,
          totalPrice: Number(entry.booking.total_price) || 0,
          bookings: [entry.booking],
        }
      }
    }
    if (current) groups.push(current)
  }
  return groups
}
function groupPaymentTransactions(payments) {
  const transactions = new Map()
  for (const payment of payments) {
    const booking = payment.bookings
    const owner = booking?.player_id
      ? `player:${booking.player_id}`
      : booking?.guest_name?.trim()
        ? `guest:${booking.guest_name.trim().toLowerCase()}`
        : `booking:${booking?.id || payment.id}`
    const reference = String(payment.receipt_reference || '').trim()
    const provider = String(payment.provider || '')
    const transactionReference = reference
      ? `${reference}${provider.startsWith('STAFF_RECORDED:') ? `:${payment.created_at}` : ''}`
      : null
    const key = transactionReference
      ? JSON.stringify([owner, provider, payment.status, payment.currency || 'PHP', transactionReference])
      : `payment:${payment.id}`
    let transaction = transactions.get(key)
    if (!transaction) {
      transaction = {
        id: key,
        owner,
        provider,
        status: payment.status,
        currency: payment.currency || 'PHP',
        receiptReference: reference || payment.provider_payment_id || '',
        createdAt: payment.created_at,
        amountCents: 0,
        payments: [],
        bookings: [],
        bookingIds: new Set(),
      }
      transactions.set(key, transaction)
    }
    transaction.payments.push(payment)
    transaction.amountCents += Math.round((Number(payment.amount) || 0) * 100)
    if (booking?.id && !transaction.bookingIds.has(booking.id)) {
      transaction.bookingIds.add(booking.id)
      transaction.bookings.push(booking)
    }
  }
  return [...transactions.values()].map(({ bookingIds, amountCents, ...transaction }) => ({
    ...transaction,
    amount: amountCents / 100,
  }))
}
function AdminTransactionCard({ transaction, post, viewReceipt }) {
  const firstBooking = transaction.bookings[0]
  const playerName = firstBooking?.profiles?.full_name || firstBooking?.guest_name || 'Walk-in'
  const courtNames = [...new Set(transaction.bookings.map(booking => booking.courts?.name).filter(Boolean))]
  const bookingDates = [...new Set(transaction.bookings.map(booking => booking.booking_date).filter(Boolean))]
  const times = [...new Set(transaction.bookings.map(booking => booking.start_time ? formatTime(booking.start_time.slice(0, 5)) : '').filter(Boolean))]
  const timeSummary = times.length > 4 ? `${times.slice(0, 3).join(', ')} +${times.length - 3} more` : times.join(', ')
  const bookingSummary = transaction.bookings.length > 1
    ? `${transaction.bookings.length} bookings · ${courtNames.join(', ') || 'Multiple courts'} · ${bookingDates.join(', ')}${timeSummary ? ` · ${timeSummary}` : ''}`
    : [courtNames[0] || 'Court', bookingDates[0], timeSummary].filter(Boolean).join(' · ')
  const paymentMode = getPaymentMode(transaction.provider)
  const source = transaction.provider.startsWith('STAFF_RECORDED:')
    ? `Staff recorded · ${paymentModeLabels[paymentMode]}`
    : `${transaction.provider.toUpperCase().includes('PAYMONGO') ? 'PayMongo' : transaction.provider.replaceAll('_', ' ') || 'Online'} gateway`
  const paymentDateLabel = value => new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' })
  const expiredHold = transaction.status === 'PENDING' && transaction.bookings.some(booking => booking.status === 'CANCELLED' && booking.payment_status !== 'CONFIRMED')
  const displayStatus = expiredHold ? 'CANCELLED' : transaction.status
  const statusTone = expiredHold || ['FAILED', 'REVIEW_REQUIRED'].includes(transaction.status)
    ? 'expired'
    : transaction.status === 'PENDING'
      ? 'pending'
      : transaction.status === 'CONFIRMED'
        ? 'confirmed'
        : 'neutral'
  const refund = payment => {
    const amount = window.prompt(`Refund amount (up to ${payment.amount})`)
    if (!amount) return
    const reference = window.prompt('Refund reference')
    const note = window.prompt('Reason / staff note')
    if (reference && note) post('/api/admin/transactions/refund', { paymentId: payment.id, amount: Number(amount), reference, staffNote: note })
  }
  const paymentActions = payment => <>
    {payment.receipt_path&&<button type="button" className="small-action secondary-action" onClick={() => viewReceipt(payment.receipt_path)}>View receipt</button>}
    {['CONFIRMED', 'REFUND_ARRANGED'].includes(payment.status)&&<button type="button" className="small-action" onClick={() => refund(payment)}>Record refund</button>}
  </>

  return <article className={`operation-card transaction-group-card ${expiredHold ? 'is-expired' : transaction.status === 'PENDING' ? 'is-pending' : ''}`}>
    <div className="transaction-group-content">
      <strong className="transaction-group-player">{playerName}</strong>
      <span>{bookingSummary || 'Booking details unavailable'}</span>
      <div className="transaction-highlights">
        <div className="transaction-highlight transaction-amount-highlight"><span>Amount</span><strong>{currency(transaction.amount)}</strong></div>
        <div className="transaction-highlight"><span>Reference number</span><strong>{transaction.receiptReference || 'No reference'}</strong></div>
      </div>
      <small className="transaction-group-status"><span className={`transaction-status-badge ${statusTone}`}>{displayStatus}</span>{expiredHold ? 'Hold expired · ' : ''}<span className="transaction-source-badge">{source}</span></small>
      <small className="transaction-created-date"><time dateTime={transaction.createdAt}>{paymentDateLabel(transaction.createdAt)}</time></small>
      {transaction.payments.length > 1
        ? <details className="transaction-group-details">
          <summary>View {transaction.payments.length} payment items</summary>
          <div className="transaction-group-items">{transaction.payments.map(payment=>{
            const booking=payment.bookings
            const itemTime=booking?.start_time?formatTime(booking.start_time.slice(0,5)):''
            return <div className="transaction-payment-item" key={payment.id}>
              <span className="transaction-payment-booking">{[booking?.courts?.name||'Court',booking?.booking_date,itemTime].filter(Boolean).join(' · ')}</span>
              <small className="transaction-payment-date"><time dateTime={payment.created_at}>{paymentDateLabel(payment.created_at)}</time></small>
              <small className="transaction-payment-reference">Reference: <strong>{payment.receipt_reference||payment.id}</strong></small>
              <strong className="transaction-payment-amount">{currency(payment.amount)}</strong>
              <div className="transaction-payment-actions">{paymentActions(payment)}</div>
            </div>
          })}</div>
        </details>
        : <div className="transaction-payment-actions">{paymentActions(transaction.payments[0])}</div>}
    </div>
  </article>
}
function CalendarBookingEvent({ group, courts, past, onEdit, adminFetch, customerColors }) {
  const [contact, setContact] = useState(null)
  const [contactLoading, setContactLoading] = useState(false)
  const [contactError, setContactError] = useState('')
  const first = group.bookings[0]
  const courtName = first.courts?.name || 'Court'
  const playerName = first.profiles?.full_name || first.guest_name || 'Walk-in'
  const range = `${calendarMinutesLabel(group.startMinutes)}–${calendarMinutesLabel(group.endMinutes)}`
  const eventStyle = { '--event-duration': Math.max(1, group.durationHours), ...calendarEventPosition(first, courts), ...calendarBookingColor(first, customerColors) }
  useEffect(() => {
    if (group.bookings.length <= 1) return
    let active = true
    async function loadContact() {
      setContactLoading(true)
      setContactError('')
      try {
        const details = await adminFetch(`/api/admin/bookings/${first.id}/customer`)
        if (active) setContact(details)
      } catch (error) {
        if (active) setContactError(error.message || 'Contact details could not be loaded.')
      } finally {
        if (active) setContactLoading(false)
      }
    }
    loadContact()
    return () => { active = false }
  }, [first.id, group.bookings.length])

  if (group.bookings.length === 1) {
    return <button type="button" className={`calendar-event ${first.status.toLowerCase()} customer-color ${past ? 'past-booking' : ''}`} style={eventStyle} title={`${courtName} • ${playerName} • ${group.durationHours} hour(s)`} onClick={() => onEdit(first)}>
      <strong>{courtName} · {playerName}</strong>
      <span>{range}</span>
      <small>{first.status} · {currency(first.total_price)}</small>
    </button>
  }

  return <div role="group" aria-label={`${courtName}, ${playerName}, ${range}, ${group.bookings.length} consecutive bookings`} className={`calendar-event calendar-event-group ${first.status.toLowerCase()} customer-color ${past ? 'past-booking' : ''}`} style={eventStyle} title={`${courtName} • ${playerName} • ${range}`}>
    <div className="calendar-event-group-summary">
      <div className="calendar-event-group-main">
        <strong>{courtName} · {playerName}</strong>
        <span>{range} · {group.durationHours} hours</span>
        <small>{first.status} · {currency(group.totalPrice)}</small>
      </div>
      <div className="calendar-event-contact-details" aria-live="polite">{contactLoading?<span>Loading contact details…</span>:contactError?<span className="calendar-event-contact-error">{contactError}</span>:<><span><strong>Phone</strong> {contact?.phone||'Not provided'}</span><span><strong>Email</strong> {contact?.email||'Not provided'}</span></>}</div>
    </div>
    <div className="calendar-event-group-items">
      {group.bookings.map(booking => {
        const [hour, minute] = booking.start_time.slice(0, 5).split(':').map(Number)
        const duration = Math.max(1, Number(booking.duration_hours) || 1)
        const startMinutes = hour * 60 + minute
        const endMinutes = startMinutes + duration * 60
        const bookingRange = `${calendarMinutesLabel(startMinutes)}–${calendarMinutesLabel(endMinutes)}`
        return <button type="button" className="calendar-event-group-item" key={booking.id} aria-label={`Edit ${bookingRange} booking for ${playerName}`} title={`Edit ${bookingRange}`} onClick={() => onEdit(booking)}>
          <span>{bookingRange}</span>
          <small>{currency(booking.total_price)}</small>
        </button>
      })}
    </div>
  </div>
}
async function responseJson(response) {
  const text = await response.text()
  if (!text) return null
  try { return JSON.parse(text)  }
  catch { throw new Error(`Server returned an invalid response (${response.status }). ${text.slice(0, 140).replace(/\s+/g, ' ')}`)  }
 }

export default function App() {
  const [user, setUser] = useState(null)
  const [profile, setProfile] = useState(null)
  const [authModal, setAuthModal] = useState(false)
  const [authMode, setAuthMode] = useState('signin')
  const [authMessage, setAuthMessage] = useState('')
  const [dateIndex, setDateIndex] = useState(0)
  const [duration, setDuration] = useState(1)
  const [courts, setCourts] = useState([])
  const [availability, setAvailability] = useState(null)
  const [availabilityError, setAvailabilityError] = useState('')
  const [selectedCourt, setSelectedCourt] = useState('')
  const [selectedSlots, setSelectedSlots] = useState([])
  const [reservations, setReservations] = useState([])
  const [panel, setPanel] = useState('home')
  const [toast, setToast] = useState('')
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [accountOpen, setAccountOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [favorite, setFavorite] = useState(() => localStorage.getItem('dinkclub:favorite') === 'true')
  const [bookingTab, setBookingTab] = useState('book')
  const [adminPanel, setAdminPanel] = useState('dashboard')
  const [availabilityAction,setAvailabilityAction]=useState('')
  const [availabilityCourt,setAvailabilityCourt]=useState('')
  useEffect(()=>{if(['ADMIN','STAFF'].includes(profile?.role))setAdminPanel('dashboard') },[profile?.role])

  useEffect(() => {
    let active = true
    let refreshing = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      try {
        const response = await fetch(`/api/availability?date=${dateKey(dayOptions[dateIndex]) }`, { cache: 'no-store'  })
        const body = await responseJson(response)
        if (!response.ok || !body) throw new Error(body?.error || `Court availability request failed (${response.status}).`)
        if (!active) return
        const rows = (body.courts || []).map(row => ({ ...row, type: row.description || 'Court', price: Number(row.price_per_hour), icon: row.name.match(/\d+/)?.[0] || '', accent: '#83b94b'  }))
        setCourts(current => current.length === rows.length && current.every((court, index) => court.id === rows[index].id && court.name === rows[index].name && court.type === rows[index].type && court.price === rows[index].price) ? current : rows)
        setAvailability(body); setAvailabilityError('')
        setSelectedCourt(current => rows.some(row => row.id === current) ? current : rows[0]?.id || '')
       } catch (error) { if (active) setAvailabilityError(error.message || 'Court availability could not be loaded.')  }
      finally { refreshing = false }
     }
    refresh()
    const timer = window.setInterval(refresh, 15000)
    return () => { active = false; window.clearInterval(timer)  }
   }, [dateIndex])

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data  }) => setUser(data.session ? data.session.user : null))
    const { data: listener  } = supabase.auth.onAuthStateChange((_event, session) => setUser(session ? session.user : null))
    return () => listener.subscription.unsubscribe()
   }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const result = params.get('payment')
    const groupId = params.get('payment_group')
    if (result === 'cancelled') {
      window.history.replaceState({ }, '', window.location.pathname)
      setToast('Checkout was cancelled. Your holds remain available until their timers expire.')
      return
     }
    if (result !== 'success' || !groupId || !user) return
    window.history.replaceState({ }, '', window.location.pathname)
    let active = true
    const verifyPayment = async () => {
      setToast('Payment submitted. Waiting for PayMongo confirmation')
      for (let attempt = 0; attempt < 30 && active; attempt += 1) {
        try {
          const response = await fetch(`/api/payments/groups/${groupId }`, { headers: await apiHeaders()  })
          const body = await responseJson(response)
          if (response.ok && body.status === 'CONFIRMED') { await loadBookings(); if (active) setToast('Payment confirmed. All bookings in this checkout are reserved.'); return  }
          if (response.ok && body.status === 'REVIEW_REQUIRED') { await loadBookings(); if (active) setToast('Payment arrived after a hold expired. Staff review is required.'); return  }
         } catch (error) { console.warn('Waiting for payment confirmation', error)  }
        await new Promise(resolve => window.setTimeout(resolve, 2000))
       }
      if (active) { await loadBookings(); setToast('Payment confirmation is still processing. Check My bookings again shortly.')  }
     }
    verifyPayment()
    return () => { active = false  }
   }, [user])

  useEffect(() => {
    if (user) loadBookings()
    else { setReservations([]); setProfile(null)  }
   }, [user])

  async function loadBookings() {
    const headers = await apiHeaders()
    try {
      const [bookingsResponse, profileResponse] = await Promise.all([fetch('/api/bookings/mine', { headers  }), fetch('/api/profile', { headers  })])
      if (bookingsResponse.ok) { const rows = await responseJson(bookingsResponse); setReservations(rows.map(row => ({ id: row.id, courtId: row.court_id, date: row.booking_date, time: row.start_time.slice(0, 5), status: row.status, holdExpiresAt: row.hold_expires_at, paymentStatus: row.payment_status, receipt: row.receipt_reference, duration: row.duration_hours, amount: row.total_price, courts: row.courts  })))  }
      if (profileResponse.ok) setProfile(await responseJson(profileResponse))
     } catch (error) { console.error('Could not load bookings', error)  }
   }

  async function apiHeaders(json = false) {
    const session = supabase ? (await supabase.auth.getSession()).data.session : null
    return { ...(json ? { 'Content-Type': 'application/json'  } : { }), ...(session ? { Authorization: `Bearer ${session.access_token }`  } : { })  }
   }

  const date = dayOptions[dateIndex]
  const venueName = availability?.venueName || 'Pickle Me Court'
  const isReserved = (time, courtId = selectedCourt, hours = duration, slotDate = dateKey(date)) => {
    if (!availability) return true
    const start = localSlotStart(slotDate, time, availability.timezone || 'Asia/Manila').getTime()
    const end = start + hours * 3600000
    if (!isBookableSlotStart(start)) return true
    const bookingBlocked = (availability.bookings || []).some(item => {
      if (item.court_id !== courtId) return false
      if (item.status === 'HOLD' && (!item.hold_expires_at || new Date(item.hold_expires_at).getTime() <= Date.now())) return false
      const itemStart = localSlotStart(item.booking_date, item.start_time.slice(0, 5), availability.timezone || 'Asia/Manila').getTime()
      return start < itemStart + Number(item.duration_hours) * 3600000 && itemStart < end
     })
    const maintenanceBlocked = (availability.maintenance || []).some(item => (item.court_id === null || item.court_id === courtId) && start < new Date(item.ends_at).getTime() && new Date(item.starts_at).getTime() < end)
    return bookingBlocked || maintenanceBlocked
   }

  useEffect(() => {
    if (!availability) return
    setSelectedSlots(current => current.filter(slot => !isReserved(slot.time, slot.courtId, duration, slot.date || dateKey(date))))
   }, [availability])

  useEffect(() => {
    if (!user) return
    const timer = window.setInterval(() => {
      setReservations(old => {
        let expired = false
        const next = old.map(item => {
          if (item.status === 'HOLD' && item.holdExpiresAt && Date.now() >= new Date(item.holdExpiresAt).getTime()) { expired = true; return { ...item, status: 'CANCELLED', paymentStatus: item.paymentStatus === 'PENDING' ? 'REVIEW_REQUIRED' : item.paymentStatus  }  }
          return item
         })
        if (!expired) return old
        setToast('Your hold ended. Save your payment receipt and contact support if your payment went through.')
        loadBookings()
        return next
       })
     }, 1000)
    return () => window.clearInterval(timer)
   }, [user])

  useEffect(() => { if (toast) { const timer = window.setTimeout(() => setToast(''), 5500); return () => window.clearTimeout(timer)  }  }, [toast])
  useEffect(() => { setSelectedSlots([])  }, [dateIndex])

  function toggleSlot(courtId, time, slotDate = dateKey(date)) {
    const exists = selectedSlots.some(slot => slot.courtId === courtId && slot.time === time && (slot.date || dateKey(date)) === slotDate)
    if (exists) { setSelectedSlots(current => current.filter(slot => slot.courtId !== courtId || slot.time !== time || (slot.date || dateKey(date)) !== slotDate)); return  }
    const start = localSlotStart(slotDate, time, availability?.timezone || 'Asia/Manila').getTime()
    if (!isBookableSlotStart(start)) { setToast('Court slots can only be booked for up to one hour after they start.'); return }
    const collision = selectedSlots.some(slot => {
      if (slot.courtId !== courtId) return false
      const otherStart = localSlotStart(slot.date || dateKey(date), slot.time, availability?.timezone || 'Asia/Manila').getTime()
      return start < otherStart + duration * 3600000 && otherStart < start + duration * 3600000
    })
    if (collision) { setToast('Those selected hours overlap on this court. Choose a different time.'); return  }
    setSelectedCourt(courtId)
    setSelectedSlots(current => [...current, { courtId, time, date: slotDate  }])
   }

  function changeDuration(nextDuration) {
    const overlaps = selectedSlots.some((slot, index) => selectedSlots.slice(index + 1).some(other => {
      if (slot.courtId !== other.courtId) return false
      const first = localSlotStart(slot.date || dateKey(date), slot.time, availability?.timezone || 'Asia/Manila').getTime()
      const second = localSlotStart(other.date || dateKey(date), other.time, availability?.timezone || 'Asia/Manila').getTime()
      return first < second + nextDuration * 3600000 && second < first + nextDuration * 3600000
     }))
    if (overlaps) { setToast('That duration makes two selected slots overlap. Adjust the selections first.'); return  }
    const currentDate = dateKey(date), nextDate = shiftDateKey(currentDate, 1)
    const fitsOperatingHours = slot => {
      const slotDate = slot.date || currentDate
      return isWithinOperatingHours(slotDate,currentDate,slot.time,nextDuration,slotDate===currentDate||slotDate===nextDate?availability?.hours:null)
    }
    if (selectedSlots.some(slot => !fitsOperatingHours(slot) || isReserved(slot.time, slot.courtId, nextDuration, slot.date || currentDate))) {
      setToast('That duration extends beyond available court hours. Adjust the selections first.')
      return
    }
    setDuration(nextDuration)
   }

  const selectedTotal = selectedSlots.reduce((sum, slot) => sum + Array.from({ length: duration }, (_, hour) => {
    const hourStart = Number(slot.time.slice(0, 2)) + hour, priceDate = shiftDateKey(slot.date || dateKey(date), Math.floor(hourStart / 24)), time = `${String(hourStart % 24).padStart(2, '0')}:00`
    return hourlyPrice(slot.courtId, priceDate, time, courts.find(item => item.id === slot.courtId), availability?.rateRules, availability?.priceOverrides, availability?.timezone)
  }).reduce((total, price) => total + price, 0), 0)

  async function createSelectedBookings() {
    if (!selectedSlots.length) return
    if (!user) { setAuthMode('signin'); setAuthMessage('Sign in before you start your reservation.'); setAuthModal(true); return  }
    if (user.email && !user.email_confirmed_at) { setToast('Verify your email before making your first booking.'); return  }
    if (!profile?.phone_verified_at && !user.email_confirmed_at) { setToast('Verify at least one contact method before booking.'); return  }
    if (selectedSlots.some(slot => !isBookableSlotStart(localSlotStart(slot.date || dateKey(date), slot.time, availability?.timezone || 'Asia/Manila').getTime()))) {
      setToast('A selected slot has passed the one-hour late-booking limit. Remove it and choose another slot.')
      return
    }
    setProcessing(true)
    try {
      const slots = selectedSlots.map(slot => {
        return { courtId: slot.courtId, startTime: slot.time, date: slot.date || dateKey(date)  }
       })
      const response = await fetch('/api/bookings/holds', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ date: dateKey(date), durationHours: duration, slots  })  })
      const body = await responseJson(response)
      if (!response.ok) throw new Error(body.error || 'The selected court slots could not be reserved.')
      await Promise.all([loadBookings(), refreshCurrentAvailability()])
      setSelectedSlots([])
      setToast(`${body.bookings.length } court slot${body.bookings.length === 1 ? '' : 's' } held together for 10 minutes. Complete payment from My bookings.`)
     } catch (error) {
      await Promise.all([loadBookings(), refreshCurrentAvailability()])
      setToast(error.message)
     } finally { setProcessing(false)  }
   }

  async function signOut() { if (supabase) await supabase.auth.signOut(); setPanel('home'); setToast('You have signed out.')  }

  async function startPayment(bookings) {
    if (!user) return
    const group = Array.isArray(bookings) ? bookings : [bookings]
    const bookingIds = group.map(booking => booking.id)
    setProcessing(true)
    try {
      const response = await fetch('/api/payments/checkout-group', { method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ bookingIds  })  })
      const body = await responseJson(response)
      if (!response.ok) throw new Error(body.error || 'Payment could not be started.')
      if (body.checkoutUrl) { window.location.assign(body.checkoutUrl); return  }
      setToast(body.message || 'The payment gateway is not configured. Contact staff to complete payment.')
     } catch (error) { setToast(error.message)  }
    finally { setProcessing(false)  }
   }

  async function toggleFavorite() {
    const next = !favorite
    setFavorite(next)
    localStorage.setItem('dinkclub:favorite', String(next))
    setToast(next ? `${venueName } added to your favorites on this device.` : `${venueName } removed from your favorites.`)
   }

  async function shareVenue() {
    const shareData = { title: venueName, text: `Book a court at ${venueName }`, url: window.location.origin  }
    try {
      if (navigator.share) await navigator.share(shareData)
      else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(window.location.href); setToast('Booking link copied to your clipboard.')  }
      else setToast('Copy this booking page URL from your browser address bar to share it.')
     } catch (error) { if (error.name !== 'AbortError') setToast('Could not share this booking link.')  }
   }

  async function loadNotifications() {
    if (!user) { setNotifications([]); setNotificationsOpen(true); setToast('Sign in to view account notifications.'); return  }
    try {
      const response = await fetch('/api/notifications/mine', { headers: await apiHeaders()  })
      const body = await responseJson(response)
      if (!response.ok) throw new Error(body.error || 'Notifications could not be loaded.')
      setNotifications(body); setNotificationsOpen(value => !value)
     } catch (error) { setToast(error.message)  }
   }

  async function openAuth(mode = 'signin') { setAuthMode(mode); setAuthMessage(''); setAuthModal(true)  }
  async function refreshCurrentAvailability() {
    try {
      const response = await fetch(`/api/availability?date=${dateKey(dayOptions[dateIndex]) }`, { cache: 'no-store'  })
      const body = await responseJson(response)
      if (!response.ok || !body) throw new Error(body?.error || `Availability refresh failed (${response.status }).`)
      setAvailability(body)
      setAvailabilityError('')
     } catch (error) {
      setAvailabilityError(error.message || 'Availability could not be refreshed.')
     }
   }
  async function showPage(nextPanel) { setShowMobileMenu(false); if (!user && ['my-bookings', 'requests', 'staff', 'admin', 'cancelled'].includes(nextPanel)) { setAuthMode('signin'); setAuthModal(true); return  }; if (['staff', 'admin'].includes(nextPanel) && !['STAFF', 'ADMIN'].includes(profile?.role)) { setToast('This area is limited to authorized staff.'); return  }; if (nextPanel === 'admin' && profile?.role !== 'ADMIN') { setToast('Admin access is required.'); return  }; setPanel(nextPanel)  }
  const activeHold = reservations.filter(item => item.status === 'HOLD')
  const upcoming = reservations.filter(item => ['HOLD', 'CONFIRMED'].includes(item.status))
  const cancelled = reservations.filter(item => item.status === 'CANCELLED')
  const adminMode = ['ADMIN', 'STAFF'].includes(profile?.role)
  async function requestCancellation(booking) {
    try {
      const headers = await apiHeaders(true)
      const response = await fetch('/api/booking-requests', { method: 'POST', headers, body: JSON.stringify({ bookingId: booking.id, type: 'CANCELLATION', message: 'Cancellation requested by player' }) })
      const body = await responseJson(response)
      setToast(response.ok ? 'Cancellation request sent to our team.' : body.error || 'Request could not be submitted.')
    } catch {
      setToast('Could not send the cancellation request. Check your connection and try again.')
    }
  }
  const navItems = [{ key: 'home', label: 'Home', icon: Home }, { key: 'booking', label: 'Book a court', icon: CalendarDays }, { key: 'my-bookings', label: 'My bookings', icon: Clock3 }, { key: 'requests', label: 'Support', icon: HelpCircle }]
  const bookingGrid = <BookingGrid date={date} dateIndex={dateIndex} setDateIndex={setDateIndex} courts={courts} venueName={venueName} hours={availability?.hours} timezone={availability?.timezone} availabilityBookings={availability?.bookings || []} availabilityMaintenance={availability?.maintenance || []} availabilityError={availabilityError} updatedAt={availability?.updatedAt} selectedCourt={selectedCourt} setSelectedCourt={setSelectedCourt} selectedSlots={selectedSlots} setSelectedSlots={setSelectedSlots} toggleSlot={toggleSlot} isReserved={isReserved} duration={duration} setDuration={changeDuration} selectedTotal={selectedTotal} processing={processing} onReserve={createSelectedBookings} setToast={setToast} setPanel={setPanel} onCourtOperation={(operation, courtId) => { setAvailabilityAction(operation); setAvailabilityCourt(courtId); setPanel('booking') }} favorite={favorite} onFavorite={toggleFavorite} onShare={shareVenue} activeTab={panel === 'booking' ? 'book' : bookingTab} setActiveTab={setBookingTab} reservations={reservations} userId={profile?.role} availabilityAction={availabilityAction} availabilityCourt={availabilityCourt} closeAvailabilityAction={() => setAvailabilityAction('')} getHeaders={apiHeaders} refreshAvailability={refreshCurrentAvailability} rateRules={availability?.rateRules || []} priceOverrides={availability?.priceOverrides || []}/>
  const authDialog = authModal && <AuthDialog mode={authMode} initialMessage={authMessage} apiHeaders={apiHeaders} onModeChange={mode => { setAuthMode(mode); setAuthMessage('') }} onClose={() => setAuthModal(false)} onToast={setToast}/>
  const toastNotice = toast && <div className="toast"><CheckCircle2 size={17}/><span>{toast}</span><button aria-label="Dismiss" onClick={() => setToast('')}><X size={15}/></button></div>
  if (panel === 'home') return <div className="public-home-shell"><LandingPage user={user} isStaff={adminMode} isAdmin={profile?.role === 'ADMIN'} courts={courts} hours={availability?.hours} onBook={() => showPage('booking')} onSignIn={() => openAuth()} onSignOut={signOut} onMyBookings={() => showPage('my-bookings')} onStaff={() => showPage('staff')} onSupport={() => showPage('requests')} onSettings={() => showPage('admin')}/>{authDialog}{toastNotice}</div>
  if (panel === 'booking') return <div className="public-booking-shell">
    <PublicSiteHeader page="booking" user={user} isStaff={adminMode} isAdmin={profile?.role === 'ADMIN'} showStaffWorkspace={adminMode} onBook={() => showPage('booking')} onHome={() => showPage('home')} onSignIn={() => openAuth()} onSignOut={signOut} onMyBookings={() => showPage('my-bookings')} onSupport={() => showPage('requests')} onStaff={() => showPage('staff')} onSettings={() => showPage('admin')}/>
    <main className="public-booking-content">{bookingGrid}</main>
    <footer className="landing-footer">
      <LandingBrand onClick={() => showPage('home')}/>
      <span>Good games happen here. © {new Date().getFullYear()} Pickle Me Court</span>
      <div><button onClick={() => showPage('home')}>Home</button><button onClick={() => showPage('requests')}>Support</button>{adminMode && <button onClick={() => showPage('staff')}>Staff workspace</button>}</div>
    </footer>
    {authDialog}
    {toastNotice}
  </div>
  if (['my-bookings', 'requests', 'cancelled'].includes(panel)) return <div className="public-booking-shell">
    <PublicSiteHeader page={panel} user={user} isStaff={adminMode} isAdmin={profile?.role === 'ADMIN'} showStaffWorkspace={adminMode && panel === 'my-bookings'} onBook={() => showPage('booking')} onHome={() => showPage('home')} onSignIn={() => openAuth()} onSignOut={signOut} onMyBookings={() => showPage('my-bookings')} onSupport={() => showPage('requests')} onStaff={() => showPage('staff')} onSettings={() => showPage('admin')}/>
    <main className="public-booking-content public-account-content">
      {panel === 'my-bookings' ? <BookingsPage bookings={upcoming} setPanel={setPanel} cancelRequest={requestCancellation} startPayment={startPayment} processing={processing}/> : panel === 'cancelled' ? <CancelledPage bookings={cancelled} setPanel={setPanel}/> : <SupportPage user={user} setToast={setToast}/>}
    </main>
    <footer className="landing-footer">
      <LandingBrand onClick={() => showPage('home')}/>
      <span>Good games happen here. © {new Date().getFullYear()} Pickle Me Court</span>
      <div><button onClick={() => showPage('home')}>Home</button><button onClick={() => showPage('booking')}>Book a court</button></div>
    </footer>
    {authDialog}
    {toastNotice}
  </div>
  if (panel === 'staff' || panel === 'admin') {
    const workspaceSections = [
      ['dashboard', 'Overview', panel === 'staff' && adminPanel === 'dashboard'],
      ['bookings', 'Bookings & calendar', panel === 'staff' && adminPanel === 'bookings'],
      ['transactions', 'Transactions', panel === 'staff' && adminPanel === 'transactions'],
      ['requests', 'Requests & support', panel === 'staff' && adminPanel === 'requests'],
      ...(profile?.role === 'ADMIN' ? [
        ['reports', 'Money reports', panel === 'staff' && adminPanel === 'reports'],
        ['customers', 'Customers', panel === 'staff' && adminPanel === 'customers'],
        ['admin', 'Venue settings', panel === 'admin']
      ] : [])
    ]
    return <div className="public-booking-shell">
      <PublicSiteHeader page="staff" user={user} isStaff={adminMode} isAdmin={profile?.role === 'ADMIN'} isSettings={panel === 'admin'} onBook={() => showPage('booking')} onHome={() => showPage('home')} onSignIn={() => openAuth()} onSignOut={signOut} onMyBookings={() => showPage('my-bookings')} onSupport={() => showPage('requests')} onStaff={() => showPage('staff')} onSettings={() => showPage('admin')}/>
      <main className="public-booking-content public-workspace-content">
        <nav className="workspace-subnav" aria-label="Staff workspace sections">
          {workspaceSections.map(([key, label, active]) => <button key={key} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} onClick={() => key === 'admin' ? showPage('admin') : (setAdminPanel(key), setPanel('staff'))}>{label}</button>)}
        </nav>
        {panel === 'staff' ? <StaffPage section={adminPanel} getHeaders={apiHeaders} setToast={setToast} setSection={setAdminPanel}/> : <AdminPage getHeaders={apiHeaders} setToast={setToast}/>}
      </main>
      <footer className="landing-footer">
        <LandingBrand onClick={() => showPage('home')}/>
        <span>Good games happen here. © {new Date().getFullYear()} Pickle Me Court</span>
        <div><button onClick={() => showPage('home')}>Home</button><button onClick={() => showPage('booking')}>Book a court</button></div>
      </footer>
      {authDialog}
      {toastNotice}
    </div>
  }
  return <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : '' }` }>
    <aside className="sidebar">
      <div className="brand"><BrandMark /><BrandName /><button className="sidebar-toggle" aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar' } aria-expanded={!sidebarCollapsed } onClick={() => setSidebarCollapsed(value => !value) }><ArrowLeft size={15 }/></button></div>
      <button className="venue-chip" onClick={() => setToast(`${venueName }  ${courts.length } active courts  ${availability?.timezone || 'Venue local time' }`) } aria-label="View venue details"><div className="venue-photo"><BrandMark/></div><div><strong>{venueName }</strong><span>{availability?.timezone || 'Venue local time' } <ChevronDown size={12 }/></span></div></button>
      <div className="side-caption">YOUR SPACE</div>
      <nav className="sidebar-nav">{navItems.map(item => { const Icon = item.icon; return <button key={item.key } className={`side-link ${panel === item.key ? 'active' : '' }` } onClick={() => showPage(item.key) }><Icon size={17 }/><span>{item.label }</span>{item.key === 'my-bookings' && activeHold.length > 0 && <i>{activeHold.length }</i> }</button>  }) }</nav>
      {adminMode && <div className="side-caption side-caption-secondary">OPERATIONS</div> }
      {adminMode && <nav className="sidebar-nav sidebar-nav-secondary"><button className={`side-link ${panel === 'staff' && adminPanel === 'dashboard' ? 'active' : '' }` } onClick={() => {setAdminPanel('dashboard');showPage('staff') } }><ShieldCheck size={17 }/><span>Overview</span></button><button className={`side-link ${panel === 'staff' && adminPanel === 'bookings' ? 'active' : '' }` } onClick={() => {setAdminPanel('bookings');showPage('staff') } }><CalendarDays size={17 }/><span>Bookings & calendar</span></button><button className={`side-link ${panel === 'staff' && adminPanel === 'transactions' ? 'active' : '' }` } onClick={() => {setAdminPanel('transactions');showPage('staff') } }><CreditCard size={17 }/><span>Transactions</span></button><button className={`side-link ${panel === 'staff' && adminPanel === 'requests' ? 'active' : '' }` } onClick={() => {setAdminPanel('requests');showPage('staff') } }><HelpCircle size={17 }/><span>Requests & support</span></button></nav> }
      {profile?.role === 'ADMIN' && <nav className="sidebar-nav sidebar-nav-secondary"><button className={`side-link ${panel === 'staff' && adminPanel === 'reports' ? 'active' : '' }` } onClick={() => {setPanel('staff');setAdminPanel('reports') } }><CreditCard size={17 }/><span>Money reports</span></button><button className={`side-link ${panel === 'staff' && adminPanel === 'customers' ? 'active' : '' }` } onClick={() => {setPanel('staff');setAdminPanel('customers') } }><Users size={17 }/><span>Customers</span></button><button className={`side-link ${panel === 'admin' ? 'active' : '' }` } onClick={() => showPage('admin') }><Settings2 size={17 }/><span>Venue settings</span></button></nav> }
      {user && <div className="side-caption side-caption-secondary">YOUR ACTIVITY</div> }
      {user && <nav className="sidebar-nav sidebar-nav-secondary"><button className={`side-link ${panel === 'cancelled' ? 'active' : '' }` } onClick={() => showPage('cancelled') }><X size={17 }/><span>Cancelled bookings</span>{cancelled.length > 0 && <i>{cancelled.length }</i> }</button></nav> }
      <div className="sidebar-bottom"><div className="help-card"><div className="help-icon"><HelpCircle size={16 }/></div><div><strong>Need a hand?</strong><span>Were just a message away.</span></div><button aria-label="Contact support" onClick={() => showPage('requests') }><ArrowUpRight size={15 }/></button></div>{user ? <button className="profile-row" onClick={signOut }><div className="avatar">{(user.user_metadata?.full_name || user.email || 'D').slice(0, 1).toUpperCase() }</div><div className="profile-info"><strong>{user.user_metadata?.full_name || user.email.split('@')[0] }</strong><span>{user.email }</span></div><LogOut size={16 } className="profile-menu"/></button> : <button className="profile-row" onClick={() => openAuth() }><div className="avatar guest-avatar"><User size={17 }/></div><div className="profile-info"><strong>Player account</strong><span>Sign in to get started</span></div><LogIn size={16 } className="profile-menu"/></button> }<div className="sidebar-footer"><span>Built for the love of the game.</span><span>?&nbsp; All systems normal</span></div></div>
    </aside>

    <main className="main-area">
      <header className="topbar"><div className="breadcrumb"><span>{venueName }</span><ChevronRight size={14 }/><strong>{panel === 'booking' ? 'Reservations' : panel === 'my-bookings' ? 'My bookings' : panel === 'cancelled' ? 'Cancelled bookings' : panel === 'staff' ? 'Staff workspace' : panel === 'admin' ? 'Venue settings' : 'Support' }</strong></div><div className="topbar-actions"><div className="live-pill"><span/> {availability?.hours?.closed ? 'Closed today' : availability ? 'Courts open today' : 'Checking courts' }</div><button className="icon-button search-button" aria-label="Search courts and bookings" onClick={() => { setSearchOpen(value => !value); setSearchQuery('')  } }><Search size={18 }/></button><button className={`icon-button ${notificationsOpen ? 'is-open' : '' }` } aria-label="Notifications" onClick={loadNotifications }><Bell size={18 }/></button>{user ? <button className="top-avatar" aria-label="Account menu" aria-expanded={accountOpen } onClick={() => setAccountOpen(value => !value) }>{(user.user_metadata?.full_name || user.email || 'D').slice(0, 1).toUpperCase() }</button> : <button className="top-signin" onClick={() => openAuth() }>Sign in</button> }<button className="mobile-menu" aria-label="Open menu" onClick={() => setShowMobileMenu(!showMobileMenu) }><Menu size={19 }/></button></div>
        {searchOpen && <div className="topbar-popover search-popover"><label><Search size={15 }/><input autoFocus placeholder="Search courts or bookings" value={searchQuery } onChange={event => setSearchQuery(event.target.value) } onKeyDown={event => { if (event.key === 'Escape') setSearchOpen(false)  } }/><button onClick={() => { setSearchQuery(''); setSearchOpen(false)  } } aria-label="Close search"><X size={14 }/></button></label><div className="search-results">{courts.filter(court => `${court.name } ${court.type }`.toLowerCase().includes(searchQuery.toLowerCase())).map(court => <button key={court.id } onClick={() => { setSelectedCourt(court.id); setPanel('booking'); setSearchOpen(false)  } }><strong>{court.name }</strong><span>{court.type }  {currency(court.price) }/hr</span></button>) }{reservations.filter(item => `${item.courts?.name || '' } ${item.date } ${item.time }`.toLowerCase().includes(searchQuery.toLowerCase())).slice(0, 3).map(item => <button key={item.id } onClick={() => { setPanel('my-bookings'); setSearchOpen(false)  } }><strong>{item.courts?.name || 'Booking' }</strong><span>{item.date }  {formatTime(item.time) }  {item.status }</span></button>) }{searchQuery && !courts.some(court => `${court.name } ${court.type }`.toLowerCase().includes(searchQuery.toLowerCase())) && !reservations.some(item => `${item.courts?.name || '' } ${item.date } ${item.time }`.toLowerCase().includes(searchQuery.toLowerCase())) && <p>No matching courts or bookings.</p> }</div></div> }
        {accountOpen && user && <div className="topbar-popover account-popover"><strong>{user.user_metadata?.full_name || user.email }</strong><span>{profile?.role || 'PLAYER' }</span><button onClick={() => { setAccountOpen(false); showPage('my-bookings')  } }><Clock3 size={14 }/> My bookings</button><button onClick={() => { setAccountOpen(false); signOut()  } }><LogOut size={14 }/> Sign out</button></div> }
        {notificationsOpen && <div className="topbar-popover notifications-popover"><div className="popover-title"><strong>Notifications</strong><button aria-label="Close notifications" onClick={() => setNotificationsOpen(false) }><X size={14 }/></button></div>{notifications.length ? notifications.slice(0, 8).map(item => <div className="notification-item" key={item.id }><strong>{item.type?.replaceAll('_', ' ') || 'Update' }</strong><span>{item.payload?.message || item.payload?.payment_reference || 'Booking update' }</span><small>{new Date(item.created_at).toLocaleString() }</small></div>) : <p>No notifications yet.</p> }</div> }
      </header>
      {showMobileMenu && <div className="mobile-nav">{navItems.map(item => <button key={item.key } onClick={() => showPage(item.key) }>{item.label }</button>) }{adminMode && <button onClick={() => showPage('staff') }>Staff workspace</button> }{profile?.role === 'ADMIN' && <button onClick={() => showPage('admin') }>Venue settings</button> }</div> }
      <section className="content-wrap">
        {panel === 'booking' ? bookingGrid : panel === 'my-bookings' ? <BookingsPage bookings={upcoming } setPanel={setPanel } signIn={() => openAuth() } cancelRequest={async booking => { try { const headers = await apiHeaders(true); const response = await fetch('/api/booking-requests', { method: 'POST', headers, body: JSON.stringify({ bookingId: booking.id, type: 'CANCELLATION', message: 'Cancellation requested by player'  })  }); const body = await responseJson(response); setToast(response.ok ? 'Cancellation request sent to our team.' : body.error || 'Request could not be submitted.');  } catch { setToast('Could not send the cancellation request. Check your connection and try again.')  }  } } startPayment={startPayment } processing={processing } toast={setToast }/> : panel === 'cancelled' ? <CancelledPage bookings={cancelled } setPanel={setPanel }/> : panel === 'staff' ? <StaffPage section={adminPanel } getHeaders={apiHeaders } setToast={setToast } setSection={setAdminPanel }/> : panel === 'admin' ? <AdminPage getHeaders={apiHeaders } setToast={setToast }/> : <SupportPage user={user } setToast={setToast } /> }
      </section>
      <footer className="main-footer"><span> {new Date().getFullYear() } Pickle Me Court. Made for the love of the game.</span><div><a href="#help" onClick={event => { event.preventDefault(); showPage('requests')  } }>Help & support</a><span className="footer-status"><i/> {availabilityError ? 'Availability connection issue' : availability ? 'Live schedule connected' : 'Connecting to schedule' }</span></div></footer>
    </main>
    {authDialog}
    {toastNotice}
  </div>
 }

function AuthDialog({ mode, initialMessage, apiHeaders, onModeChange, onClose, onToast }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [verify, setVerify] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState(initialMessage)

  useEffect(() => setMessage(initialMessage), [initialMessage])

  async function authenticate(event) {
    event.preventDefault()
    if (!supabase) {
      setMessage('Account sign-in is unavailable because this deployment is missing its public Supabase configuration. Contact the site administrator.')
      return
    }
    setLoading(true)
    setMessage('')
    try {
      if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: name }, emailRedirectTo: window.location.origin } })
        if (error) throw error
        if (data.session) {
          const headers = await apiHeaders(true)
          await fetch('/api/profile', { method: 'PATCH', headers, body: JSON.stringify({ fullName: name }) })
          onClose()
          onToast('Welcome to Pickle Me Court. You can make a booking now.')
        } else {
          setMessage('Check your email to verify your account before booking.')
          setVerify(true)
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
        onClose()
        onToast('Welcome back. Lets find your court.')
      }
    } catch (error) {
      setMessage(error.message || 'Something went wrong. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="auth-modal">
      <button className="modal-close" aria-label="Close" onClick={onClose}><X size={17}/></button>
      <div className="modal-brand"><BrandMark/><BrandName/></div>
      <div className="eyebrow muted-eyebrow">YOUR NEXT GAME STARTS HERE</div>
      <h2>{verify ? 'Check your inbox.' : mode === 'signup' ? 'Create your account.' : 'Welcome back.'}</h2>
      <p>{verify ? `We sent a verification link to ${email}. Verify your email before booking.` : mode === 'signup' ? 'Sign up to reserve your court and keep all your bookings in one place.' : 'Sign in to reserve your court and manage your bookings.'}</p>
      {!verify && <form onSubmit={authenticate}>
        {mode === 'signup' && <label>Full name<input value={name} onChange={event => setName(event.target.value)} placeholder="Your name" required minLength={2}/></label>}
        <label>Email address<input type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" required/></label>
        <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder="At least 8 characters" required minLength={8}/></label>
        {message && <div className="auth-message">{message}</div>}
        <button className="checkout-button auth-submit" disabled={loading}>{loading ? 'Please wait' : mode === 'signup' ? 'Create account' : 'Sign in'} <ArrowRight size={15}/></button>
      </form>}
      {verify && <button className="checkout-button auth-submit" onClick={() => { setVerify(false); onModeChange('signin') }}>Back to sign in <ArrowRight size={15}/></button>}
      <div className="auth-switch">{mode === 'signup' ? 'Already have an account?' : 'New to Pickle Me Court?'} <button onClick={() => { onModeChange(mode === 'signup' ? 'signin' : 'signup'); setMessage(''); setVerify(false) }}>{mode === 'signup' ? 'Sign in' : 'Create an account'}</button></div>
      <div className="modal-verified"><ShieldCheck size={14}/> Verified email required before first booking.</div>
    </div>
  </div>
}

function DebouncedInput({ initialValue = '', delay = 250, onDebouncedChange, onValueChange, ...inputProps }) {
  const [value, setValue] = useState(initialValue)
  const callback = useRef(onDebouncedChange)
  callback.current = onDebouncedChange

  useEffect(() => {
    const timer = window.setTimeout(() => callback.current(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])

  return <input {...inputProps} value={value} onChange={event => {
    const nextValue = event.target.value
    setValue(nextValue)
    onValueChange?.(nextValue)
  }}/>
}

function BookingGrid({ date, dateIndex, setDateIndex, courts, venueName, hours, timezone, availabilityBookings, availabilityMaintenance, availabilityError, updatedAt, onCourtOperation, selectedCourt, setSelectedCourt, selectedSlots, setSelectedSlots, toggleSlot, isReserved, duration, setDuration, selectedTotal, processing, onReserve, setToast, setPanel, favorite, onFavorite, onShare, activeTab, setActiveTab, reservations, userId, availabilityAction, availabilityCourt, closeAvailabilityAction, getHeaders, refreshAvailability, rateRules = [], priceOverrides = []  }) {
  const selectedCount = selectedSlots.length
  const selectedCourtCount = new Set(selectedSlots.map(slot => slot.courtId)).size
  const selectedPrice = (slot, slotDate = scheduleDate) => hourlyPrice(slot.courtId, slotDate, slot.time, courts.find(court => court.id === slot.courtId), rateRules, priceOverrides, timezone)
  const adminMode = userId === 'ADMIN'
  const [adminDialog,setAdminDialog]=useState(null),[adminPlayers,setAdminPlayers]=useState([]),[adminSaving,setAdminSaving]=useState(false),[moveStep,setMoveStep]=useState('idle'),[selectedBookings,setSelectedBookings]=useState([]),[selectedMoveSlots,setSelectedMoveSlots]=useState([])
  const adminSearchTimer=useRef(null),adminSearchRequest=useRef(0)
  useEffect(()=>()=>{window.clearTimeout(adminSearchTimer.current);adminSearchRequest.current+=1},[])
  const selectingBookings=moveStep!=='idle'
  function clearMoveSelection(){setSelectedBookings([]);setSelectedMoveSlots([])}
  function handleMoveSelection(activeBooking,activeBlock,slot){
    if(moveStep==='bookings'){
      if(!activeBooking){setToast('Select a booked slot to add it to the move.');return}
      setSelectedBookings(current=>current.some(booking=>booking.id===activeBooking.id)?current.filter(booking=>booking.id!==activeBooking.id):[...current,activeBooking])
      setSelectedMoveSlots([])
      return
    }
    if(moveStep!=='destinations')return
    const selectedIndex=selectedMoveSlots.findIndex(item=>item.courtId===slot.courtId&&item.time===slot.time&&item.date===slot.date)
    if(selectedIndex>=0){setSelectedMoveSlots(current=>current.slice(0,selectedIndex));return}
    if(!selectedBookings.length){setToast('Select bookings before choosing destinations.');return}
    if(selectedMoveSlots.length>=selectedBookings.length){setToast('You already have one destination for each booking.');return}
    if(activeBooking){setToast('Choose an open court slot as the move destination.');return}
    if(activeBlock){setToast('That court is unavailable during the selected time.');return}
    const booking=selectedBookings[selectedMoveSlots.length]
    const destination={...slot,bookings:availabilityBookings,maintenance:availabilityMaintenance}
    const conflict=rescheduleConflict(booking,destination,slot.date,timezone||'Asia/Manila',availabilityBookings,availabilityMaintenance)
    if(conflict){setToast(conflict);return}
    const start=localSlotStart(slot.date,slot.time,timezone||'Asia/Manila').getTime(),end=start+Number(booking.duration_hours)*3600000
    const overlaps=selectedMoveSlots.some((other,index)=>{
      if(other.courtId!==slot.courtId||other.date!==slot.date)return false
      const otherStart=localSlotStart(other.date,other.time,timezone||'Asia/Manila').getTime(),otherEnd=otherStart+Number(selectedBookings[index].duration_hours)*3600000
      return start<otherEnd&&otherStart<end
    })
    if(overlaps){setToast('These destinations overlap on the same court.');return}
    setSelectedMoveSlots(current=>[...current,destination])
  }
  function searchAdminPlayers(value){
    const search=value.trim(),request=++adminSearchRequest.current
    window.clearTimeout(adminSearchTimer.current)
    if(search.length<2){setAdminPlayers([]);return}
    adminSearchTimer.current=window.setTimeout(async()=>{
      try{
        const response=await fetch(`/api/admin/players?search=${encodeURIComponent(search)}`,{headers:await getHeaders()})
        const body=await responseJson(response)
        if(!response.ok)throw new Error(body.error||'Player search failed.')
        if(request===adminSearchRequest.current)setAdminPlayers(body)
      }catch(error){if(request===adminSearchRequest.current)setToast(error.message||'Player search failed.')}
    },250)
  }
  async function uploadPaymentReceipt(file){if(!file||!file.size)throw new Error('Choose the bank transfer receipt photo.');if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)throw new Error('Use a JPG, PNG, or WebP receipt photo under 5 MB.');const session=(await supabase?.auth.getSession())?.data?.session;if(!session)throw new Error('Sign in again before uploading the receipt.');const extension=file.type.split('/')[1],path=session.user.id+'/'+crypto.randomUUID()+'.'+extension,{error }=await supabase.storage.from('payment-receipts').upload(path,file,{contentType:file.type,upsert:false });if(error)throw new Error(error.message);return path }
  async function saveAdminAction(event) {
    event.preventDefault()
    setAdminSaving(true)
    const form=new FormData(event.currentTarget),target=adminDialog,created=[]
    let completed=0,paymentFailed=false
    const reason=String(form.get('reason')||'Admin calendar action').trim()
    try {
      if(target.type==='booking') {
        const action=target.action,paid=target.booking.payment_status==='CONFIRMED',paymentDecision=String(form.get('paymentDecision')||'')
        const destination=target.selectedSlots?.length===1?target.selectedSlots[0]:null
        if(action==='RESCHEDULE'&&!destination)throw new Error('Select exactly one destination court and time before rescheduling.')
        const destinationConflict=action==='RESCHEDULE'?rescheduleConflict(target.booking,destination,target.destinationDate,timezone,availabilityBookings,availabilityMaintenance):''
        if(destinationConflict)throw new Error(destinationConflict)
        if(paid&&!paymentDecision)throw new Error('Choose what happens to the confirmed payment.')
        if(paid&&!window.confirm('Confirmed payment decision: '+(paymentDecision==='REFUND_SEPARATELY'?'record a refund separately after this schedule change':'keep the payment recorded with no refund')+'. Continue?'))return
        const auditReason=paid?reason+' | Payment decision: '+paymentDecision:reason
        await adminRequest('/api/admin/bookings',{action,bookingId:target.booking.id,playerId:target.booking.player_id,guestName:target.booking.guest_name||null,courtId:action==='RESCHEDULE'?destination.courtId:target.booking.court_id,date:action==='RESCHEDULE'?target.destinationDate:target.booking.booking_date,startTime:action==='RESCHEDULE'?destination.time:target.booking.start_time.slice(0,5),durationHours:target.booking.duration_hours,reason:auditReason,acknowledgePaidChange:paid })
        setToast(action==='CANCEL'?'Booking made available.':action==='HOLD'?'Booking placed on hold.':'Booking rescheduled.')
       } else if(target.type==='bulk-reschedule') {
        const bookings=target.bookings||[],slots=target.slots||[]
        if(!bookings.length||bookings.length!==slots.length)throw new Error('Select one open destination for each booking.')
        const moves=bookings.map((booking,index)=>{
          const slot=slots[index],playerId=String(form.get(`playerId-${booking.id }`)||'')||null,guestName=String(form.get(`guestName-${booking.id }`)||'').trim()||null
          const paymentStatus=String(form.get(`paymentStatus-${booking.id }`)||''),paymentDecision=String(form.get(`paymentDecision-${booking.id }`)||'')
          if(!playerId&&!guestName)throw new Error('Customer details are missing for one of the selected bookings.')
          if(paymentStatus==='CONFIRMED'&&!paymentDecision)throw new Error('Choose a payment decision for each paid booking.')
          const conflict=rescheduleConflict(booking,slot,slot.date||target.destinationDate,timezone,slot.bookings||availabilityBookings,slot.maintenance||availabilityMaintenance)
          if(conflict)throw new Error(conflict)
          const destinationDate=slot.date||target.destinationDate,start=localSlotStart(destinationDate,slot.time,timezone||'Asia/Manila').getTime(),end=start+Number(booking.duration_hours)*3600000
          if(slots.slice(0,index).some((other,otherIndex)=>other.courtId===slot.courtId&&(other.date||target.destinationDate)===destinationDate&&start<localSlotStart(destinationDate,other.time,timezone||'Asia/Manila').getTime()+Number(bookings[otherIndex].duration_hours)*3600000&&localSlotStart(destinationDate,other.time,timezone||'Asia/Manila').getTime()<end))throw new Error('Two selected bookings would overlap at their new court and time.')
          return {booking,slot,playerId,guestName,paymentStatus,paymentDecision }
         })
        const paidMoves=moves.filter(move=>move.paymentStatus==='CONFIRMED')
        if(paidMoves.length&&!window.confirm(`Reschedule ${moves.length } bookings? The selected payment decision will be applied to each of the ${paidMoves.length } paid booking(s).`))return
        for(const move of moves){
          const moveReason=move.paymentStatus==='CONFIRMED'?`${reason } | Payment decision: ${move.paymentDecision }`:reason
          await adminRequest('/api/admin/bookings',{action:'RESCHEDULE',bookingId:move.booking.id,playerId:move.playerId,guestName:move.guestName,courtId:move.slot.courtId,date:move.slot.date||target.destinationDate,startTime:move.slot.time,durationHours:move.booking.duration_hours,reason:moveReason,acknowledgePaidChange:move.paymentStatus==='CONFIRMED' })
          completed+=1
         }
        setToast(`${moves.length } booking${moves.length===1?'':'s' } rescheduled.`)
       } else if(target.type==='maintenance') {
        if(!window.confirm('Remove the entire maintenance block shown here?'))return
        await adminRequest('/api/admin/maintenance/'+target.block.id,null,'DELETE')
        setToast('Maintenance block removed.')
       } else {
        const slots=target.slots,playerId=String(form.get('playerId')||''),guestName=String(form.get('guestName')||'').trim()
        if(target.action!=='BLOCK'&&!playerId&&guestName.length<2)throw new Error('Choose a registered player or enter a walk-in name.')
        for(const [slotIndex,slot] of slots.entries()) {
          if(target.action==='BLOCK') {
            const start=localSlotStart(slot.date||dateKey(date),slot.time,timezone||'Asia/Manila')
            await adminRequest('/api/admin/maintenance',{courtId:slot.courtId,startsAt:start.toISOString(),endsAt:new Date(start.getTime()+duration*3600000).toISOString(),reason },'POST')
           } else {
            let booking
            try {
              const bookingResponse=await adminRequest('/api/admin/bookings',{action:target.action==='HOLD'?'HOLD':'CREATE',playerId:playerId||null,guestName:playerId?null:guestName,guestPhone:playerId?null:String(form.get('guestPhone')||'').trim()||null,guestEmail:playerId?null:String(form.get('guestEmail')||'').trim()||null,directBook:target.action==='DIRECT',courtId:slot.courtId,date:slot.date||dateKey(date),startTime:slot.time,durationHours:duration,reason,acknowledgePaidChange:false },'POST')
              booking=bookingResponse?.booking
              if(!booking?.id||!Number.isFinite(Number(booking.total_price)))throw new Error('The server did not return a valid booking and total.')
            } catch(error) { throw new Error(`Could not book slot ${slotIndex+1} (${formatTime(slot.time)}): ${error.message}`) }
            created.push(booking)
           }
          completed+=1
         }
        if(target.action==='DIRECT') {
          paymentFailed=true
          const amount=Math.round(created.reduce((sum,row)=>sum+Number(row.total_price),0)*100)/100,method=String(form.get('method'))
          const file=form.get('receipt'),receiptPath=method==='BANK_TRANSFER'?await uploadPaymentReceipt(file):null
          try { await adminRequest('/api/admin/transactions/manual-payment',{bookingIds:created.map(row=>row.id),amount,method,reference:form.get('reference'),staffNote:reason,receiptPath },'POST') } catch(error) { throw new Error(`Bookings were created, but payment recording failed: ${error.message}`) }
          paymentFailed=false
         }
        setToast(target.action==='BLOCK'?'Selected slots are unavailable.':target.action==='HOLD'?'Selected slots are on hold.':target.action==='DIRECT'?'Bookings created and staff payments recorded.':'Bookings reserved; payment can be recorded later.')
       }
      setAdminDialog(null)
      setSelectedSlots([])
      clearMoveSelection()
      setMoveStep('idle')
      await refreshAvailability()
     } catch(error) {
      if(completed) {
        setAdminDialog(null)
        setSelectedSlots([])
        clearMoveSelection()
        setMoveStep('idle')
        await refreshAvailability()
        setToast(paymentFailed?'Bookings were created, but payment was not recorded. Review Transactions before retrying.':target.type==='bulk-reschedule'?`${completed } booking(s) moved; remaining moves failed: ${error.message }`:completed+' slot(s) saved; remaining action failed: '+error.message)
       } else setToast(error.message||'Calendar action failed.')
     } finally { setAdminSaving(false)  }
   }
  async function adminRequest(path,body,method='POST'){const r=await fetch(path,{method,headers:await getHeaders(!!body),...(body?{body:JSON.stringify(body) }:{ }) }),b=await responseJson(r);if(!r.ok)throw new Error(b?.error||`Admin action failed (${r.status }).`);return b||{ok:true } }
  const opening = hours?.open_time?.slice(0, 5) || '06:00'
  const closing = hours?.close_time?.slice(0, 5) || '01:00'
  const openHour = Number(opening.slice(0, 2)), closeHour = Number(closing.slice(0, 2))
  const scheduleDate = dateKey(date), nextScheduleDate = shiftDateKey(scheduleDate, 1)
  const closingLabel = closing === '24:00'
    ? '12:00 AM'
    : closeHour <= openHour && closing !== opening
      ? `${formatTime(closing)} next day`
      : formatTime(closing)
  const overnightGroup = `NEXT DAY · ${nextScheduleDate}`
  const scheduleSlots = hours && !hours.closed
    ? buildOperatingHourSlots(scheduleDate,opening,closing,duration)
    : []
  const transactionBlocks=groupConfirmedTransactions(availabilityBookings,timezone||'Asia/Manila')
  const freshness = updatedAt ? new Date(updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit'  }) : ''
  return <>
    <div className="reference-booking-heading"><div className="eyebrow muted-eyebrow">COURTS <ChevronRight size={12 }/> {venueName.toUpperCase() }</div><h1>Book your court</h1><p>Choose one or more open court slots. Your total updates as you select.</p></div>
    <section className="reference-booking" id="booking" style={{ '--court-count': Math.max(courts.length, 1) }}>
      <div className="venue-profile"><div className="venue-cover"><span>{venueName.toUpperCase() }</span><strong>Play your<br/>next game.</strong></div><div className="venue-title"><div><h2>{venueName }</h2><span><span className="location-dot"/> {courts.length } active court{courts.length === 1 ? '' : 's' }</span></div><strong>{courts.length ? `${currency(150)}/${currency(225)}` : '' }<span>/hr</span></strong></div><div className="venue-actions"><button aria-pressed={favorite } onClick={onFavorite }><Heart size={13 } fill={favorite ? 'currentColor' : 'none' }/> {favorite ? 'Saved' : 'Favorite'}</button><button onClick={onShare}><ArrowUpRight size={13}/> Share</button><button onClick={() => setPanel('requests')}><HelpCircle size={13}/> Support</button></div><div className="venue-about"><h3>Operating hours</h3><p>{hours?.closed ? 'Closed today' : `${formatTime(opening)} - ${closingLabel}`}</p><hr/><h3>Amenities</h3><ul className="amenities-list"><li>Waiting area</li><li>Separate CR</li><li>Snack bar</li><li>20 x 23 meter parking space</li></ul><hr/><h3>Location</h3><p>Polomolok Sulit, South Cotabato</p><iframe className="venue-map" title="Pickle Me Court location in Polomolok Sulit" src="https://www.google.com/maps?q=6.23516,125.02147&z=17&output=embed" loading="lazy" referrerPolicy="no-referrer-when-downgrade"></iframe><a className="map-link" href="https://www.google.com/maps/search/?api=1&query=6.23516%2C125.02147" target="_blank" rel="noreferrer">Open pinned location in Google Maps</a></div></div>
      <div className="availability-panel"><div className="reference-tabs"><button className={activeTab === 'book' ? 'active' : '' } onClick={() => setActiveTab('book') }>Book</button><button className={activeTab === 'open-plays' ? 'active' : '' } onClick={() => setActiveTab('open-plays') }>Open Plays</button><button className={activeTab === 'feed' ? 'active' : '' } onClick={() => setActiveTab('feed') }>Feed</button></div>
        {activeTab !== 'book' ? <div className="feature-empty"><div><Sparkles size={20 }/></div><h3>{activeTab === 'open-plays' ? 'Open plays are not set up yet.' : 'The venue feed is not set up yet.' }</h3><p>{activeTab === 'open-plays' ? 'There are no public games to join right now. You can still reserve a court for your group.' : 'Venue announcements and updates will appear here when the venue starts posting.' }</p><button className="outline-button" onClick={() => setActiveTab('book') }>Back to court booking <ArrowRight size={14 }/></button></div> : <>
        <div className="availability-toolbar"><div><CalendarDays size={17 }/><strong>{date.weekday === 'Today' ? `Today, ${date.month } ${date.number }` : `${date.weekday }, ${date.month } ${date.number }` }</strong>{dateIndex === 0 && <span className="today-tag">Today</span> }</div><div className="date-controls"><button aria-label="Previous date" onClick={() => setDateIndex(Math.max(0,dateIndex-1)) }><ChevronLeft size={15 }/></button><button aria-label="Next date" onClick={() => setDateIndex(Math.min(6,dateIndex+1)) }><ChevronRight size={15 }/></button></div></div>
        <div className="availability-live-status" role="status">{availabilityError ? `Live availability unavailable: ${availabilityError }` : freshness ? `Live from database  updated ${freshness }` : 'Loading live availability' }</div>
        <div className="availability-legend"><span><i className="legend-your-hold"/> Your hold</span><span><i className="legend-held"/> Held by another player</span><span><i className="legend-booked"/> Booked</span></div>
        {courts.length > 0 && scheduleSlots.length > 0 ? <div className="availability-table-wrap"><div className="availability-table"><div className="grid-header"><div>Time</div>{courts.map(item=><button key={item.id } className={selectedCourt===item.id?'chosen':'' } onClick={() => setSelectedCourt(item.id) }><strong>{item.name }</strong><span>{'Outdoor' }  {currency(150)}/{currency(225)}/hr</span></button>) }</div>
        {scheduleSlots.map(({time,slotDate,overnight},index)=>{
          const hour=Number(time.slice(0,2))
          const group=overnight?overnightGroup:hour<12?'Morning':hour<17?'Afternoon':'Evening'
          const priorSlot=index?scheduleSlots[index-1]:null, priorHour=priorSlot===null?null:Number(priorSlot.time.slice(0,2))
          const prev=priorSlot===null?'':priorSlot.overnight?overnightGroup:priorHour<12?'Morning':priorHour<17?'Afternoon':'Evening'
          const rowStart=localSlotStart(slotDate,time,timezone||'Asia/Manila').getTime(), startingTransactionBlocks=transactionBlocks.filter(block=>block.date===slotDate&&block.start===rowStart)
          return <React.Fragment key={`${slotDate}-${time}`}>{group!==prev&&<div className="time-period">{group }</div> }<div className={`availability-row ${startingTransactionBlocks.length?'has-transaction-booking':''}`}><div className="time-label"><span>{formatHourRange(time)}</span></div>{courts.map(item=>{
            const start=localSlotStart(slotDate,time,timezone||'Asia/Manila').getTime(), now=Date.now(), past=start<now, pastBlocked=past&&!isBookableSlotStart(start,now), blocked=isReserved(time,item.id,duration,slotDate), selected=selectedSlots.some(slot=>slot.courtId===item.id&&slot.time===time&&(slot.date||scheduleDate)===slotDate)
            const held=availabilityBookings.find(booking=>booking.court_id===item.id&&booking.status==='HOLD'&&booking.hold_expires_at&&new Date(booking.hold_expires_at).getTime()>Date.now()&&start<localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()+Number(booking.duration_hours)*3600000&&localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()<start+duration*3600000)
            const confirmedBooking=availabilityBookings.find(booking=>booking.court_id===item.id&&booking.status==='CONFIRMED'&&start>=localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()&&start<localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()+Number(booking.duration_hours)*3600000)
            const confirmedStart=confirmedBooking?localSlotStart(confirmedBooking.booking_date,confirmedBooking.start_time.slice(0,5),timezone||'Asia/Manila').getTime():start
            const confirmedOffset=confirmedBooking?Math.floor((start-confirmedStart)/3600000):0, confirmedHours=Number(confirmedBooking?.duration_hours||0)
            const activeBooking=availabilityBookings.find(booking=>booking.court_id===item.id&&(booking.status==='CONFIRMED'||(booking.status==='HOLD'&&booking.hold_expires_at&&new Date(booking.hold_expires_at).getTime()>Date.now()))&&start<localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()+Number(booking.duration_hours)*3600000&&localSlotStart(booking.booking_date,booking.start_time.slice(0,5),timezone||'Asia/Manila').getTime()<start+duration*3600000)
            const selectedForMove=!!activeBooking&&selectedBookings.some(booking=>booking.id===activeBooking.id),selectedMove=selectedMoveSlots.some(slot=>slot.courtId===item.id&&slot.time===time&&slot.date===slotDate),activeBlock=availabilityMaintenance.find(block=>(block.court_id===null||block.court_id===item.id)&&start<new Date(block.ends_at).getTime()&&new Date(block.starts_at).getTime()<start+duration*3600000),ownHold=held&&reservations.find(booking=>booking.status==='HOLD'&&booking.courtId===item.id&&booking.date===held.booking_date&&booking.time===held.start_time.slice(0,5)&&new Date(booking.holdExpiresAt).getTime()>Date.now()),remaining=held?Math.max(0,Math.ceil((new Date(held.hold_expires_at).getTime()-Date.now())/1000)):0
            const confirmedGroupClass=confirmedBooking&&confirmedHours>1?confirmedOffset===0?'confirmed-start':confirmedOffset===confirmedHours-1?'confirmed-end':'confirmed-middle':''
            const transactionBlock=transactionBlocks.find(block=>block.courtId===item.id&&start>=block.start&&start<block.end)
            const selectedMoveIndex=selectedMoveSlots.findIndex(slot=>slot.courtId===item.id&&slot.time===time&&slot.date===slotDate)
            return <button key={item.id } disabled={(!adminMode&&blocked)||(adminMode&&pastBlocked&&!activeBooking&&!activeBlock) } aria-label={`${item.name } ${formatTime(time) } ${activeBooking?(activeBooking.status==='CONFIRMED'?'booked':activeBooking.status.toLowerCase()):activeBlock?'unavailable':pastBlocked?'past':held?ownHold?'your hold':'held':blocked?'booked':'available' }` } className={`availability-cell ${blocked?'booked':'' } ${confirmedBooking?`confirmed-booking ${confirmedGroupClass}`:''} ${transactionBlock?'transaction-booking':''} ${pastBlocked?'past-slot':'' } ${held?'held':'' } ${ownHold?'own-hold':'' } ${selected?'selected':'' } ${selectedForMove?'selected-for-move':'' } ${selectedMove?'selected-move-destination':''}` } onClick={()=>{if(adminMode&&selectingBookings){handleMoveSelection(activeBooking,activeBlock,{courtId:item.id,time,date:slotDate});return }if(adminMode&&activeBooking){setAdminDialog({type:'booking',booking:activeBooking,action:'CANCEL',selectedSlots,destinationDate:slotDate });return }if(adminMode&&activeBlock){setAdminDialog({type:'maintenance',block:activeBlock });return }toggleSlot(item.id,time,slotDate) } }>{transactionBlock?null:confirmedBooking?(confirmedOffset===0?formatBookingRange(confirmedStart,confirmedStart+confirmedHours*3600000,timezone||'Asia/Manila'):null):selectingBookings?(moveStep==='bookings'?(activeBooking?(selectedForMove?'Booking selected':activeBooking.status):'Select a booking'):selectedMove?`Destination ${selectedMoveIndex+1}`:activeBooking?activeBooking.status:activeBlock?'Unavailable':pastBlocked?'Past':blocked?'Booked':'Choose destination'):adminMode&&activeBooking?(activeBooking.status):adminMode&&activeBlock?'Unavailable':pastBlocked?'Past':held?ownHold?'your hold':'held':blocked?'Booked':selected?'Selected':'' }{!transactionBlock&&!confirmedBooking&&held&&<small className="hold-cell-countdown">{Math.floor(remaining/60) }:{String(remaining%60).padStart(2,'0') } left</small> }{!transactionBlock&&!confirmedBooking&&!held&&<small>{currency(Array.from({length:duration},(_,offset)=>selectedPrice({courtId:item.id,time:`${String((hour+offset)%24).padStart(2,'0')}:00` },shiftDateKey(slotDate,Math.floor((hour+offset)/24)))).reduce((total,price)=>total+price,0)) }</small> }</button>
          }) }{startingTransactionBlocks.map(block=>{
            const courtIndex=courts.findIndex(court=>court.id===block.courtId)
            if(courtIndex<0)return null
            const hours=(block.end-block.start)/3600000
            const periodCount=scheduleSlots.reduce((count,slot,slotIndex)=>{
              if(slotIndex===0)return count
              const priorSlot=scheduleSlots[slotIndex-1], slotStart=localSlotStart(slot.slotDate,slot.time,timezone||'Asia/Manila').getTime()
              const slotHour=Number(slot.time.slice(0,2)), priorHour=Number(priorSlot.time.slice(0,2))
              const slotGroup=slot.overnight?'overnight':slotHour<12?'Morning':slotHour<17?'Afternoon':'Evening'
              const priorGroup=priorSlot.overnight?'overnight':priorHour<12?'Morning':priorHour<17?'Afternoon':'Evening'
              return count+(slotStart>block.start&&slotStart<block.end&&slotGroup!==priorGroup?1:0)
            },0)
            return <div key={`${block.courtId}-${block.start}`} className={`availability-transaction-overlay ${block.start<Date.now()?'past-slot':''}`} style={{gridColumn:`${courtIndex+2} / ${courtIndex+3}`,gridRow:1,height:`${hours*49+periodCount*24-8}px`}} aria-hidden="true">{block.label}</div>
          }) }</div></React.Fragment>
        }) }</div></div> : <div className="availability-empty">{availabilityError ? 'Could not load courts. The schedule will retry automatically.' : hours?.closed ? 'The venue is closed on this date.' : 'Loading courts and operating hours from the database' }</div> }
        {availabilityAction&&<AvailabilityActionModal action={availabilityAction } courtId={availabilityCourt } courts={courts } date={date } getHeaders={getHeaders } onClose={closeAvailabilityAction } onSaved={refreshAvailability } setToast={setToast }/> }
        {adminMode&&adminDialog&&<AdminCalendarDialog dialog={adminDialog } date={date } duration={duration } courts={courts } selectedTotal={selectedTotal } players={adminPlayers } searchPlayers={searchAdminPlayers } saving={adminSaving } getHeaders={getHeaders } timezone={timezone } availabilityBookings={availabilityBookings } availabilityMaintenance={availabilityMaintenance } onClose={()=>{window.clearTimeout(adminSearchTimer.current);adminSearchRequest.current+=1;setAdminDialog(null)}} onSubmit={saveAdminAction } setDialog={setAdminDialog }/> }
        <div className="multi-selection-summary admin-selection-summary">
          <div className={`admin-selection-copy ${selectingBookings?'is-moving':''}`}>
            <span>{selectingBookings?`${selectedBookings.length } booking${selectedBookings.length===1?'':'s' } selected · ${selectedMoveSlots.length }/${selectedBookings.length } destinations`:selectedCount?`${selectedCourtCount } court${selectedCourtCount===1?'':'s' } · ${selectedCount } slot${selectedCount===1?'':'s' }`:'No court slots selected' }</span>
            {selectingBookings&&selectedBookings.length>0&&<div className="move-selection-list">{selectedBookings.map((booking,index)=>{const slot=selectedMoveSlots[index];return <small key={booking.id}>{index+1}. {booking.courts?.name||'Court'} · {booking.booking_date} · {formatTime(booking.start_time.slice(0,5))} → {slot?`${courts.find(item=>item.id===slot.courtId)?.name||'Court'} · ${slot.date} · ${formatTime(slot.time)}`:'Choose destination'}</small>})}</div>}
            {selectingBookings&&<small className="bulk-move-hint">{moveStep==='bookings'?'Step 1: select the bookings to move, then choose destinations.':'Step 2: choose one open destination for each booking, in the order listed.'}</small>}
            {!selectingBookings&&<strong>{currency(selectedTotal)}</strong>}
          </div>
          <div className="admin-selection-actions">
            <button className="clear-selection" disabled={(!selectedCount&&!selectedBookings.length&&!selectedMoveSlots.length)||processing} onClick={()=>{setSelectedSlots([]);clearMoveSelection();if(selectingBookings)setMoveStep('bookings')}}>Clear selection</button>
            {adminMode?<>
              {!selectingBookings&&<>
                <button className="admin-slot-action action-book" disabled={!selectedCount||processing} onClick={()=>setAdminDialog({type:'bulk',action:'DIRECT',slots:selectedSlots})}>Direct book</button>
                <button className="admin-slot-action action-hold" disabled={!selectedCount||processing} onClick={()=>setAdminDialog({type:'bulk',action:'HOLD',slots:selectedSlots})}>Hold</button>
                <button className="admin-slot-action action-reserve" disabled={!selectedCount||processing} onClick={()=>setAdminDialog({type:'bulk',action:'RESERVE',slots:selectedSlots})}>Reserve</button>
                <button className="admin-slot-action action-unavailable" disabled={!selectedCount||processing} onClick={()=>setAdminDialog({type:'bulk',action:'BLOCK',slots:selectedSlots})}>Unavailable</button>
                <button className="admin-slot-action action-move action-move-start" disabled={processing} onClick={()=>{setSelectedSlots([]);clearMoveSelection();setMoveStep('bookings')}}>Select bookings to move</button>
              </>}
              {selectingBookings&&<>
                {moveStep==='bookings'?<button className="admin-slot-action action-move" disabled={processing||!selectedBookings.length} onClick={()=>setMoveStep('destinations')}>Choose destinations</button>:<button className="admin-slot-action action-move" disabled={processing} onClick={()=>setMoveStep('bookings')}>Edit bookings</button>}
                <button className="admin-slot-action action-cancel-move" disabled={processing} onClick={()=>{clearMoveSelection();setMoveStep('idle')}}>Cancel move</button>
                {moveStep==='destinations'&&selectedBookings.length>0&&<button className="admin-slot-action action-move" disabled={processing||selectedBookings.length!==selectedMoveSlots.length} onClick={()=>setAdminDialog({type:'bulk-reschedule',bookings:selectedBookings,slots:selectedMoveSlots,destinationDate:dateKey(date)})}>Review move ({selectedMoveSlots.length}/{selectedBookings.length})</button>}
              </>}
            </>:<button className="reserve-selected" disabled={!selectedCount||processing} onClick={onReserve}>{processing?'Creating holds?':'Reserve selected slots'} <ArrowRight size={14}/></button>}
          </div>
        </div>
        </> }
      </div>
    </section>
  </>
 }
function AvailabilityActionModal({action,courtId,courts,date,getHeaders,onClose,onSaved,setToast }){const court=courts.find(c=>c.id===courtId);const [saving,setSaving]=useState(false);const endpoints={hours:'/api/admin/hour-exceptions',block:'/api/admin/maintenance',pricing:'/api/admin/price-overrides' };const labels={hours:'Special hours',block:'Block a court',pricing:'Temporary pricing' };async function submit(e){e.preventDefault();setSaving(true);try{const f=new FormData(e.currentTarget),toUtc=(value)=>{const [d,t]=String(value).split('T'),[y,m,day]=d.split('-').map(Number),[h,min]=t.split(':').map(Number);return new Date(Date.UTC(y,m-1,day,h-8,min)).toISOString() };let body;if(action==='hours')body={date:f.get('date'),closed:f.get('closed')==='on',openTime:f.get('openTime')||null,closeTime:f.get('closeTime')||null,note:f.get('note')||'' };else if(action==='block')body={courtId:courtId||null,startsAt:toUtc(f.get('startsAt')),endsAt:toUtc(f.get('endsAt')),reason:f.get('reason') };else body={courtId,startsAt:toUtc(f.get('startsAt')),endsAt:toUtc(f.get('endsAt')),pricePerHour:Number(f.get('price')),reason:f.get('reason') };const r=await fetch(endpoints[action],{method:'POST',headers:await getHeaders(true),body:JSON.stringify(body) }),b=await responseJson(r);if(!r.ok)throw new Error(b.error||'Could not save court operation.');setToast(labels[action]+' saved.');onClose();onSaved().catch(()=>setToast('Saved, but availability could not refresh yet.')) }catch(error){setToast(error.message) }finally{setSaving(false) } }return <div className="court-action-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose() } }><form className="court-action-dialog" onSubmit={submit }><button type="button" className="court-action-close" onClick={onClose }>?</button><h2>{labels[action] }</h2><p>{court?.name||'All courts' } ? {date.month } {date.number }</p>{action==='hours'?<><input name="date" type="date" defaultValue={dateKey(date) } required/><label>Open<input name="openTime" type="time" defaultValue="09:00"/></label><label>Close<input name="closeTime" type="time" defaultValue="21:00"/></label><input name="note" placeholder="Event or holiday"/><label className="dialog-check"><input name="closed" type="checkbox"/> Venue closed</label></>:<><label>Starts<input name="startsAt" type="datetime-local" required/></label><label>Ends<input name="endsAt" type="datetime-local" required/></label>{action==='pricing'&&<input name="price" type="number" min="0" step="0.01" placeholder="Hourly rate" required/> }<input name="reason" placeholder={action==='block'?'Maintenance, event, or private use':'Reason' } required/></> }<div className="court-action-buttons"><button type="button" className="clear-selection" onClick={onClose }>Cancel</button><button className="reserve-selected" disabled={saving }>{saving?'Saving?':'Save' }</button></div></form></div> }
function AdminCalendarDialog({dialog,date,duration,courts,selectedTotal,players,searchPlayers,saving,getHeaders,timezone,availabilityBookings,availabilityMaintenance,onClose,onSubmit,setDialog }) {
  const booking=dialog.booking
  const [customer,setCustomer]=useState(null),[customerLoading,setCustomerLoading]=useState(dialog.type==='booking')
  const [bulkDetails,setBulkDetails]=useState([]),[bulkLoading,setBulkLoading]=useState(false),[bulkError,setBulkError]=useState('')
  const [paymentMethod,setPaymentMethod]=useState('CASH'),[paymentReference,setPaymentReference]=useState('Cash')
  const title=dialog.type==='booking'?'Manage booking':dialog.type==='maintenance'?'Court unavailable':dialog.type==='bulk-reschedule'?'Reschedule bookings':dialog.action==='DIRECT'?'Direct book':dialog.action==='HOLD'?'Place a hold':dialog.action==='BLOCK'?'Make unavailable':'Reserve selected slots'
  useEffect(()=>{if(dialog.type!=='booking')return;if(!booking?.id){setCustomer({error:'Booking ID is missing. Refresh availability and try again.' });setCustomerLoading(false);return }let live=true;setCustomer(null);setCustomerLoading(true);(async()=>{try{const response=await fetch(`/api/admin/bookings/${booking.id }/customer`,{headers:await getHeaders() }),body=await responseJson(response);if(!response.ok||!body)throw new Error(body?.error||`Booking details request failed (${response.status}).`);if(live){setCustomer(body);setDialog(current=>current?.booking?.id===booking.id?{...current,booking:{...current.booking,player_id:body.player_id,guest_name:body.guest_name,guest_phone:body.guest_phone,guest_email:body.guest_email,total_price:body.total_price,payment_status:body.payment_status } }:current) } }catch(error){if(live)setCustomer({error:error.message }) }finally{if(live)setCustomerLoading(false) } })();return()=>{live=false } },[dialog.type,booking?.id])
  const bulkBookingKey=(dialog.bookings||[]).map(item=>item.id).join(',')
  useEffect(()=>{if(dialog.type!=='bulk-reschedule')return;let live=true;setBulkDetails([]);setBulkError('');setBulkLoading(true);(async()=>{try{const details=await Promise.all(dialog.bookings.map(async item=>{const response=await fetch(`/api/admin/bookings/${item.id }/customer`,{headers:await getHeaders() }),body=await responseJson(response);if(!response.ok||!body)throw new Error(body?.error||"Booking details request failed ("+response.status+").");return {booking:item,customer:body } }));if(live)setBulkDetails(details) }catch(error){if(live)setBulkError(error.message) }finally{if(live)setBulkLoading(false) } })();return()=>{live=false } },[dialog.type,bulkBookingKey])
  const selectedPlayer=players.find(player=>player.id===dialog.playerId)
  const destination=dialog.selectedSlots?.length===1?dialog.selectedSlots[0]:null
  const destinationCourt=courts.find(court=>court.id===destination?.courtId)
  const destinationConflict=destination?rescheduleConflict(booking,destination,dialog.destinationDate,timezone,availabilityBookings,availabilityMaintenance):''
  const bulkConflict=dialog.type==='bulk-reschedule'?bulkRescheduleConflict(dialog.bookings||[],dialog.slots||[],dialog.destinationDate,timezone,availabilityBookings,availabilityMaintenance):''
  return <div className="court-action-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)onClose() } }><form className="court-action-dialog admin-calendar-dialog" onSubmit={onSubmit }>
    <button type="button" className="court-action-close" aria-label="Close" onClick={onClose }>?</button><h2>{title }</h2>
    {dialog.type==='booking'?<><p>{booking.courts?.name||'Court' } ? {booking.booking_date } ? {booking.start_time.slice(0,5) } ? {booking.status } ? {currency(booking.total_price) }</p><section className="booking-customer-details"><strong>Customer details</strong>{customerLoading?<span>Loading contact details…</span>:customer?.error?<span>{customer.error }</span>:<><span>{customer?.name||"Name not provided" }</span><span>{customer?.phone||"Phone not provided" }</span><span>{customer?.email||"Email not provided" }</span><small>{customer?.registered?"Registered player":"Walk-in customer" }</small></> }</section><div className="admin-calendar-actions"><button type="button" className={dialog.action==='CANCEL'?'active':'' } onClick={()=>setDialog({...dialog,action:'CANCEL' }) }>Make available</button><button type="button" className={dialog.action==='HOLD'?'active':'' } onClick={()=>setDialog({...dialog,action:'HOLD' }) }>Hold</button><button type="button" className={dialog.action==='RESCHEDULE'?'active':'' } onClick={()=>setDialog({...dialog,action:'RESCHEDULE' }) }>Move / reschedule</button></div>{dialog.action==='RESCHEDULE'&&<div className="reschedule-destination">{destination?<><strong>{destinationConflict?'This destination is occupied':'Move to' }</strong><span>{destinationCourt?.name||'Selected court' } - {date.month } {date.number } - {formatTime(destination.time) } - {booking.duration_hours } hr</span>{destinationConflict&&<small>{destinationConflict }</small> }</>:<><strong>Select a destination first</strong><span>Close this dialog, select exactly one court and time, then open this booking again.</span></> }</div> }{booking.payment_status==='CONFIRMED'&&<label>Payment decision<select name="paymentDecision" required defaultValue=""><option value="" disabled>Choose a decision</option><option value="KEEP_PAYMENT">Keep payment recorded</option><option value="REFUND_SEPARATELY">Record a refund separately</option></select></label> }<label>Staff note / reason<input name="reason" required minLength={3 } defaultValue="Admin schedule change"/></label></>:dialog.type==='bulk-reschedule'?<><p>Each booking will move to the matching selected court and time. Customer details and booking duration stay with the booking.</p>{bulkLoading&&<div className="bulk-reschedule-message">Loading booking details…</div> }{bulkError&&<div className="bulk-reschedule-message error">{bulkError }</div> }{bulkConflict&&!bulkLoading&&<div className="bulk-reschedule-message error">{bulkConflict }</div> }{bulkDetails.map(({booking:item,customer },index)=>{const slot=dialog.slots[index],sourceCourt=courts.find(court=>court.id===item.court_id),targetCourt=courts.find(court=>court.id===slot.courtId);return <article className="bulk-reschedule-row" key={item.id }><div><strong>{customer.name||'Customer' }</strong><small>{customer.phone||'Phone not provided' } - {customer.email||'Email not provided' }</small><span>{sourceCourt?.name||'Court' } - {formatTime(item.start_time.slice(0,5)) } → {targetCourt?.name||'Court' } - {slot.date||dialog.destinationDate } ? {formatTime(slot.time) } - {item.duration_hours } hr</span></div><input type="hidden" name={`playerId-${item.id }` } value={customer.player_id||'' }/><input type="hidden" name={`guestName-${item.id }` } value={customer.guest_name||'' }/><input type="hidden" name={`paymentStatus-${item.id }` } value={customer.payment_status||'' }/>{customer.payment_status==='CONFIRMED'&&<label>Payment decision<select name={`paymentDecision-${item.id }` } required defaultValue=""><option value="" disabled>Choose a decision</option><option value="KEEP_PAYMENT">Keep payment recorded</option><option value="REFUND_SEPARATELY">Record a refund separately</option></select></label> }</article> }) }<label>Staff note / reason<input name="reason" required minLength={3 } defaultValue="Admin bulk reschedule"/></label></>:dialog.type==='maintenance'?<><p>{dialog.block.courts?.name||'All courts' } ? {new Date(dialog.block.starts_at).toLocaleString() } ? {new Date(dialog.block.ends_at).toLocaleString() }</p><p>{dialog.block.reason }</p><button type="submit" className="reserve-selected">Make available</button></>:<><p>{dialog.slots?.length||0 } selected slot(s) ? {date.month } {date.number } ? {duration } hr each</p>{dialog.action!=='BLOCK'&&<><label>Find player or enter a walk-in name<input value={dialog.guestName||'' } onChange={e=>{setDialog({...dialog,playerId:'',guestName:e.target.value });searchPlayers(e.target.value) } } minLength={2 } required={!dialog.playerId } placeholder="Search registered players or type a name"/><input type="hidden" name="playerId" value={dialog.playerId||'' }/><input type="hidden" name="guestName" value={dialog.playerId?'':dialog.guestName||'' }/></label><div className="admin-player-results">{dialog.guestName?.trim().length>=2&&players.map(player=><button type="button" className={dialog.playerId===player.id?'active':'' } key={player.id } onClick={()=>setDialog({...dialog,playerId:player.id,guestName:player.full_name }) }>{player.full_name } ? Registered</button>) }</div>{selectedPlayer&&<div className="admin-selected-customer"><strong>Registered player</strong><span>{selectedPlayer.phone||"Phone not provided" }</span><span>{selectedPlayer.email||"Email not available" }</span></div> }{dialog.guestName?.trim().length>=2&&!dialog.playerId&&!players.length&&<small className="admin-walkin-hint">No registered match. This booking will be saved as a walk-in customer.</small> }{['DIRECT','RESERVE'].includes(dialog.action)&&!dialog.playerId&&<><label>Phone<input name="guestPhone" type="tel" minLength={7 } maxLength={30 } autoComplete="tel" required placeholder="Customer phone number"/></label><label>Email<input name="guestEmail" type="email" maxLength={254 } autoComplete="email" required placeholder="Customer email address"/></label></> }</> }{dialog.action==='DIRECT'&&<><label>Payment method<select name="method" value={paymentMethod } onChange={e=>{const value=e.target.value;setPaymentMethod(value);setPaymentReference(value==='CASH'?'Cash':'') } }><option value="CASH">Cash</option><option value="BANK_TRANSFER">Bank transfer</option><option value="OTHER">Other</option></select></label><label>Payment reference<input name="reference" value={paymentReference } onChange={e=>setPaymentReference(e.target.value) } required placeholder={paymentMethod==='CASH'?'Cash':'Receipt or transfer reference' }/></label>{paymentMethod==='BANK_TRANSFER'&&<label>Bank transfer receipt photo<input name="receipt" type="file" accept="image/jpeg,image/png,image/webp" required/><small>JPG, PNG, or WebP ? up to 5 MB ? visible to admins only</small></label> }<p className="admin-payment-total">Estimated total {currency(selectedTotal) }. The server calculated amount will be recorded as a staff-confirmed payment.</p></> }<label>Staff note / reason<input name="reason" required minLength={3 } defaultValue={dialog.action==='BLOCK'?'Schedule block':'Admin calendar action' }/></label></> }
    {dialog.type!=='maintenance'&&<div className="court-action-buttons"><button type="button" className="clear-selection" onClick={onClose }>Cancel</button><button className="reserve-selected" disabled={saving||(dialog.type==='booking'&&(customerLoading||!customer||!!customer.error||(dialog.action==='RESCHEDULE'&&(!destination||!!destinationConflict))))||(dialog.type==='bulk-reschedule'&&(bulkLoading||!!bulkError||!!bulkConflict||bulkDetails.length!==(dialog.bookings||[]).length)) }>{saving?'Saving…':dialog.type==='booking'?'Apply change':title }</button></div> }
  </form></div>
 }
function dateKey(day) { const year = day.year || new Date().getFullYear(); const month = new Date(`${day.month } 1, ${year }`).getMonth() + 1; return `${year }-${String(month).padStart(2, '0') }-${String(day.number).padStart(2, '0') }`  }
function rescheduleConflict(booking,slot,date,timezone,bookings,maintenance) {
  if(!booking||!slot||!date)return ''
  const start=localSlotStart(date,slot.time,timezone||'Asia/Manila').getTime(),end=start+Number(booking.duration_hours)*3600000
  const occupied=bookings.some(item=>item.id!==booking.id&&item.court_id===slot.courtId&&item.booking_date===date&&(item.status==='CONFIRMED'||(item.status==='HOLD'&&item.hold_expires_at&&new Date(item.hold_expires_at).getTime()>Date.now()))&&start<localSlotStart(item.booking_date,item.start_time.slice(0,5),timezone||'Asia/Manila').getTime()+Number(item.duration_hours)*3600000&&localSlotStart(item.booking_date,item.start_time.slice(0,5),timezone||'Asia/Manila').getTime()<end)
  if(occupied)return 'That court already has an active booking during the selected time.'
  if(maintenance.some(block=>(block.court_id===null||block.court_id===slot.courtId)&&start<new Date(block.ends_at).getTime()&&new Date(block.starts_at).getTime()<end))return 'That court is unavailable during the selected time.'
  return ''
 }
function bulkRescheduleConflict(bookings,slots,date,timezone,availabilityBookings,maintenance) {
  if(!bookings.length||bookings.length!==slots.length)return 'Select exactly one open destination slot for each booking.'
  for(let index=0;index<bookings.length;index++) {
    const slot=slots[index],destinationDate=slot.date||date,conflict=rescheduleConflict(bookings[index],slot,destinationDate,timezone,slot.bookings||availabilityBookings,slot.maintenance||maintenance)
    if(conflict)return conflict
    const start=localSlotStart(destinationDate,slot.time,timezone||'Asia/Manila').getTime(),end=start+Number(bookings[index].duration_hours)*3600000
    for(let otherIndex=0;otherIndex<index;otherIndex++) {
      if(slots[otherIndex].courtId!==slots[index].courtId||(slots[otherIndex].date||date)!==destinationDate)continue
      const otherStart=localSlotStart(destinationDate,slots[otherIndex].time,timezone||'Asia/Manila').getTime(),otherEnd=otherStart+Number(bookings[otherIndex].duration_hours)*3600000
      if(start<otherEnd&&otherStart<end)return 'The selected destination times overlap on the same court.'
     }
   }
  return ''
 }

function BookingCard({ booking, onPay, onCancel, processing  }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer)  }, [])
  const remaining = booking.status === 'HOLD' && booking.holdExpiresAt ? Math.max(0, Math.ceil((new Date(booking.holdExpiresAt).getTime() - now) / 1000)) : 0
  const mins = String(Math.floor(remaining / 60)).padStart(2, '0'), secs = String(remaining % 60).padStart(2, '0')
  const courtName = booking.courts?.name || 'Court'
  return <article className="booking-card"><div className="booking-card-icon"><CalendarDays size={17 }/></div><div className="booking-card-details"><div className="booking-card-title"><strong>{courtName }</strong><span className={`status-chip ${booking.status.toLowerCase() }` }>{booking.status === 'HOLD' ? 'PAYMENT HOLD' : booking.status }</span></div><span>{booking.date }  {formatTime(booking.time) }  {booking.duration || 1 } hr</span><span>{booking.amount ? currency(booking.amount) : '' }{booking.receipt ? `  Receipt ${booking.receipt }` : '' }</span>{booking.status === 'HOLD' && <div className="hold-countdown"><Clock3 size={13 }/><span>Time remaining</span><strong>{mins }:{secs }</strong></div> }{booking.paymentStatus === 'REVIEW_REQUIRED' && <div className="late-payment-notice">The hold ended and your booking was cancelled. Save your receipt and contact support to request a review.</div> }</div>{booking.status === 'HOLD' ? <button className="small-action" disabled={remaining <= 0 || processing } onClick={() => onPay(booking) }><CreditCard size={14 }/> Pay now</button> : booking.status === 'CONFIRMED' && <button className="small-action secondary-action" onClick={() => onCancel(booking) }>Request cancellation</button> }</article>
 }

 function BookingsPage({ bookings, setPanel, cancelRequest, startPayment, processing  }) {
  const holds = bookings.filter(booking => booking.status === 'HOLD')
  const confirmed = bookings.filter(booking => booking.status === 'CONFIRMED')
   const upcomingContent = bookings.length ? (
     <div className="booking-card-list">
       {holds.length > 0 && <HoldPaymentGroup bookings={holds} onPay={startPayment} processing={processing}/>}
       {confirmed.map(booking => <BookingCard key={booking.id} booking={booking} processing={processing} onPay={startPayment} onCancel={cancelRequest}/>)}
     </div>
   ) : <EmptyState icon={<CalendarDays size={22}/>} title="No upcoming bookings." copy="Your next great game is just a few clicks away." action={<button className="checkout-button empty-cta" onClick={() => setPanel('booking')}>Find a court <ArrowRight size={15}/></button>}/>
   return <>
     <PageHeading eyebrow="YOUR TIME ON COURT" title="My bookings." description="Everything you need for game day, all in one place." action={<button className="outline-button" onClick={() => setPanel('booking')}><Plus size={15}/> Book a court</button>}/>
     {upcomingContent}
   </>
 }

function HoldPaymentGroup({ bookings, onPay, processing  }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer)  }, [])
  const earliestExpiry = Math.min(...bookings.map(booking => new Date(booking.holdExpiresAt).getTime()))
  const remaining = Math.max(0, Math.ceil((earliestExpiry - now) / 1000))
  const mins = String(Math.floor(remaining / 60)).padStart(2, '0'), secs = String(remaining % 60).padStart(2, '0')
  const total = bookings.reduce((sum, booking) => sum + Number(booking.amount || 0), 0)
  return <article className="booking-card hold-payment-group">
    <div className="booking-card-icon"><CreditCard size={19 }/></div>
    <div className="booking-card-details">
      <div className="hold-group-heading"><div><div className="booking-card-title"><strong>Payment summary</strong><span className="status-chip hold">{bookings.length } ACTIVE HOLD{bookings.length === 1 ? '' : 'S' }</span></div><span>Pay for these court bookings together.</span></div></div>
      <div className="hold-payment-lines">{bookings.map(booking => <div className="hold-payment-line" key={booking.id }><span><strong>{booking.courts?.name || 'Court' }</strong><small>{booking.date }  {formatTime(booking.time) }  {booking.duration || 1 } hr</small></span><strong>{currency(booking.amount) }</strong></div>) }</div>
      <div className="hold-payment-total"><span>Total due</span><strong>{currency(total) }</strong></div>
      <div className="hold-countdown"><Clock3 size={14 }/><span>Complete payment before the earliest hold expires</span><strong>{mins }:{secs }</strong></div>
    </div>
    <button className="small-action pay-all-action" disabled={remaining <= 0 || processing } onClick={() => onPay(bookings) }><CreditCard size={15 }/>{processing ? 'Preparing' : 'Pay all' }<strong>{currency(total) }</strong></button>
  </article>
 }
function CancelledPage({ bookings, setPanel  }) { return <><PageHeading eyebrow="BOOKING HISTORY" title="Cancelled bookings." description="Cancelled reservations and late payment updates are saved here." action={<button className="outline-button" onClick={() => setPanel('booking') }><Plus size={15 }/> Book a court</button> }/>{bookings.length ? <div className="booking-card-list">{bookings.map(booking => <BookingCard key={booking.id } booking={booking } onPay={() => { } } onCancel={() => { } }/>) }</div> : <EmptyState icon={<CheckCircle2 size={22 }/> } title="No cancelled bookings." copy="Youre all set. If a hold ends, its status and payment review instructions will appear here." action={null }/> }</>  }

function SupportPage({ user, setToast  }) { const [message, setMessage] = useState(''); const [sending, setSending] = useState(false); const [email, setEmail] = useState(user?.email || ''); async function submit(event) { event.preventDefault(); if (!user) { setToast('Sign in so our team can reply using your verified contact details.'); return  }; setSending(true); try { const session = (await supabase.auth.getSession()).data.session; if (!session) throw new Error('Your sign-in has expired. Please sign in again.'); const response = await fetch('/api/support-messages', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token }`  }, body: JSON.stringify({ message  })  }); const body = await responseJson(response); if (!response.ok) throw new Error(body.error || 'Your message could not be sent.'); setMessage(''); setToast('Your support message has been sent.')  } catch (error) { setToast(error.message || 'Could not send your message. Check your connection and try again.')  } finally { setSending(false)  }  }; return <><PageHeading eyebrow="WERE HERE TO HELP" title="Good games, good support." description="Questions about a booking, payment, cancellation, or a late receipt? Send our team a message."/><div className="support-grid"><div className="support-card"><div className="support-card-icon"><HelpCircle size={18 }/></div><div className="eyebrow muted-eyebrow">PLAYER SUPPORT</div><h3>Weve got your back.</h3><p>If a payment arrived after your five-minute hold, save your receipt and send us the receipt reference. Staff can review it and apply it to another open booking or arrange a refund.</p><div className="support-contact"><span>REPLY TO</span><strong>{user?.email || email || 'Your verified email' }</strong></div></div><form className="support-form card-panel" onSubmit={submit }><div className="booking-label">SEND A MESSAGE</div><label>Contact email<input type="email" value={email } onChange={event => setEmail(event.target.value) } placeholder="you@example.com" required disabled={!!user?.email }/></label><label>How can we help?<textarea value={message } onChange={event => setMessage(event.target.value) } placeholder="Tell us what happened, and include your booking or receipt reference if you have it." required minLength={8 } rows={6 }/></label><button className="checkout-button" disabled={sending }>{sending ? 'Sending' : <>Send to support <ArrowRight size={15 }/></> }</button></form></div><div className="support-faq-grid"><div className="faq-card"><Clock3 size={16 }/><strong>Hold expired?</strong><p>Your booking is cancelled and the court may be rebooked. Save your receipt and contact our staff.</p></div><div className="faq-card"><CreditCard size={16 }/><strong>Need to change a booking?</strong><p>Send a cancellation or rescheduling request. Staff will review it and leave a note with their decision.</p></div><div className="faq-card"><ShieldCheck size={16 }/><strong>Payment security</strong><p>Payments are confirmed by a provider notification, not a browser success message alone.</p></div></div></>  }

export function StaffPage({ section = 'dashboard', setSection = () => { }, getHeaders, setToast  }) {
  const [tab, setTab] = useState('requests'); const [rows, setRows] = useState({ bookings: [], requests: [], payments: [], support: []  }); const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(''); const [dashboard,setDashboard]=useState(null); const [adminData,setAdminData]=useState({bookings:[],courts:[],players:[],payments:[],adjustments:[],audit:[] }); const [date,setDate]=useState(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Manila' })); const [filter,setFilter]=useState('ALL'); const [courtFilter,setCourtFilter]=useState('ALL'); const [range,setRange]=useState('month'); const [bookingEdit,setBookingEdit]=useState(null); const [bookingForm,setBookingForm]=useState({ }); const [playerSearch,setPlayerSearch]=useState(''); const [players,setPlayers]=useState([]); const [messageFilter,setMessageFilter]=useState('ALL')
  const previousSectionRef=useRef(section)
  const [reportRefreshVersion,setReportRefreshVersion]=useState(0)
  async function load() { setLoading(true); try { const headers = await getHeaders(); const paths = ['bookings', 'requests', 'payments', 'support-messages']; const responses = await Promise.all(paths.map(path => fetch(`/api/staff/${path }`, { headers  }))); const bodies = await Promise.all(responses.map(response => responseJson(response))); const failed = responses.findIndex(response => !response.ok); if (failed >= 0) throw new Error(bodies[failed]?.error || 'Staff data could not be loaded.'); setRows({ bookings: bodies[0], requests: bodies[1], payments: bodies[2], support: bodies[3]  })  } catch (error) { setToast(error.message || 'Staff data could not be loaded.')  } finally { setLoading(false)  }  }
  useEffect(() => { load()  }, [])
  useEffect(()=>{setTab('requests') },[section])
  async function adminFetch(path,options={ }) { const response=await fetch(path,{...options,headers:await getHeaders(!!options.body) });const body=await responseJson(response);if(!response.ok)throw new Error(body.error||'Request failed.');return body  }
  async function loadAdmin() { setLoading(true);try {const today=date;let from=today,to=today;if(section==='bookings'&&range!=='day'){const selected=new Date(`${today}T12:00:00`);if(range==='month'){const first=new Date(selected.getFullYear(),selected.getMonth(),1,12);const gridStart=new Date(first);gridStart.setDate(first.getDate()-first.getDay());const gridEnd=new Date(gridStart);gridEnd.setDate(gridStart.getDate()+41);from=gridStart.toLocaleDateString('en-CA');to=gridEnd.toLocaleDateString('en-CA')}else{const start=new Date(selected);start.setDate(start.getDate()-(range==='week'?start.getDay():0));const end=new Date(start);end.setDate(start.getDate()+(range==='week'?6:0));from=start.toLocaleDateString('en-CA');to=end.toLocaleDateString('en-CA')}}const params=new URLSearchParams({from,to});if(filter!=='ALL')params.set('status',filter);if(courtFilter!=='ALL')params.set('courtId',courtFilter);const tasks=[adminFetch(`/api/admin/bookings?${params}`),adminFetch('/api/admin/courts'),adminFetch('/api/admin/players?search=ab'),adminFetch('/api/admin/transactions'),adminFetch('/api/admin/adjustments'),adminFetch('/api/admin/audit')];if(section==='dashboard')tasks.push(adminFetch(`/api/admin/dashboard?date=${today}`));const all=await Promise.all(tasks);setAdminData({bookings:all[0],courts:all[1],players:all[2],payments:all[3],adjustments:all[4],audit:all[5]});if(section==='dashboard')setDashboard(all[6])}catch(error){setToast(error.message)}finally{setLoading(false)}}
  useEffect(()=>{
    const enteringBookings=section==='bookings'&&previousSectionRef.current!=='bookings'
    previousSectionRef.current=section
    if(enteringBookings&&range!=='month'){setRange('month');return}
    loadAdmin()
  },[section,date,filter,courtFilter,range])
  async function review(request, decision) { const note = window.prompt(`Add a note for the player (${decision.toLowerCase() }):`); if (!note || note.trim().length < 2) return; setBusy(request.id); try { const response = await fetch(`/api/staff/requests/${request.id }`, { method: 'PATCH', headers: await getHeaders(true), body: JSON.stringify({ decision, staffNote: note.trim()  })  }); const body = await responseJson(response); if (!response.ok) throw new Error(body.error || 'Request could not be updated.'); setToast(`Request ${decision.toLowerCase() }.`); await load()  } catch (error) { setToast(error.message)  } finally { setBusy('')  }  }
  const dashboardView=section==='dashboard'; const sectionTitles={dashboard:'Today at a glance.',bookings:'Bookings & calendar.',transactions:'Transactions & payment review.',reports:'Money summary.',customers:'Customer management.',requests:'Requests & support.' }; const sectionDescriptions={dashboard:'Live court operations, payments, and items that need attention.',bookings:'Search and manage reservations across the schedule.',transactions:'Review gateway payments and record staff payments or refunds.',reports:"Today's bookings, court rent, and payments received. Choose a week, month, or custom date range.",requests:'Respond to player requests and support messages.' };
   return <>{section!=='customers'&&<PageHeading eyebrow="OPERATIONS" title={sectionTitles[section]||sectionTitles.requests } description={sectionDescriptions[section]||sectionDescriptions.requests } action={<button className="outline-button" disabled={loading } onClick={dashboardView?load:section==='reports'?()=>setReportRefreshVersion(version=>version+1):()=>loadAdmin() }>Refresh <ArrowDown size={14 }/></button> } /> }{loading?<div className="feature-empty">Loading operations</div>:dashboardView?<DashboardView data={dashboard } navigate={setSection }/>:section==='bookings'?<BookingsAdmin data={adminData } date={date } setDate={setDate } filter={filter } setFilter={setFilter } courtFilter={courtFilter } setCourtFilter={setCourtFilter } range={range } setRange={setRange } setToast={setToast } adminFetch={adminFetch } editing={bookingEdit } setEditing={setBookingEdit } form={bookingForm } setForm={setBookingForm } query={playerSearch } setQuery={setPlayerSearch } players={players } setPlayers={setPlayers }/>:section==='transactions'?<TransactionsAdmin data={adminData } adminFetch={adminFetch } setToast={setToast }/>:section==='reports'?<ReportsPage getHeaders={getHeaders } setToast={setToast } refreshVersion={reportRefreshVersion }/>:section==='customers'?<CustomersPage getHeaders={getHeaders } setToast={setToast }/>:<div className="operations-list"><div className="page-tabs">{[['requests','Requests'],['bookings','Bookings'],['payments','Payments'],['support','Support']].map(([key,label])=><button className={tab===key?'active':'' } key={key } onClick={()=>setTab(key) }>{label }<span>{rows[key].length }</span></button>) }</div>{tab==='requests'?rows.requests.map(item=><article className="operation-card" key={item.id }><div><strong>{item.type?.replaceAll('_',' ') }  {item.profiles?.full_name||'Player' }</strong><span>{item.message }</span><small>{item.bookings?.booking_date }  {item.status }</small></div>{['PENDING','OPEN'].includes(item.status)&&<aside><button className="small-action" onClick={()=>review(item,'APPROVED') }>Approve</button><button className="small-action secondary-action" onClick={()=>review(item,'REJECTED') }>Decline</button></aside> }</article>):tab==='support'?rows.support.filter(item=>messageFilter==='ALL'||item.status===messageFilter).map(item=><article className="operation-card" key={item.id }><div><strong>{item.profiles?.full_name||item.contact_email||'Player' }  {item.status }</strong><span>{item.message }</span><small>{new Date(item.created_at).toLocaleString() } ? {Math.floor((Date.now()-new Date(item.created_at).getTime())/3600000) }h old</small></div><select value={item.status } onChange={async e=>{const staffNote=window.prompt('Required staff note');if(!staffNote)return;try{await adminFetch(`/api/staff/support-messages/${item.id }`,{method:'PATCH',body:JSON.stringify({status:e.target.value,staffNote }) });await load() }catch(error){setToast(error.message) } } }><option>OPEN</option><option>IN_PROGRESS</option><option>RESOLVED</option></select><button className="small-action" onClick={async()=>{const note=window.prompt('Staff response / note');if(note){await adminFetch(`/api/staff/support-messages/${item.id }`,{method:'PATCH',body:JSON.stringify({status:'RESOLVED',staffNote:note }) });await load();setToast('Support message updated.') } } }>Mark reviewed</button></article>):tab==='bookings'?rows.bookings.map(item=><article className="operation-card" key={item.id }><div><strong>{item.courts?.name }  {item.profiles?.full_name }</strong><small>{item.booking_date }  {item.status }</small></div></article>):rows.payments.map(item=><article className="operation-card" key={item.id }><div><strong>{item.bookings?.courts?.name }  {item.status }</strong><small>{currency(item.amount) }  {item.provider }</small></div></article>) }</div> }</>
 }

function AdminPage({ getHeaders, setToast  }) {
  const [data, setData] = useState({ settings: null, courts: [], staff: [], revenue: [], provider: null  }); const [loading, setLoading] = useState(true); const [saving, setSaving] = useState('')
  async function load() { setLoading(true); try { const headers = await getHeaders(); const keys=['settings','courts','staff','revenue','payment-provider-status']; const responses=await Promise.all(keys.map(key=>fetch(`/api/admin/${key }`,{headers }))); const bodies=await Promise.all(responses.map(response=>responseJson(response))); const failed=responses.findIndex(response=>!response.ok); if(failed>=0) throw new Error(bodies[failed]?.error||'Venue settings could not be loaded.'); setData({settings:bodies[0],courts:bodies[1],staff:bodies[2],revenue:bodies[3],provider:bodies[4] })  } catch(error) { setToast(error.message||'Venue settings could not be loaded.')  } finally { setLoading(false)  }  }
  useEffect(() => { load()  }, [])
  async function update(path, payload, key, message) { setSaving(key); try { const response=await fetch(path,{method:'PATCH',headers:await getHeaders(true),body:JSON.stringify(payload) }); const body=await responseJson(response); if(!response.ok) throw new Error(body.error||'Changes could not be saved.'); setToast(message); await load()  } catch(error) { setToast(error.message)  } finally { setSaving('')  }  }
  if(loading && !data.settings) return <><PageHeading eyebrow="VENUE ADMIN" title="Venue settings." description="Manage court details and staff access."/><div className="feature-empty">Loading venue settings</div></>
  const settings=data.settings
  return <><PageHeading eyebrow="VENUE ADMIN" title="Venue settings." description="Manage court details and staff access." action={<button className="outline-button" disabled={loading } onClick={load }>Refresh <ArrowDown size={14 }/></button> }/><section className="admin-section"><h2>Venue settings</h2>{settings&&<form className="admin-settings" onSubmit={event=>{event.preventDefault();const f=new FormData(event.currentTarget);update('/api/admin/settings',{venueName:f.get('venueName'),timezone:f.get('timezone'),currencyCode:f.get('currencyCode'),contactEmail:f.get('contactEmail')||null,contactPhone:f.get('contactPhone')||null,advanceBookingDays:Number(f.get('advanceBookingDays')),holdMinutes:Number(f.get('holdMinutes')),cancellationHours:Number(f.get('cancellationHours')),reminderHours:Number(f.get('reminderHours')),reminderEnabled:f.get('reminderEnabled')==='on' },'settings','Venue settings saved.') } }><label>Venue<input name="venueName" defaultValue={settings.venue_name }/></label><label>Timezone<input name="timezone" defaultValue={settings.timezone }/></label><label>Currency<input name="currencyCode" maxLength="3" defaultValue={settings.currency_code }/></label><label>Contact email<input type="email" name="contactEmail" defaultValue={settings.contact_email||'' }/></label><label>Contact phone<input name="contactPhone" defaultValue={settings.contact_phone||'' }/></label><label>Booking window (days)<input name="advanceBookingDays" type="number" min="1" max="365" defaultValue={settings.advance_booking_days }/></label><label>Hold duration (minutes)<input name="holdMinutes" type="number" min="1" max="15" defaultValue={settings.hold_minutes }/></label><label>Cancellation notice (hours)<input name="cancellationHours" type="number" min="0" max="720" defaultValue={settings.cancellation_hours }/></label><label>Reminder lead time (hours)<input name="reminderHours" type="number" min="0" max="168" defaultValue={settings.reminder_hours }/></label><label className="checkbox-label"><input type="checkbox" name="reminderEnabled" defaultChecked={settings.reminder_enabled }/> Enable reminders</label><button className="checkout-button" disabled={saving==='settings' }>Save settings</button></form> }</section>
<section className="admin-section"><h2>Payment provider</h2><div className="operation-card"><strong>{data.provider?.provider||'PayMongo' } - {data.provider?.mode||'test' } mode</strong><span>{data.provider?.configured?'Credentials and webhook configured':'Payment credentials or webhook missing' }</span><small>Secret keys are stored on the server only.</small></div></section><section className="admin-section"><h2>Courts</h2><div className="operations-list">{data.courts.map(court=><CourtAdminRow key={court.id } court={court } saving={saving===court.id } onSave={payload=>update(`/api/admin/courts/${court.id }`,payload,court.id,`${court.name } updated.`) }/>) }</div></section><section className="admin-section"><h2>Staff access</h2><div className="operations-list">{data.staff.map(person=><article className="operation-card" key={person.id }><div><strong>{person.full_name||'Team member' }</strong><small>Added {new Date(person.created_at).toLocaleDateString() }</small></div><select value={person.role } disabled={saving===person.id } onChange={event=>update(`/api/admin/staff/${person.id }`,{role:event.target.value },person.id,'Staff role updated.') }><option>STAFF</option><option>ADMIN</option><option>PLAYER</option></select></article>) }</div></section><section className="admin-section"><h2>Confirmed payments</h2><div className="revenue-total">{currency(data.revenue.reduce((sum,item)=>sum+Number(item.amount),0)) } <span>from {data.revenue.length } confirmed payments</span></div></section></>
 }
function CourtAdminRow({court,saving,onSave }) { const [name,setName]=useState(court.name); const [rate,setRate]=useState(court.price_per_hour); const [active,setActive]=useState(court.active); return <form className="operation-card court-admin-row" onSubmit={event=>{event.preventDefault();onSave({name,pricePerHour:Number(rate),active }) } }><label>Court<input value={name } onChange={event=>setName(event.target.value) } required minLength={2 }/></label><label>Rate per hour<input type="number" min="1" step="1" value={rate } onChange={event=>setRate(event.target.value) } required/></label><label className="checkbox-label"><input type="checkbox" checked={active } onChange={event=>setActive(event.target.checked) }/> Active for booking</label><button className="small-action" disabled={saving }>{saving?'Saving':'Save' }</button></form>  }

function DashboardView({data,navigate}) {
  if(!data)return <div className="operation-card dashboard-empty"><strong>Dashboard data is unavailable</strong><span>Refresh the page in a moment. If this continues, check the server connection.</span></div>
  const alerts=[...(data.expiringHolds||[]).map(booking=>[`Hold expiring · ${booking.courts?.name||'Court'}`,`${booking.player?.full_name||'Player'} · ${booking.start_time?.slice(0,5)}`,'bookings']),...(data.conflicts||[]).map(booking=>[`Schedule conflict · ${booking.courts?.name||'Court'}`,booking.player?.full_name||'Review overlapping booking','bookings']),...(data.maintenance||[]).map(block=>[`Maintenance · ${block.courts?.name||'All courts'}`,`${block.reason} · ${new Date(block.starts_at).toLocaleString('en-PH',{timeZone:'Asia/Manila'})}`,'bookings']),...(data.paymentsToReview?[['Payments need review',`${data.paymentsToReview} payment(s) require attention`,'transactions']]:[]),...(data.pendingRequests?[['Player requests',`${data.pendingRequests} request(s) waiting`,'requests']]:[]),...(data.openSupport?[['Support messages',`${data.openSupport} open conversation(s)`,'requests']]:[])]
  return <div className="dashboard-home"><div className="dashboard-summary"><div><span>TODAY AT THE COURTS</span><strong>{new Date(`${data.date}T12:00:00`).toLocaleDateString('en-PH',{weekday:'long',month:'long',day:'numeric',year:'numeric'})}</strong><small>{data.closed?'Venue is closed today':data.openHours?`Open ${data.openHours.open_time?.slice(0,5)}–${data.openHours.close_time?.slice(0,5)}`:'Venue hours unavailable'}</small></div><span className="dashboard-live"><i/> Live schedule</span></div><div className="admin-metrics">{[['Bookings today',data.bookingsToday],['Court occupancy',`${data.occupancy}%`],['Holds',data.activeHolds],['Confirmed payments',currency(data.confirmedRevenue)]].map(([label,value])=><article key={label}><span>{label}</span><strong>{value}</strong></article>)}</div><section className="admin-section dashboard-courts"><div className="dashboard-section-heading"><h2>Today by court</h2><button className="small-action" onClick={()=>navigate('bookings')}>Open court calendar</button></div>{data.courts?.length?<div className="dashboard-court-grid">{data.courts.map(court=><article className="dashboard-court-card" key={court.id}><div className="dashboard-court-title"><strong>{court.name}</strong><span>{court.confirmedBookings?`${court.confirmedBookings} confirmed`:'No confirmed bookings'}</span></div><div className="dashboard-court-stats"><span><strong>{court.bookedHours}h</strong> booked</span><span><strong>{court.holds}</strong> holds</span><span><strong>{currency(court.revenue)}</strong> paid</span></div>{court.nextBooking?<small>Next: {court.nextBooking.start_time.slice(0,5)} · {court.nextBooking.profiles?.full_name||court.nextBooking.guest_name||'Walk-in'}</small>:<small>No upcoming booking today</small>}<button className="small-action secondary-action" onClick={()=>navigate('bookings')}>Manage court</button></article>)}</div>:<div className="dashboard-all-clear"><span><strong>No active courts found</strong><small>Enable a court in Venue settings to show it here.</small></span></div>}</section><div className="admin-dashboard-columns"><section className="admin-section dashboard-panel"><h2>Needs attention <span>{alerts.length}</span></h2>{alerts.length?alerts.map(([title,copy,section],index)=><button className="admin-alert" key={index} onClick={()=>navigate(section)}><span><strong>{title}</strong><small>{copy}</small></span><ArrowRight size={15}/></button>):<div className="dashboard-all-clear"><CheckCircle2 size={19}/><span><strong>All caught up</strong><small>No urgent court or payment issues right now.</small></span></div>}</section><section className="admin-section dashboard-panel"><h2>Quick actions</h2><div className="admin-shortcuts"><button className="small-action" onClick={()=>navigate('bookings')}><Plus size={14}/> Add a booking</button><button className="small-action" onClick={()=>navigate('transactions')}><CreditCard size={14}/> Review payments</button><button className="small-action" onClick={()=>navigate('bookings')}><CalendarDays size={14}/> Open calendar</button></div></section></div></div>
}
function BookingsAdmin({data,date,setDate,filter,setFilter,courtFilter,setCourtFilter,range,setRange,setToast,adminFetch,editing,setEditing,form,setForm,query,setQuery,players,setPlayers}) {
  const [now,setNow]=useState(()=>new Date())
  const playerSearchRequest=useRef(0),calendarScrollRef=useRef(null),autoScrolledDateRef=useRef('')
  useEffect(()=>{
    let interval
    const timer=window.setTimeout(()=>{
      setNow(new Date())
      interval=window.setInterval(()=>setNow(new Date()),60_000)
    },60_000-Date.now()%60_000)
    return()=>{window.clearTimeout(timer);window.clearInterval(interval)}
  },[])
  async function searchBookingPlayers(value) {
    const request=++playerSearchRequest.current
    const search=value.trim()
    if(search.length<2){setPlayers([]);return}
    try {
      const result=await adminFetch(`/api/admin/players?search=${encodeURIComponent(search)}`)
      if(request===playerSearchRequest.current)setPlayers(result)
    } catch(error) {
      if(request===playerSearchRequest.current)setToast(error.message||'Player search failed.')
    }
  }
  const today=now.toLocaleDateString('en-CA',{timeZone:'Asia/Manila'})
  const liveClock=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true}).format(now)
  const isPast=day=>day<today
  const openForm=(booking=null)=>{
    setEditing(booking||'new')
    setForm(booking?{playerId:booking.player_id,courtId:booking.court_id,date:booking.booking_date,startTime:booking.start_time?.slice(0,5),durationHours:booking.duration_hours,reason:'Staff schedule adjustment'}:{playerId:'',courtId:data.courts[0]?.id,date,startTime:'09:00',durationHours:1,reason:'Staff booking'})
  }
  async function save(event) {
    event.preventDefault()
    try {
      const isNew=editing==='new'
      if(!isNew&&form.action==='CANCEL'&&editing.payment_status==='CONFIRMED'&&!window.confirm('This booking has a confirmed payment. Continue with cancellation?'))return
      const saved=await adminFetch('/api/admin/bookings',{method:'POST',body:JSON.stringify({action:isNew?'CREATE':form.action||'RESCHEDULE',bookingId:isNew?null:editing.id,...(form.action==='CANCEL'?{}:{playerId:form.playerId,courtId:form.courtId,date:form.date,startTime:form.startTime,durationHours:Number(form.durationHours)}),reason:form.reason,acknowledgePaidChange:!isNew&&editing.payment_status==='CONFIRMED'})})
      setEditing(null)
      setToast(saved.emailStatus==='failed'?'Booking saved, but its confirmation email failed: '+saved.emailError:'Booking saved.')
      setDate(form.date||date)
    } catch(error) {
      setToast(error.message)
    }
  }
  const rows=data.bookings.filter(booking=>`${booking.profiles?.full_name||booking.guest_name||''} ${booking.courts?.name||''} ${booking.booking_date} ${booking.status}`.toLowerCase().includes(query.toLowerCase()))
  const customerColors=useMemo(()=>calendarOwnerColors(data.bookings),[data.bookings])
  const selectedDate=new Date(`${date}T12:00:00`)
  const monthStart=new Date(selectedDate.getFullYear(),selectedDate.getMonth(),1,12)
  const calendarStart=new Date(monthStart)
  calendarStart.setDate(calendarStart.getDate()-calendarStart.getDay())
  const monthDays=Array.from({length:42},(_,index)=>{const day=new Date(calendarStart);day.setDate(day.getDate()+index);return day.toLocaleDateString('en-CA')})
  const dayMode=range==='day'
  const days=dayMode?[date]:Array.from({length:7},(_,index)=>{const day=new Date(selectedDate);day.setDate(day.getDate()-day.getDay()+index);return day.toLocaleDateString('en-CA')})
  const calendarCourts=data.courts.filter(court=>courtFilter==='ALL'||court.id===courtFilter)
  const hours=Array.from({length:18},(_,index)=>index+6).concat(0)
  const venueTime=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]))
  const currentHour=venueTime.hour,currentMinute=venueTime.minute
  useEffect(()=>{
    if(!dayMode||date!==today){autoScrolledDateRef.current='';return}
    if(autoScrolledDateRef.current===date)return
    const frame=window.requestAnimationFrame(()=>{
      const scroller=calendarScrollRef.current
      const targetHour=currentHour>=6?currentHour:6
      const currentColumn=scroller?.querySelector(`[data-calendar-date="${date}"][data-calendar-hour="${targetHour}"]`)
      if(!scroller||!currentColumn)return
      const scrollBounds=scroller.getBoundingClientRect(),targetBounds=currentColumn.getBoundingClientRect()
      const stickyHeader=scroller.querySelector('.calendar-day-heading')
      const headerHeight=stickyHeader?.getBoundingClientRect().height||0
      scroller.scrollTo({top:Math.max(0,scroller.scrollTop+targetBounds.top-scrollBounds.top-headerHeight-8),behavior:'auto'})
      autoScrolledDateRef.current=date
    })
    return()=>window.cancelAnimationFrame(frame)
  },[dayMode,date,today,currentHour])
  const matchingDay=day=>rows.filter(booking=>booking.booking_date===day&&(filter==='ALL'||booking.status===filter)&&(courtFilter==='ALL'||booking.court_id===courtFilter))
  const calendarGroupsByDay=new Map()
  const groupedCalendarBookings=day=>{
    if(!calendarGroupsByDay.has(day))calendarGroupsByDay.set(day,groupCalendarBookings(matchingDay(day)))
    return calendarGroupsByDay.get(day)
  }
  const moveDate=amount=>{
    const nextDate=new Date(`${date}T12:00:00`)
    if(range==='month')nextDate.setMonth(nextDate.getMonth()+amount)
    else nextDate.setDate(nextDate.getDate()+amount*(dayMode?1:7))
    setDate(nextDate.toLocaleDateString('en-CA'))
  }
  return <>
    <div className="admin-toolbar">
      <input type="date" value={date} onChange={event=>setDate(event.target.value)}/>
      <button type="button" className="small-action secondary-action" onClick={()=>setDate(today)}>Today</button>
      <div className="calendar-period-navigation">
        <button type="button" className="calendar-nav-button previous" aria-label="Previous calendar period" title="Previous period" onClick={()=>moveDate(-1)}><ChevronLeft size={16}/><span>Previous</span></button>
        <strong className="calendar-period-label">{range==='month'?selectedDate.toLocaleDateString('en-PH',{month:'long',year:'numeric'}):dayMode?selectedDate.toLocaleDateString('en-PH',{weekday:'long',month:'long',day:'numeric',year:'numeric'}):`Week of ${days[0]}`}</strong>
        <button type="button" className="calendar-nav-button next" aria-label="Next calendar period" title="Next period" onClick={()=>moveDate(1)}><span>Next</span><ChevronRight size={16}/></button>
      </div>
      <span className="calendar-live-clock"><i/>Manila · {liveClock}</span>
      <select value={range} onChange={event=>setRange(event.target.value)}><option value="month">Month view</option><option value="week">Week view</option><option value="day">Day view</option></select>
      <select value={filter} onChange={event=>setFilter(event.target.value)}><option>ALL</option>{['HOLD','CONFIRMED','CANCELLED'].map(status=><option key={status}>{status}</option>)}</select>
      <select value={courtFilter} onChange={event=>setCourtFilter(event.target.value)}><option value="ALL">All courts</option>{data.courts.map(court=><option key={court.id} value={court.id}>{court.name}</option>)}</select>
      <DebouncedInput initialValue={query} placeholder="Search player, court, date" onDebouncedChange={setQuery}/>
      <button className="small-action" onClick={()=>openForm()}>Add booking</button>
    </div>
    {editing&&<form className="admin-edit-form" onSubmit={save}>
      <h2>{editing==='new'?'Add booking':'Edit booking'}</h2>
      {editing!=='new'&&<select value={form.action||'RESCHEDULE'} onChange={event=>setForm({...form,action:event.target.value})}><option value="RESCHEDULE">Reschedule</option><option value="CANCEL">Cancel booking</option></select>}
      {(editing==='new'||form.action!=='CANCEL')&&<>
        <label>Player name
          <DebouncedInput placeholder="Type at least 2 letters" onValueChange={()=>{playerSearchRequest.current+=1}} onDebouncedChange={searchBookingPlayers}/>
          <select value={form.playerId} onChange={event=>setForm({...form,playerId:event.target.value})} required><option value="">Choose player</option>{players.map(player=><option key={player.id} value={player.id}>{player.full_name}</option>)}</select>
        </label>
        <label>Court<select value={form.courtId} onChange={event=>setForm({...form,courtId:event.target.value})}>{data.courts.filter(court=>court.active).map(court=><option key={court.id} value={court.id}>{court.name}</option>)}</select></label>
        <label>Date<input type="date" value={form.date} onChange={event=>setForm({...form,date:event.target.value})}/></label>
        <label>Start<input type="time" value={form.startTime} onChange={event=>setForm({...form,startTime:event.target.value})}/></label>
        <label>Hours<input type="number" min="1" max="4" value={form.durationHours} onChange={event=>setForm({...form,durationHours:event.target.value})}/></label>
      </>}
      <label>Reason<input value={form.reason} onChange={event=>setForm({...form,reason:event.target.value})} minLength="2" required/></label>
      <button className="small-action">Save</button>
      <button type="button" className="small-action secondary-action" onClick={()=>setEditing(null)}>Close</button>
    </form>}
    <p className="calendar-color-note"><span>Customer colors</span> Each customer has a distinct color; cancelled bookings retain their cancellation styling.</p>
    {range==='month'?<div className="month-calendar">
      <div className="month-weekdays">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=><div key={day}>{day}</div>)}</div>
      <div className="month-days">{monthDays.map(day=>{
        const current=new Date(`${day}T12:00:00`),events=matchingDay(day),inMonth=current.getMonth()===selectedDate.getMonth()
        const showMonth=!inMonth||current.getDate()===1
        const moreCount=Math.max(0,events.length-2)
        return <button type="button" key={day} className={`month-day ${inMonth?'':'outside-month'} ${day===date?'selected':''} ${day===today?'current-day':''} ${isPast(day)?'past-day':''}`} onClick={()=>{setDate(day);setRange('day')}}>
          <span className={`month-day-number ${showMonth?'has-month':''}`}><span>{current.getDate()}</span>{showMonth&&<small>{current.toLocaleDateString('en-PH',{month:'short'})}</small>}</span>
          <span className="month-day-events">{events.slice(0,2).map(booking=><span className={`month-event ${booking.status.toLowerCase()} ${booking.status==='CANCELLED'?'':'customer-color'} ${isPast(day)?'past-booking':''}`} key={booking.id} style={booking.status==='CANCELLED'?undefined:calendarBookingColor(booking,customerColors)}>{booking.start_time.slice(0,5)} {booking.courts?.name} · {booking.profiles?.full_name||booking.guest_name||'Walk-in'}</span>)}{moreCount>0&&<small className="month-more" title="Open the day view to see all bookings">+{moreCount} more</small>}</span>
        </button>
      })}</div>
    </div>:<>
      <div className="calendar-day-toolbar">
        <button type="button" className="small-action secondary-action" onClick={()=>setRange('month')}>‹ Month</button>
        <strong>{dayMode?selectedDate.toLocaleDateString('en-PH',{weekday:'long',month:'long',day:'numeric',year:'numeric'}):'Week schedule'}</strong>
        <span className="calendar-live-clock"><i/>Manila · {liveClock}</span>
      </div>
      <div className={`google-calendar ${dayMode?'is-day':''}`}><div className="google-calendar-scroll" ref={calendarScrollRef}>
        <div className="google-calendar-grid" style={{'--calendar-columns':dayMode?1:7}}>
          <div className="calendar-corner">GMT+8</div>
          {days.map(day=><button type="button" className={`calendar-day-heading ${day===today?'current-day':''} ${isPast(day)?'past-day':''}`} key={day} onClick={()=>{setDate(day);setRange('day')}}>
            <span>{new Date(`${day}T12:00:00`).toLocaleDateString('en-PH',{weekday:'short'})}</span><strong>{new Date(`${day}T12:00:00`).getDate()}</strong>
          </button>)}
          {hours.map(hour=><React.Fragment key={hour}>
            <div className="calendar-hour-label">{hour===0?<>12-1 AM<br/><small>Next day</small></>:formatTime(`${String(hour).padStart(2,'0')}:00`)}</div>
            {days.map(day=>{const slotDate=businessDateForCalendarSlot(day,hour);return <div className={`calendar-day-column ${day===today?'current-day-column':''} ${isPast(slotDate)?'past-day-column':''}`} data-calendar-date={slotDate} data-calendar-hour={hour} key={`${day}-${hour}`}>
              <span className="calendar-hour-line"/>
              {slotDate===today&&currentHour===hour&&<span className="calendar-now-line" style={{'--now-offset':`${currentMinute/60*100}%`}}/>}
              <div className="calendar-events">{groupedCalendarBookings(slotDate).filter(group=>Math.floor(group.startMinutes/60)===hour).map(group=><CalendarBookingEvent key={`${group.bookingDate}-${group.startMinutes}-${group.bookings[0].id}`} group={group} courts={calendarCourts} past={isPast(slotDate)} adminFetch={adminFetch} customerColors={customerColors} onEdit={booking=>{openForm(booking);setForm(current=>({...current,playerId:booking.player_id,courtId:booking.court_id,date:booking.booking_date,startTime:booking.start_time.slice(0,5),durationHours:booking.duration_hours,action:'RESCHEDULE'}))}}/>)}</div>
            </div>})}
          </React.Fragment>)}
        </div>
      </div></div>
    </>}
    {range==='month'&&rows.length===0&&<div className="operation-card">No bookings match the selected date and filters.</div>}
  </>
}

function TransactionsAdmin({ data, adminFetch, setToast }) {
  const [period, setPeriod] = useState('today')
  const [payments, setPayments] = useState([])
  const [paymentLoading, setPaymentLoading] = useState(true)
  const [paymentError, setPaymentError] = useState('')
  const [status, setStatus] = useState('ALL')
  const [adjustments, setAdjustments] = useState(false)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  const { from, to } = getReportDateRange(period, today)
  const adminFetchRef = useRef(adminFetch)
  adminFetchRef.current = adminFetch

  useEffect(() => {
    let active = true
    let refreshing = false
    const loadPayments = async () => {
      if (refreshing) return
      refreshing = true
      setPaymentLoading(true)
      setPaymentError('')
      try {
        const params = new URLSearchParams({ from, to })
        const result = await adminFetchRef.current(`/api/admin/transactions?${params}`)
        if (active) setPayments(result)
      } catch (error) {
        if (active) {
          setPayments([])
          setPaymentError(error.message || 'Transactions could not be loaded.')
        }
      } finally {
        refreshing = false
        if (active) setPaymentLoading(false)
      }
    }
    loadPayments()
    const timer = window.setInterval(loadPayments, 30_000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [from, to, data.payments])

  const rows = payments.filter(payment => status === 'ALL' || payment.status === status)
  const transactions = groupPaymentTransactions(rows)
  const summary = summarizeConfirmedPayments(payments)

  function download() {
    const csv = ['Payments,Bookings,Courts,Player,Amount,Status,Source,Reference,Created', ...transactions.map(transaction => {
      const firstBooking = transaction.bookings[0]
      const player = firstBooking?.profiles?.full_name || firstBooking?.guest_name || 'Walk-in'
      const courts = [...new Set(transaction.bookings.map(booking => booking.courts?.name).filter(Boolean))]
      return [transaction.payments.map(payment => payment.id).join(';'), transaction.bookings.map(booking => booking.id).join(';'), courts.join(';'), player, transaction.amount.toFixed(2), transaction.status, transaction.provider, transaction.receiptReference, transaction.createdAt].map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')
    })].join('\n')
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    anchor.download = `transactions-${from}-to-${to}.csv`
    anchor.click()
    URL.revokeObjectURL(anchor.href)
  }

  async function post(path, body) {
    try {
      const result = await adminFetch(path, { method: 'POST', body: JSON.stringify(body) })
      setToast(result.emailStatus === 'failed' ? `Payment recorded, but its confirmation email failed: ${result.emailError}` : 'Transaction recorded.')
      window.location.reload()
    } catch (error) {
      setToast(error.message)
    }
  }

  async function viewReceipt(path) {
    const tab = window.open('about:blank', '_blank')
    try {
      const { data: receipt, error } = await supabase.storage.from('payment-receipts').createSignedUrl(path, 60)
      if (error) throw error
      if (tab) tab.location.href = receipt.signedUrl
      else setToast('Allow pop-ups to view the receipt.')
    } catch (error) {
      tab?.close()
      setToast(error.message || 'Receipt could not be opened.')
    }
  }

  return <>
    <div className="transaction-period-panel">
      <div className="transaction-period-controls" role="group" aria-label="Transaction date range">
        {[['today', 'Today'], ['week', 'This week'], ['month', 'This month']].map(([value, label]) => <button type="button" key={value} className={period === value ? 'active' : ''} aria-pressed={period === value} onClick={() => setPeriod(value)}>{label}</button>)}
      </div>
      <span>Payment date · {from === to ? from : `${from} to ${to}`} · Manila time</span>
    </div>
    {paymentError && <div className="transaction-load-error" role="alert">{paymentError}</div>}
    {!paymentLoading && !paymentError && <section className="transaction-summary-grid" aria-label="Confirmed payment summary">
      <article className="transaction-summary-card transaction-summary-total"><span>Confirmed payments</span><strong>{currency(summary.total)}</strong><small>{summary.count} transactions · {period === 'today' ? 'today' : period === 'week' ? 'week to date' : 'month to date'}</small></article>
      {Object.entries(summary.modes).map(([mode, item]) => <article className="transaction-summary-card" key={mode}>
        <span>{paymentModeLabels[mode]}</span><strong>{currency(item.amount)}</strong><small>{item.count} {item.count === 1 ? 'payment' : 'payments'}</small>
      </article>)}
    </section>}
    <div className="admin-toolbar">
      <select value={status} onChange={event => setStatus(event.target.value)}><option>ALL</option>{['PENDING', 'CONFIRMED', 'FAILED', 'REFUND_ARRANGED', 'REVIEW_REQUIRED'].map(value => <option key={value}>{value}</option>)}</select>
      <button className="small-action" onClick={download}>Export CSV</button>
      <button className="small-action" onClick={() => setAdjustments(!adjustments)}>Adjustments</button>
    </div>
    {adjustments
      ? <div className="operations-list">{(data.adjustments || []).map(adjustment => <article className="operation-card" key={adjustment.id}><div><strong>{adjustment.type.replaceAll('_', ' ')} {currency(adjustment.amount)}</strong><span>{adjustment.reference} {adjustment.staff_note}</span><small>{adjustment.profiles?.full_name} {new Date(adjustment.created_at).toLocaleString()}</small></div></article>)}</div>
      : <>
        <form className="admin-edit-form" onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); post('/api/admin/transactions/manual-payment', { bookingIds: String(form.get('bookingIds')).split(',').map(value => value.trim()), amount: Number(form.get('amount')), method: form.get('method'), reference: form.get('reference'), staffNote: form.get('note') }) }}>
          <strong>Record staff payment</strong><input name="bookingIds" placeholder="Booking UUID(s), comma separated" required/><input name="amount" type="number" min="0.01" step="0.01" placeholder="Exact total amount" required/><input name="method" placeholder="Cash / bank transfer" required/><input name="reference" placeholder="Payment reference" required/><input name="note" placeholder="Staff note" required/><button className="small-action">Record payment</button>
        </form>
        {paymentLoading ? <div className="feature-empty">Loading transactions…</div> : paymentError ? null : transactions.length === 0 ? <div className="feature-empty">No transactions recorded for this period.</div> : <div className="operations-list">{transactions.map(transaction => <AdminTransactionCard key={transaction.id} transaction={transaction} post={post} viewReceipt={viewReceipt}/>)}</div>}
      </>}
  </>
}

function ReportDatePicker({ label, value, today, onSelect }) {
  const [open, setOpen] = useState(false)
  const [calendarMonth, setCalendarMonth] = useState(value.slice(0, 7))
  const pickerRef = useRef(null)
  const triggerRef = useRef(null)
  const pickerId = `report-date-${label.toLowerCase().replaceAll(' ', '-')}`
  const firstOfMonth = new Date(`${calendarMonth}-01T12:00:00Z`)
  const gridStart = new Date(firstOfMonth)
  gridStart.setUTCDate(1 - firstOfMonth.getUTCDay())
  const days = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart)
    date.setUTCDate(gridStart.getUTCDate() + index)
    return {
      date: date.toISOString().slice(0, 10),
      day: date.getUTCDate(),
      outsideMonth: date.getUTCMonth() !== firstOfMonth.getUTCMonth(),
    }
  })

  useEffect(() => {
    if (!open) return
    const closeOnOutsideClick = event => {
      if (!pickerRef.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = event => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  function showCalendar() {
    setCalendarMonth(value.slice(0, 7))
    setOpen(true)
  }

  function moveMonth(offset) {
    const month = new Date(`${calendarMonth}-01T12:00:00Z`)
    month.setUTCMonth(month.getUTCMonth() + offset)
    setCalendarMonth(month.toISOString().slice(0, 7))
  }

  const monthLabel = firstOfMonth.toLocaleDateString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const displayDate = new Date(`${value}T12:00:00Z`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

  return <div className={`report-date-picker ${label === 'To' ? 'report-date-picker-to' : ''}`} ref={pickerRef}>
    <span>{label}</span>
    <button ref={triggerRef} type="button" className="report-date-trigger" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? pickerId : undefined} onClick={() => open ? setOpen(false) : showCalendar()}>
      <span>{displayDate}</span><CalendarDays size={15} aria-hidden="true"/>
    </button>
    {open && <div className="report-date-popover" id={pickerId} role="dialog" aria-label={`Choose ${label.toLowerCase()}`}>
      <div className="report-calendar-heading">
        <button type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}><ChevronLeft size={16}/></button>
        <strong>{monthLabel}</strong>
        <button type="button" aria-label="Next month" onClick={() => moveMonth(1)}><ChevronRight size={16}/></button>
      </div>
      <div className="report-calendar-weekdays" aria-hidden="true">{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => <span key={day}>{day}</span>)}</div>
      <div className="report-calendar-days">
        {days.map(day => <button
          type="button"
          key={day.date}
          className={`report-calendar-day ${day.outsideMonth ? 'is-outside-month' : ''} ${day.date === value ? 'is-selected' : ''} ${day.date === today ? 'is-today' : ''}`}
          aria-label={new Date(`${day.date}T12:00:00Z`).toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}
          aria-pressed={day.date === value}
          aria-current={day.date === today ? 'date' : undefined}
          onClick={() => { onSelect(day.date); setOpen(false) }}
        >{day.day}</button>)}
      </div>
    </div>}
  </div>
}

function ReportsPage({getHeaders,setToast,refreshVersion}) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [preset, setPreset] = useState('today')
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(false)
  const requestId = useRef(0)
  const readable = value => new Date(`${value}T12:00:00Z`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

  async function load(rangeFrom = from, rangeTo = to) {
    if (rangeFrom > rangeTo) {
      setToast('Start date must be on or before end date.')
      return
    }
    const currentRequest = ++requestId.current
    setLoading(true)
    try {
      const params = new URLSearchParams({ from: rangeFrom, to: rangeTo })
      const response = await fetch(`/api/admin/reports?${params}`, { headers: await getHeaders() })
      const body = await responseJson(response)
      if (!response.ok) throw new Error(body.error)
      if (currentRequest === requestId.current) setReport(body)
    } catch (error) {
      if (currentRequest === requestId.current) setToast(error.message)
    } finally {
      if (currentRequest === requestId.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    return () => { requestId.current += 1 }
  }, [refreshVersion])

  function choosePeriod(period) {
    const range = getReportDateRange(period, today)
    setPreset(period)
    setFrom(range.from)
    setTo(range.to)
    void load(range.from, range.to)
  }

  function chooseDate(which, date) {
    setPreset('custom')
    if (which === 'from') {
      setFrom(date)
      if (date > to) setTo(date)
    } else {
      setTo(date)
      if (date < from) setFrom(date)
    }
  }

  const method = payment => payment.provider?.startsWith('STAFF_RECORDED:')
    ? payment.provider.slice('STAFF_RECORDED:'.length).replaceAll('_', ' ')
    : (payment.provider || 'Payment gateway').replaceAll('_', ' ')
  const reference = payment => payment.receipt_reference || payment.provider_payment_id || 'Not provided'

  function csv() {
    if (!report) return
    const rows = [
      ['payment date', 'booking date', 'court', 'customer', 'status', 'method', 'reference', 'amount'],
      ...report.payments.map(payment => [
        payment.created_at,
        payment.bookings?.booking_date,
        payment.bookings?.courts?.name,
        payment.bookings?.player?.full_name || payment.bookings?.guest_name,
        payment.status,
        method(payment),
        reference(payment),
        payment.amount,
      ]),
    ]
    const content = rows.map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\n')
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(new Blob([content], { type: 'text/csv' }))
    anchor.download = `transactions-${report.from}-${report.to}.csv`
    anchor.click()
    URL.revokeObjectURL(anchor.href)
  }

  const weekRange = getReportDateRange('week', today)
  const monthRange = getReportDateRange('month', today)
  const reportPeriod = report
    ? report.from === today && report.to === today
      ? 'Today’s court summary'
      : report.from === weekRange.from && report.to === today
        ? 'This week to date'
        : report.from === monthRange.from && report.to === today
          ? 'This month to date'
          : 'Selected date summary'
    : ''
  const reportRange = report ? `${readable(report.from)}${report.from === report.to ? '' : ` – ${readable(report.to)}`}` : ''

  return <>
    <div className="report-range-panel">
      <div className="report-range-presets" aria-label="Report period">
        <button type="button" className={preset === 'today' ? 'active' : ''} aria-pressed={preset === 'today'} onClick={() => choosePeriod('today')}>Today</button>
        <button type="button" className={preset === 'week' ? 'active' : ''} aria-pressed={preset === 'week'} onClick={() => choosePeriod('week')}>This week</button>
        <button type="button" className={preset === 'month' ? 'active' : ''} aria-pressed={preset === 'month'} onClick={() => choosePeriod('month')}>This month</button>
        <button type="button" className={preset === 'custom' ? 'active' : ''} aria-pressed={preset === 'custom'} onClick={() => setPreset('custom')}>Choose dates</button>
      </div>
      <div className="report-range-fields">
        <ReportDatePicker label="From" value={from} today={today} onSelect={date => chooseDate('from', date)}/>
        <span className="report-range-to">to</span>
        <ReportDatePicker label="To" value={to} today={today} onSelect={date => chooseDate('to', date)}/>
        <button className="small-action" onClick={() => load()} disabled={loading || from > to}>{loading ? 'Loading…' : 'Run report'}</button>
        <button className="small-action" onClick={csv} disabled={!report}>Export transactions CSV</button>
      </div>
      <p className="report-range-note">Court rent follows the booking date; received payments follow the payment date. All dates use Asia/Manila.</p>
    </div>
    {report && <>
      <div className="report-period-summary"><strong>{reportPeriod}</strong><span>{reportRange}</span></div>
      <div className="admin-metrics">{[['Confirmed bookings', report.bookingCount], ['Cancellations', report.cancellationCount], ['Utilization', `${(report.utilization * 100).toFixed(1)}%`], ['Court rent booked', currency(report.bookedRevenue)], ['Payments received', currency(report.confirmedRevenue)], ['Difference', currency(report.reconciliationDifference)]].map(([label, value]) => <article key={label}><span>{label}</span><strong>{value}</strong></article>)}</div>
      <section className="admin-section">
        <h2>Court rent by court</h2>
        {report.courts.length ? <div className="report-table-wrap"><table className="report-table report-courts-table">
          <thead><tr><th>Court</th><th>Confirmed bookings</th><th>Rent booked</th><th>Payments received</th><th>Hours booked</th></tr></thead>
          <tbody>{report.courts.map(court => <tr key={court.courtId}><td><strong>{court.court}</strong></td><td>{court.bookings}</td><td>{currency(court.bookedRevenue)}</td><td>{currency(court.confirmedRevenue)}</td><td>{court.bookedHours}</td></tr>)}</tbody>
        </table></div> : <p>No active courts are available for this report.</p>}
      </section>
      <section className="admin-section">
        <h2>Transactions in this period</h2>
        {report.payments.length ? <div className="report-table-wrap"><table className="report-table">
          <thead><tr><th>Payment date</th><th>Customer / court</th><th>Method</th><th>Status</th><th>Reference</th><th>Amount</th></tr></thead>
          <tbody>{report.payments.map(payment => {
            const createdAt = new Date(payment.created_at)
            return <tr key={payment.id}>
              <td><time dateTime={payment.created_at}>{createdAt.toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' })}</time><small>{createdAt.toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', timeStyle: 'short' })}</small></td>
              <td><strong>{payment.bookings?.player?.full_name || payment.bookings?.guest_name || 'Walk-in'}</strong><small>{payment.bookings?.courts?.name || 'Court'} · booking {payment.bookings?.booking_date || 'date unavailable'}</small></td>
              <td>{method(payment)}</td>
              <td><span className={`report-payment-status status-${payment.status.toLowerCase()}`} aria-label={`Payment status: ${payment.status.replaceAll('_', ' ')}`}>{payment.status.replaceAll('_', ' ')}</span></td>
              <td>{reference(payment)}</td>
              <td>{currency(payment.amount)}</td>
            </tr>
          })}</tbody>
        </table></div> : <p>No transactions recorded in this date range.</p>}
      </section>
      <section className="admin-section">
        <h2>Confirmed payment totals by method</h2>
        {Object.entries(report.paymentMethods).map(([name, total]) => <article className="operation-card" key={name}><strong>{name.replaceAll('_', ' ')}</strong><span>{currency(total)}</span></article>)}
      </section>
    </>}
  </>
}
function CustomersPage({getHeaders,setToast }) {
  const [query,setQuery]=useState('')
  const [people,setPeople]=useState([])
  const [selected,setSelected]=useState(null)
  const [detail,setDetail]=useState(null)
  const [note,setNote]=useState('')
  const [searching,setSearching]=useState(false)
  const [summary,setSummary]=useState(null)
  const [summaryLoading,setSummaryLoading]=useState(true)
  const [summaryError,setSummaryError]=useState('')
  const [listError,setListError]=useState('')
  const [page,setPage]=useState(1)
  const [pageSize,setPageSize]=useState(25)
  const [total,setTotal]=useState(0)
  const requestNumber=useRef(0)
  const detailRequestNumber=useRef(0)
  const searchTimer=useRef(null)

  async function loadSummary() {
    setSummaryLoading(true)
    setSummaryError('')
    try {
      const response=await fetch('/api/admin/customers/summary',{headers:await getHeaders()})
      const body=await responseJson(response)
      if(!response.ok)throw new Error(body.error)
      setSummary(body)
    } catch(error) {
      setSummaryError(error.message)
      setToast(error.message)
    } finally {
      setSummaryLoading(false)
    }
  }

  async function loadCustomers(searchTerm='',pageNumber=1) {
    const request=++requestNumber.current
    setSearching(true)
    setListError('')
    try {
      const params=new URLSearchParams({page:String(pageNumber)})
      if(searchTerm.trim().length>=2)params.set('search',searchTerm.trim())
      const response=await fetch(`/api/admin/customers?${params}`,{headers:await getHeaders()})
      const body=await responseJson(response)
      if(!response.ok)throw new Error(body.error)
      if(request!==requestNumber.current)return
      setPeople(body.customers)
      setTotal(body.total)
      setPage(body.page)
      setPageSize(body.pageSize)
    } catch(error) {
      if(request===requestNumber.current) {
        setListError(error.message)
        setPeople([])
        setTotal(0)
        setToast(error.message)
      }
    } finally {
      if(request===requestNumber.current)setSearching(false)
    }
  }

  useEffect(()=>{
    loadSummary()
    loadCustomers()
    return ()=>clearTimeout(searchTimer.current)
  },[])

  function searchCustomers(value) {
    setQuery(value)
    setSelected(null)
    setDetail(null)
    detailRequestNumber.current+=1
    setPage(1)
    clearTimeout(searchTimer.current)
    searchTimer.current=setTimeout(()=>loadCustomers(value,1),250)
  }

  async function choose(person) {
    const request=++detailRequestNumber.current
    setSelected(person)
    setDetail(null)
    try {
      const response=await fetch(`/api/admin/customers/${person.id}`,{headers:await getHeaders()})
      const body=await responseJson(response)
      if(!response.ok)throw new Error(body.error)
      if(request===detailRequestNumber.current)setDetail(body)
    } catch(error) {
      if(request===detailRequestNumber.current)setToast(error.message)
    }
  }

  async function saveNote(event) {
    event.preventDefault()
    try {
      const response=await fetch(`/api/admin/customers/${selected.id}/notes`,{
        method:'POST',
        headers:await getHeaders(true),
        body:JSON.stringify({note}),
      })
      const body=await responseJson(response)
      if(!response.ok)throw new Error(body.error)
      setNote('')
      await choose(selected)
      setToast('Staff note saved.')
    } catch(error) {
      setToast(error.message)
    }
  }

  const summaryValue=key=>summaryLoading||summaryError||!summary?'—':Number(summary[key]||0).toLocaleString('en-PH')
  const formatCustomerDate=value=>value
    ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-PH',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Manila'})
    : 'No bookings yet'
  const totalPages=Math.max(1,Math.ceil(total/pageSize))
  const selectedProfile=detail?.profile

  return <>
    <PageHeading eyebrow="OPERATIONS" title="Customers." description="A clear view of your players, their booking activity, and payment follow-ups."/>
    <section className="customer-dashboard" aria-label="Customer overview">
      <div className="customer-overview-heading">
        <div><h2>Customer overview</h2><p>Activity is based on confirmed bookings, not online presence.</p></div>
        <button type="button" className="outline-button" disabled={summaryLoading} onClick={()=>{loadSummary();loadCustomers(query,page)}}>Refresh data</button>
      </div>
      <div className="customer-stat-grid">
        <article className="customer-stat-card customer-stat-active"><span>Active customers</span><strong>{summaryValue('activeCustomers')}</strong><small>Confirmed booking in the last 30 days</small></article>
        <article className="customer-stat-card"><span>Registered players</span><strong>{summaryValue('registeredCustomers')}</strong><small>Player accounts</small></article>
        <article className="customer-stat-card"><span>Confirmed bookings</span><strong>{summaryValue('confirmedBookings')}</strong><small>{summaryValue('totalBookings')} bookings total</small></article>
        <article className="customer-stat-card customer-stat-revenue"><span>Payments collected</span><strong>{summaryLoading||summaryError||!summary?'—':currency(summary.collectedAmount)}</strong><small>{summaryValue('confirmedPayments')} confirmed payments</small></article>
        <article className="customer-stat-card"><span>Payments to review</span><strong>{summaryValue('paymentsToReview')}</strong><small>{summaryValue('pendingPayments')} payments pending</small></article>
        <article className="customer-stat-card"><span>Pending requests</span><strong>{summaryValue('pendingRequests')}</strong><small>Awaiting staff action</small></article>
      </div>
      {summaryError&&<p className="customer-load-error">Customer overview could not be loaded: {summaryError}</p>}
    </section>

    <section className="customer-directory">
      <div className="customer-directory-heading">
        <div><h2>Player directory</h2><p>Booking totals and confirmed payments for each registered player.</p></div>
        <span className="customer-directory-count">{total.toLocaleString('en-PH')} players</span>
      </div>
      <div className="customer-search-panel customer-search-compact">
        <label htmlFor="customer-search">Search players</label>
        <div className="customer-search-box"><Search size={17}/><input id="customer-search" value={query} onChange={event=>searchCustomers(event.target.value)} placeholder="Search by player name" autoComplete="off"/>{query&&<button type="button" aria-label="Clear search" onClick={()=>searchCustomers('')}><X size={15}/></button>}</div>
        <p>Showing registered player accounts. Guests are excluded.</p>
      </div>
      <div className="customer-table-wrap">
        <table className="customer-table">
          <thead><tr><th>Player</th><th>Activity</th><th>Bookings</th><th>Paid</th><th>Last booking</th><th></th></tr></thead>
          <tbody>
            {searching
              ? <tr><td className="customer-table-message" colSpan="6">Loading customers…</td></tr>
              : people.length===0
                ? <tr><td className="customer-table-message" colSpan="6">{listError?`Could not load customers: ${listError}`:query.trim().length>=2?'No matching players found.':'No registered players found.'}</td></tr>
                : people.map(person=><tr key={person.id} className={selected?.id===person.id?'customer-table-selected':''}>
                  <td><div className="customer-table-player"><span className="customer-avatar">{(person.full_name||'?').slice(0,1).toUpperCase()}</span><div><strong>{person.full_name||'Unnamed player'}</strong><small>Joined {formatCustomerDate(person.created_at?.slice(0,10))}</small></div></div></td>
                  <td><span className={`customer-activity-pill ${person.recentlyActive?'is-active':''}`}>{person.recentlyActive?'Active':'No recent activity'}</span></td>
                  <td><strong>{Number(person.totalBookings||0).toLocaleString('en-PH')}</strong><small className="customer-cell-subtitle">{Number(person.confirmedBookings||0).toLocaleString('en-PH')} confirmed</small></td>
                  <td><strong>{currency(person.paidAmount)}</strong><small className="customer-cell-subtitle">{Number(person.confirmedPayments||0).toLocaleString('en-PH')} payments</small></td>
                  <td>{formatCustomerDate(person.lastBookingDate)}</td>
                  <td><button type="button" className="small-action" onClick={()=>choose(person)}>{selected?.id===person.id?'Viewing':'Details'}</button></td>
                </tr>)
            }
          </tbody>
        </table>
      </div>
      <div className="customer-pagination">
        <span>Page {page} of {totalPages}</span>
        <div><button type="button" className="outline-button" disabled={page<=1||searching} onClick={()=>{setSelected(null);setDetail(null);detailRequestNumber.current+=1;loadCustomers(query,page-1)}}>Previous</button><button type="button" className="outline-button" disabled={page>=totalPages||searching} onClick={()=>{setSelected(null);setDetail(null);detailRequestNumber.current+=1;loadCustomers(query,page+1)}}>Next</button></div>
      </div>
    </section>

    {selected&&<section className="customer-detail customer-detail-expanded">
      {!detail
        ? <div className="customer-empty"><Users size={20}/><strong>Loading customer details</strong></div>
        : <>
          <div className="customer-detail-heading"><span className="customer-avatar large">{(selectedProfile?.full_name||'?').slice(0,1).toUpperCase()}</span><div><h2>{selectedProfile?.full_name||'Unnamed player'}</h2><p>Customer since {formatCustomerDate(selectedProfile?.created_at?.slice(0,10))}</p></div></div>
          <div className="customer-detail-metrics">
            <div><strong>{Number(selected.totalBookings||0).toLocaleString('en-PH')}</strong><span>Bookings</span></div>
            <div><strong>{Number(selected.confirmedBookings||0).toLocaleString('en-PH')}</strong><span>Confirmed</span></div>
            <div><strong>{currency(selected.paidAmount)}</strong><span>Payments collected</span></div>
            <div><strong>{Number(selected.pendingPayments||0)+Number(selected.paymentsToReview||0)}</strong><span>Payment follow-ups</span></div>
          </div>
          <h3>Booking history</h3>
          {detail.bookings.length?detail.bookings.map(booking=><article className="operation-card" key={booking.id}><strong>{booking.booking_date} - {booking.courts?.name}</strong><small>{booking.status} - {booking.payment_status} - {currency(booking.total_price)}</small>{booking.payments?.map(payment=><small key={payment.id}>Payment: {payment.status} - {currency(payment.amount)} - {payment.provider?.startsWith('STAFF_RECORDED:')?'Staff recorded':'Gateway'}</small>)}</article>):<p className="customer-muted">No bookings on record.</p>}
          {detail.bookings.length===200&&<p className="customer-muted">Showing the most recent 200 bookings.</p>}
          <h3>Requests &amp; support</h3>
          {detail.requests.length?detail.requests.map(request=><article className="operation-card" key={request.id}><strong>{request.type} - {request.status}</strong><small>{request.bookings?.booking_date} - {request.message}</small></article>):<p className="customer-muted">No requests on record.</p>}
          <h3>Staff notes</h3>
          <form className="admin-edit-form customer-note-form" onSubmit={saveNote}><textarea value={note} onChange={event=>setNote(event.target.value)} minLength={2} maxLength={2000} required placeholder="Add private operational context for staff"/><button className="small-action">Save note</button></form>
          {detail.notes.map(item=><article className="operation-card customer-note" key={item.id}><span>{item.note}</span><small>{item.profiles?.full_name} - {new Date(item.created_at).toLocaleString()}</small></article>)}
        </>
      }
    </section>}
  </>
}
function PageHeading({ eyebrow, title, description, action  }) { return <div className="page-heading"><div><div className="eyebrow muted-eyebrow">{eyebrow }</div><h1>{title }</h1><p>{description }</p></div>{action }</div>  }
function EmptyState({ icon, title, copy, action  }) { return <div className="empty-state"><div className="empty-icon">{icon }</div><h3>{title }</h3><p>{copy }</p>{action }</div>  }

function BrandMark() {
  return <svg className="brand-symbol" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="16" r="15" fill="#35551d" />
    <g fill="#fffbea">
      <circle cx="9" cy="8" r="1.5"/><circle cx="17" cy="6.5" r="1.4"/><circle cx="24" cy="10" r="1.5"/>
      <circle cx="7" cy="16" r="1.4"/><circle cx="16" cy="14" r="1.5"/><circle cx="25" cy="18" r="1.4"/>
      <circle cx="11" cy="24" r="1.5"/><circle cx="19" cy="24" r="1.4"/>
    </g>
  </svg>
}

function BrandName() {
  return <div className="brand-name" aria-label="Pickle Me Court">
    <span className="brand-script">Pickle Me</span>
    <span className="brand-subtitle">COURT</span>
  </div>
}

