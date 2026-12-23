const paymentModes = ['cash', 'bank_transfer', 'e_wallet', 'gateway', 'other']

export const paymentModeLabels = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  e_wallet: 'E-wallet',
  gateway: 'Online gateway',
  other: 'Other',
}

export function getPaymentMode(provider) {
  const value = String(provider || '').trim().toLowerCase().replaceAll('_', ' ')
  const recorded = value.startsWith('staff recorded:')
  const method = recorded ? value.slice('staff recorded:'.length) : value

  if (/\bcash\b/.test(method)) return 'cash'
  if (/\bbank\b|\btransfer\b|\bbrankas\b/.test(method)) return 'bank_transfer'
  if (/\bwallet\b|\bgcash\b|\bmaya\b|\bpaymaya\b|\bgrab pay\b|\bshopee pay\b/.test(method)) return 'e_wallet'
  return recorded ? 'other' : 'gateway'
}

export function summarizeConfirmedPayments(payments) {
  const modeTotals = Object.fromEntries(paymentModes.map(mode => [mode, 0]))
  const modeCounts = Object.fromEntries(paymentModes.map(mode => [mode, 0]))
  let totalCents = 0
  let count = 0

  for (const payment of payments) {
    if (payment.status !== 'CONFIRMED') continue
    const amount = Number(payment.amount)
    if (!Number.isFinite(amount)) continue
    const cents = Math.round(amount * 100)
    const mode = getPaymentMode(payment.provider)
    totalCents += cents
    modeTotals[mode] += cents
    modeCounts[mode] += 1
    count += 1
  }

  return {
    count,
    total: totalCents / 100,
    modes: Object.fromEntries(paymentModes.map(mode => [mode, {
      amount: modeTotals[mode] / 100,
      count: modeCounts[mode],
    }])),
  }
}
