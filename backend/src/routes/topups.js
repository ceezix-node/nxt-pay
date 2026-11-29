import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { supabaseAdmin } from '../lib/supabaseAdmin.js'
import { verifyFlutterwaveTransaction } from '../lib/flutterwave.js'
import { authenticate } from '../middleware/authenticate.js'

const router = Router()
router.use(authenticate)

const allowedDiscos = new Set((process.env.ELECTRICITY_DISCO_CODES || '').split(',').map(s => s.trim()).filter(Boolean))
const amountIsValid = amount => Number.isFinite(Number(amount)) && Number(amount) >= 100 && Number(amount) <= 1000000

// Create order before opening Flutterwave checkout. tx_ref is server-generated.
router.post('/', async (req, res, next) => {
  try {
    const { discoCode, meterNumber, meterType, amount } = req.body ?? {}
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey
    if (!discoCode || !allowedDiscos.has(String(discoCode))) return res.status(400).json({ error: 'Unsupported electricity distributor' })
    if (!/^\d{6,20}$/.test(String(meterNumber ?? ''))) return res.status(400).json({ error: 'Invalid meter number' })
    if (!['prepaid', 'postpaid'].includes(meterType)) return res.status(400).json({ error: 'Invalid meter type' })
    if (!amountIsValid(amount)) return res.status(400).json({ error: 'Amount must be between NGN 100 and NGN 1,000,000' })
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(String(idempotencyKey ?? ''))) return res.status(400).json({ error: 'A valid Idempotency-Key is required' })

    const existing = await supabaseAdmin.from('topup_orders').select('*').eq('user_id', req.user.id).eq('idempotency_key', idempotencyKey).maybeSingle()
    if (existing.error) throw existing.error
    if (existing.data) return res.status(200).json({ order: existing.data, reused: true })

    const txRef = `nxtpay-${randomUUID()}`
    const inserted = await supabaseAdmin.from('topup_orders').insert({
      user_id: req.user.id, disco_code: String(discoCode), meter_number: String(meterNumber), meter_type: meterType,
      amount: Number(amount).toFixed(2), currency: 'NGN', tx_ref: txRef, idempotency_key: idempotencyKey,
      status: 'pending_payment'
    }).select('*').single()
    if (inserted.error) {
      if (inserted.error.code === '23505') return res.status(409).json({ error: 'Idempotency key already used; retry with the same key to retrieve the order' })
      throw inserted.error
    }
    await supabaseAdmin.from('topup_events').insert({ order_id: inserted.data.id, actor_user_id: req.user.id, event_type: 'order_created' })
    return res.status(201).json({ order: inserted.data, reused: false })
  } catch (error) { return next(error) }
})

// Verify Flutterwave independently; never trust the client callback payload.
router.post('/:orderId/verify-payment', async (req, res, next) => {
  try {
    const { flutterwaveTransactionId } = req.body ?? {}
    if (!/^\d{1,30}$/.test(String(flutterwaveTransactionId ?? ''))) return res.status(400).json({ error: 'Flutterwave transaction ID is required' })

    const orderResult = await supabaseAdmin.from('topup_orders').select('*').eq('id', req.params.orderId).eq('user_id', req.user.id).single()
    if (orderResult.error || !orderResult.data) return res.status(404).json({ error: 'Top-up order not found' })
    const order = orderResult.data
    if (['vending_pending', 'vended'].includes(order.status)) return res.status(200).json({ order, vending: 'pending_provider_confirmation' })
    if (order.status !== 'pending_payment' && order.status !== 'payment_verified') return res.status(409).json({ error: `Order cannot be verified from status ${order.status}` })

    const verified = await verifyFlutterwaveTransaction(flutterwaveTransactionId)
    const verifiedAmount = Number(verified.amount)
    const exactAmount = Math.abs(verifiedAmount - Number(order.amount)) < 0.005
    const valid = verified.status === 'successful' && verified.currency === 'NGN' && verified.tx_ref === order.tx_ref && exactAmount
    if (!valid) {
      await supabaseAdmin.from('topup_events').insert({ order_id: order.id, actor_user_id: req.user.id, event_type: 'payment_verification_rejected', event_data: { gateway_status: verified.status, currency: verified.currency, tx_ref_match: verified.tx_ref === order.tx_ref, amount_match: exactAmount } })
      return res.status(402).json({ error: 'Payment could not be verified against this order' })
    }

    const payment = await supabaseAdmin.from('payment_attempts').insert({
      order_id: order.id, user_id: req.user.id, gateway_transaction_id: String(verified.id), tx_ref: order.tx_ref,
      amount: Number(order.amount).toFixed(2), currency: 'NGN', gateway_status: verified.status, verified: true, verified_at: new Date().toISOString()
    })
    if (payment.error?.code === '23505') {
      const duplicate = await supabaseAdmin.from('payment_attempts').select('order_id,user_id').eq('gateway_transaction_id', String(verified.id)).maybeSingle()
      if (duplicate.error) throw duplicate.error
      if (!duplicate.data || duplicate.data.order_id !== order.id || duplicate.data.user_id !== req.user.id) {
        return res.status(409).json({ error: 'This gateway transaction has already been associated with another order' })
      }
    } else if (payment.error) throw payment.error

    const updated = await supabaseAdmin.from('topup_orders').update({ status: 'vending_pending' }).eq('id', order.id).eq('status', 'pending_payment').select('*').maybeSingle()
    if (updated.error) throw updated.error
    const currentOrder = updated.data ?? (await supabaseAdmin.from('topup_orders').select('*').eq('id', order.id).single()).data
    await supabaseAdmin.from('topup_events').insert({ order_id: order.id, actor_user_id: req.user.id, event_type: 'payment_verified_vending_pending', event_data: { gateway_transaction_id: String(verified.id) } })

    // Provider vending is deliberately not claimed here: an actual distributor/aggregator adapter must be configured.
    return res.status(202).json({ order: currentOrder, payment: 'verified', vending: 'provider_not_configured', message: 'Payment verified. Electricity vending requires a configured provider integration.' })
  } catch (error) { return next(error) }
})

router.get('/', async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100)
    const result = await supabaseAdmin.from('topup_orders').select('id,disco_code,meter_number,meter_type,amount,currency,status,tx_ref,provider_order_ref,created_at,updated_at').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(limit)
    if (result.error) throw result.error
    return res.json({ orders: result.data })
  } catch (error) { return next(error) }
})

router.get('/:orderId', async (req, res, next) => {
  try {
    const result = await supabaseAdmin.from('topup_orders').select('id,disco_code,meter_number,meter_type,amount,currency,status,tx_ref,provider_name,provider_order_ref,provider_receipt,created_at,updated_at').eq('id', req.params.orderId).eq('user_id', req.user.id).single()
    if (result.error || !result.data) return res.status(404).json({ error: 'Top-up order not found' })
    return res.json({ order: result.data })
  } catch (error) { return next(error) }
})

export default router
