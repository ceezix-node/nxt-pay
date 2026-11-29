import ky from 'ky'
import { supabase } from './supabase'

const baseUrl = import.meta.env.VITE_API_URL

// Thin wrapper around the NXT backend HTTP API. Attaches the current
// Supabase-issued JWT as a bearer token on every request, matching the
// auth contract described for nxt-backend's `api` process.
export const nxtApi = ky.create({
  prefixUrl: baseUrl,
  timeout: 15000,
  hooks: {
    beforeRequest: [
      async (request) => {
        const { data } = await supabase.auth.getSession()
        const token = data.session?.access_token
        if (token) {
          request.headers.set('Authorization', `Bearer ${token}`)
        }
      }
    ]
  }
})

export async function fetchAccountBalance(accountId) {
  return nxtApi.get(`accounts/${accountId}/balance`).json()
}

export async function fetchTransactionHistory(accountId, { limit = 20 } = {}) {
  return nxtApi.get(`accounts/${accountId}/transactions`, {
    searchParams: { limit }
  }).json()
}


// Treat any gateway error (5xx) or network failure as "backend down"
export async function isBackendHealthy() {
  try {
    const res = await fetch(baseUrl.replace(/\/$/, '') + '/health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000)
    })
    return res.ok
  } catch {
    return false
  }
}

// Step 1: server creates the order and owns tx_ref + amount.
// `idempotencyKey` must be reused for retries of the SAME checkout and
// regenerated whenever the meter or amount changes.
export async function createTopUpOrder(
  { discoCode, meterNumber, meterType, amount },
  idempotencyKey
) {
  return nxtApi.post('topups', {
    json: { discoCode, meterNumber, meterType, amount },
    headers: { 'Idempotency-Key': idempotencyKey }
  }).json()
}

// Step 2: after Flutterwave reports success, the backend verifies the
// transaction with Flutterwave itself (never trusts this client).
export async function verifyTopUpPayment(orderId, flutterwaveTransactionId) {
  return nxtApi.post(`topups/${orderId}/verify-payment`, {
    json: { flutterwaveTransactionId: String(flutterwaveTransactionId) },
    timeout: 30000
  }).json()
}

export async function fetchTopUpOrder(orderId) {
  return nxtApi.get(`topups/${orderId}`).json()
}

// Payments that succeeded at Flutterwave but are not yet verified
// server-side. Keyed by orderId.
const KEY = 'nxt:pendingTopUps'
const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] } }
const write = (list) => localStorage.setItem(KEY, JSON.stringify(list))

export const savePendingTopUp = (p) => write([...read().filter(x => x.orderId !== p.orderId), p])
export const clearPendingTopUp = (orderId) => write(read().filter(x => x.orderId !== orderId))

export async function retryPendingTopUps() {
  for (const p of read()) {
    try {
      await verifyTopUpPayment(p.orderId, p.flutterwaveTransactionId)
      clearPendingTopUp(p.orderId)
    } catch (error) {
      // Order gone or tied to another account: retrying will never help.
      const status = error?.response?.status
      if (status === 404 || status === 409) clearPendingTopUp(p.orderId)
      // Anything else (network, 5xx, 402): keep for next time.
    }
  }
}
