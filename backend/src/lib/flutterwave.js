const FLW_BASE = 'https://api.flutterwave.com/v3'

export async function verifyFlutterwaveTransaction(transactionId) {
  const secret = process.env.FLUTTERWAVE_SECRET_KEY
  if (!secret) throw new Error('Flutterwave server secret is not configured')
  if (!/^\d{1,30}$/.test(String(transactionId))) throw new Error('Invalid Flutterwave transaction ID')

  const response = await fetch(`${FLW_BASE}/transactions/${encodeURIComponent(transactionId)}/verify`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000)
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || body?.status !== 'success' || !body?.data) {
    const err = new Error('Flutterwave verification failed')
    err.statusCode = 502
    throw err
  }
  return body.data
}
