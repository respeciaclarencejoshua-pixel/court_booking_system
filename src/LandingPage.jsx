import React, { useEffect, useRef, useState } from 'react'
import { Armchair, ArrowRight, ArrowUpRight, CalendarDays, Car, ChevronDown, Clock3, Coffee, DoorOpen, HelpCircle, LogOut, MapPin, Settings2, User } from 'lucide-react'
import courtProgressImage from './assets/court-progress.png'

function formatTime(value) {
  const [hour, minute] = String(value || '').slice(0, 5).split(':').map(Number)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return ''
  const period = hour >= 12 && hour < 24 ? 'PM' : 'AM'
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${period}`
}

function CourtArtwork() {
  return <div className="landing-artwork" role="img" aria-label="Current photo of Pickle Me Court under construction">
    <img src={courtProgressImage} alt=""/>
    <span className="landing-art-label"><i/> YOUR NEXT GAME STARTS HERE</span>
    <span className="landing-art-note">A little fresh air. A lot of good rallies.</span>
  </div>
}

export function LandingBrand({ onClick }) {
  return <a className="landing-brand" href="#top" aria-label="Pickle Me Court home" onClick={onClick ? event => { event.preventDefault(); onClick() } : undefined}>
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="15" fill="#35551d"/>
      <g fill="#fffbea">
        <circle cx="9" cy="8" r="1.5"/><circle cx="17" cy="6.5" r="1.4"/><circle cx="24" cy="10" r="1.5"/>
        <circle cx="7" cy="16" r="1.4"/><circle cx="16" cy="14" r="1.5"/><circle cx="25" cy="18" r="1.4"/>
        <circle cx="11" cy="24" r="1.5"/><circle cx="19" cy="24" r="1.4"/>
      </g>
    </svg>
    <span className="brand-name landing-wordmark"><span className="brand-script">Pickle Me</span><span className="brand-subtitle">COURT</span></span>
  </a>
}

export function PublicSiteHeader({ page, user, isStaff, isAdmin, isSettings, showStaffWorkspace = false, onBook, onHome, onSignIn, onSignOut, onMyBookings, onSupport, onStaff, onSettings }) {
  const isHome = page === 'home'
  const pageLabels = { requests: 'Support' }
  const [accountOpen, setAccountOpen] = useState(false)
  const accountMenuRef = useRef(null)
  const accountTriggerRef = useRef(null)
  const displayName = user?.user_metadata?.full_name?.trim() || user?.email?.split('@')[0] || 'Player'
  const firstName = displayName.split(/\s+/)[0] || 'Player'
  const avatarText = displayName.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()

  useEffect(() => {
    if (!accountOpen) return
    const closeOnOutsideClick = event => {
      if (!accountMenuRef.current?.contains(event.target)) setAccountOpen(false)
    }
    const closeOnEscape = event => {
      if (event.key === 'Escape') {
        setAccountOpen(false)
        accountTriggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [accountOpen])

  const selectAccountAction = action => {
    setAccountOpen(false)
    action?.()
  }
  const roleLabel = isAdmin ? 'Administrator' : isStaff ? 'Staff member' : 'Player'

  return <header className={`landing-nav ${isHome ? '' : 'public-site-nav'}`}>
    <LandingBrand onClick={isHome ? undefined : onHome}/>
    <nav className="landing-links" aria-label="Main navigation">
      {isHome ? <>
        <a href="#about">About</a>
        <a href="#courts">Courts & rates</a>
        <a href="#amenities">Amenities</a>
        <a href="#location">Location</a>
        {user && <button className="landing-my-bookings-nav" onClick={onMyBookings}>My bookings</button>}
      </> : <>
        <button onClick={onHome}>Home</button>
        {page === 'booking' ? <span aria-current="page">Book a court</span> : <button onClick={onBook}>Book a court</button>}
        {user && (page === 'my-bookings' ? <span aria-current="page">My bookings</span> : <button onClick={onMyBookings}>My bookings</button>)}
        {showStaffWorkspace && <button onClick={onStaff}>Staff workspace</button>}
        {page === 'staff' && <span aria-current="page">Staff workspace</span>}
        {page === 'cancelled' && <span aria-current="page">Cancelled bookings</span>}
        {page === 'requests' && <span aria-current="page">{pageLabels[page]}</span>}
      </>}
    </nav>
    <div className="landing-nav-actions">
      {isHome && user && <button className="landing-account-link landing-my-bookings-action" onClick={onMyBookings}>My bookings</button>}
      {isHome && <button className="landing-button landing-button-small" onClick={onBook}>Book a court <ArrowRight size={15}/></button>}
      {user ? <div className="site-account-menu" ref={accountMenuRef}>
        <button ref={accountTriggerRef} className={`site-account-trigger ${accountOpen ? 'is-open' : ''}`} type="button" aria-label={`Open account menu for ${displayName}`} aria-expanded={accountOpen} aria-controls={accountOpen ? 'site-account-card' : undefined} onClick={() => setAccountOpen(value => !value)}>
          <span className="site-account-avatar" aria-hidden="true">{avatarText || <User size={17}/>}</span>
          <span className="site-account-first-name">{firstName}</span>
          <ChevronDown size={14} aria-hidden="true"/>
        </button>
        {accountOpen && <section className="site-account-card" id="site-account-card" aria-label="Account options">
          <div className="site-account-profile">
            <span className="site-account-avatar site-account-avatar-large" aria-hidden="true">{avatarText || <User size={18}/>}</span>
            <span className="site-account-identity"><strong>{displayName}</strong><small>{user.email}</small><small className="site-account-role">{roleLabel}</small></span>
          </div>
          <div className="site-account-links">
            <button type="button" aria-current={page === 'requests' ? 'page' : undefined} onClick={() => selectAccountAction(onSupport)}><HelpCircle size={16}/> Support</button>
            {isAdmin && <button type="button" aria-current={isSettings ? 'page' : undefined} onClick={() => selectAccountAction(onSettings)}><Settings2 size={16}/> Venue settings</button>}
          </div>
          <div className="site-account-signout">
            <button type="button" onClick={() => selectAccountAction(onSignOut)}><LogOut size={16}/> Sign out</button>
          </div>
        </section>}
      </div> : <button className="landing-account-link" onClick={onSignIn}>Sign in</button>}
    </div>
  </header>
}

export default function LandingPage({ user, isStaff, isAdmin, courts, hours, onBook, onSignIn, onSignOut, onMyBookings, onStaff, onSupport, onSettings }) {
  const landingPageRef = useRef(null)
  const activeCourts = courts.length || 2
  const opening = hours?.open_time ? formatTime(hours.open_time) : '6:00 AM'
  const closing = hours?.close_time ? formatTime(hours.close_time) : '1:00 AM'
  const closesNextDay = hours?.close_time && Number(hours.close_time.slice(0, 2)) <= Number((hours.open_time || '06:00').slice(0, 2))
  const hoursLabel = hours?.closed ? 'Closed today' : `${opening} – ${closing}${closesNextDay ? ' next day' : ''}`
  const amenities = [
    { icon: Armchair, label: 'Waiting area', detail: 'A place to settle in before a game.' },
    { icon: DoorOpen, label: 'Separate CR', detail: 'Convenience for players and guests.' },
    { icon: Coffee, label: 'Snack bar', detail: 'Refreshments available on site.' },
    { icon: Car, label: 'Parking', detail: '20 x 23 m parking space.' }
  ]
  const courtNames = courts.length ? courts.map(court => court.name) : ['Court 01', 'Court 02']

  useEffect(() => {
    const landingPage = landingPageRef.current
    if (!landingPage || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const revealTargets = landingPage.querySelectorAll('main > section, .landing-footer')
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return
        entry.target.classList.add('landing-revealed')
        observer.unobserve(entry.target)
      })
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' })

    landingPage.classList.add('landing-reveal-enabled')
    revealTargets.forEach(target => observer.observe(target))

    return () => {
      observer.disconnect()
      landingPage.classList.remove('landing-reveal-enabled')
      revealTargets.forEach(target => target.classList.remove('landing-revealed'))
    }
  }, [])

  return <div className="landing-page" id="top" ref={landingPageRef}>
    <PublicSiteHeader page="home" user={user} isStaff={isStaff} isAdmin={isAdmin} onBook={onBook} onSignIn={onSignIn} onSignOut={onSignOut} onMyBookings={onMyBookings} onSupport={onSupport} onStaff={onStaff} onSettings={onSettings}/>

    <main>
      <section className="landing-hero">
        <div className="landing-hero-copy">
          <span className="landing-eyebrow"><i/> POLOMOLOK · SOUTH COTABATO</span>
          <h1>Good games<br/>start <em>here.</em></h1>
          <p>Make time for a match at Pickle Me Court. Find an open time, choose your court, and book in just a few steps.</p>
          <div className="landing-hero-actions">
            <button className="landing-button" onClick={onBook}>Check availability <ArrowRight size={17}/></button>
            <a className="landing-text-link" href="#location">Find the court <MapPin size={16}/></a>
          </div>
          <div className="landing-trust-line"><span><i/> Live court schedule</span><span>Easy online booking</span></div>
        </div>
        <CourtArtwork/>
      </section>

      <section className="landing-facts" aria-label="Venue information">
        <div><span className="landing-fact-icon"><CalendarDays size={18}/></span><p><strong>{activeCourts} outdoor courts</strong><small>Choose the court that suits your game</small></p></div>
        <div><span className="landing-fact-icon"><Clock3 size={18}/></span><p><strong>{hoursLabel}</strong><small>Today's operating hours</small></p></div>
        <div><span className="landing-fact-icon landing-price-icon">₱</span><p><strong>₱150–₱225 / hour</strong><small>Rates depend on your selected time</small></p></div>
      </section>

      <section className="landing-section landing-about" id="about">
        <div className="landing-section-intro">
          <span className="landing-eyebrow">WELCOME TO PICKLE ME COURT</span>
          <h2>More than a court.<br/><em>Your next favorite game.</em></h2>
        </div>
        <div className="landing-about-copy">
          <p>Whether you're learning the game or meeting friends for a rally, Pickle Me Court makes it easy to get out and play.</p>
          <p>Check the live schedule, reserve a time that works for you, and enjoy a game in Polomolok.</p>
          <button className="landing-inline-link" onClick={onBook}>See available times <ArrowRight size={16}/></button>
        </div>
      </section>

      <section className="landing-section landing-courts-section" id="courts">
        <div className="landing-section-heading">
          <div><span className="landing-eyebrow">COURTS & RATES</span><h2>Pick your court.<br/><em>Plan your game.</em></h2></div>
          <p>Outdoor courts, with live availability and rates shown before you reserve.</p>
        </div>
        <div className="landing-court-grid">
          {courtNames.map((name, index) => <article className="landing-court-card" key={`${name}-${index}`}>
            <div className="landing-court-art" aria-hidden="true"><span className="court-art-line court-art-line-one"/><span className="court-art-line court-art-line-two"/><span className="court-art-net"/><span className="court-art-ball"/></div>
            <div className="landing-court-card-info"><div><span>OUTDOOR COURT {String(index + 1).padStart(2, '0')}</span><h3>{name}</h3></div><span className="landing-court-dot"><i/></span></div>
          </article>)}
        </div>
        <div className="landing-rate-note"><span className="landing-rate-mark">₱</span><p><strong>₱150–₱225 per hour</strong><small>Final rate varies by time. You'll see the price on the booking page.</small></p><button onClick={onBook} aria-label="Open court booking"><ArrowRight size={18}/></button></div>
      </section>

      <section className="landing-section landing-amenities-section" id="amenities">
        <div className="landing-section-heading">
          <div><span className="landing-eyebrow">MAKE YOURSELF AT HOME</span><h2>The little things<br/><em>make game day better.</em></h2></div>
          <p>Come for a game, stay comfortable before and after your time on court.</p>
        </div>
        <div className="landing-amenities-grid">
          {amenities.map(({ icon: Icon, label, detail }) => <article className="landing-amenity" key={label}>
            <span className="landing-amenity-icon"><Icon size={20}/></span><h3>{label}</h3><p>{detail}</p>
          </article>)}
        </div>
      </section>

      <section className="landing-book-cta">
        <div><span className="landing-eyebrow">YOUR COURT IS WAITING</span><h2>Ready to find your<br/><em>next open time?</em></h2><p>See live court availability and reserve a time that works for you.</p></div>
        <button className="landing-button" onClick={onBook}>Open court booking <ArrowRight size={17}/></button>
      </section>

      <section className="landing-location-section" id="location">
        <div className="landing-location-copy">
          <span className="landing-eyebrow">COME PLAY WITH US</span>
          <h2>Easy to find.<br/><em>Hard to leave.</em></h2>
          <p><MapPin size={18}/> Polomolok Sulit, South Cotabato</p>
          <a className="landing-button" href="https://www.google.com/maps/search/?api=1&query=6.23516%2C125.02147" target="_blank" rel="noreferrer">Get directions <ArrowUpRight size={17}/></a>
        </div>
        <div className="landing-map-wrap">
          <iframe title="Pickle Me Court location in Polomolok Sulit" src="https://www.google.com/maps?q=6.23516,125.02147&z=17&output=embed" loading="lazy" referrerPolicy="no-referrer-when-downgrade"/>
          <span className="landing-map-label"><MapPin size={16}/> Pickle Me Court</span>
        </div>
      </section>

      <section className="landing-section landing-faq-section" id="faq">
        <div className="landing-faq-heading"><span className="landing-eyebrow">GOOD TO KNOW</span><h2>A few quick<br/><em>answers.</em></h2><button className="landing-inline-link" onClick={onSupport}>Need more help? <ArrowRight size={16}/></button></div>
        <div className="landing-faq-list">
          <details><summary>How do I book a court?<span>+</span></summary><p>Open the court booking page, choose an available date and time, and follow the booking steps. Sign in when prompted to reserve.</p></details>
          <details><summary>Can I see the price before booking?<span>+</span></summary><p>Yes. Rates vary by time, and the schedule shows the applicable price before you submit your reservation.</p></details>
          <details><summary>How do I manage a booking?<span>+</span></summary><p>Sign in and open My bookings to view your reservations or send a request to the Pickle Me Court team.</p></details>
          <details><summary>What are today's opening hours?<span>+</span></summary><p>{hoursLabel}. Hours can vary by date, so check the live schedule when planning your visit.</p></details>
        </div>
      </section>
    </main>

    <footer className="landing-footer">
      <LandingBrand/>
      <span>Good games happen here. © {new Date().getFullYear()} Pickle Me Court</span>
      <div><a href="#faq">FAQs</a><button onClick={onSupport}>Support</button></div>
    </footer>
  </div>
}
