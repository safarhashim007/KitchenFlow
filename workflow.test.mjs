import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

process.env.KOT_DB = ':memory:'
process.env.KOT_DEMO = '1'
process.env.KOT_BILLING = '1'

const { handleRequest } = await import('./server.mjs')

let seq = 0
async function call(action, fields = {}, path = action ? '/api/action' : '/api/state', cookie = '') {
  const req = Readable.from(action ? [Buffer.from(JSON.stringify({ action, key: 'workflow-request-' + (++seq), ...fields }))] : [])
  req.url = path
  req.method = action ? 'POST' : 'GET'
  req.headers = { 'content-type': 'application/json', cookie }
  let status, body, headers = {}
  await handleRequest(req, {
    setHeader(k, v) { headers[k] = v },
    writeHead(s) { status = s },
    end(b) { body = JSON.parse(b) }
  })
  return { status, body, headers }
}

test('complete order-to-ticket-to-bill flow with mixed stations, discounts, tax, and queue safety', async () => {
  const login = await call('login', { username: 'admin', password: 'workflow-password-123' }, '/api/login')
  assert.equal(login.status, 200)
  const cookie = login.headers['Set-Cookie'].split(';')[0]
  const ok = async (action, fields = {}) => {
    const r = await call(action, fields, action ? '/api/action' : '/api/state', cookie)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }

  let s = await ok()
  assert.deepEqual(s.stations.map(st => st.name), ['Main', 'Tandoor', 'Chinese'])

  // Configure tax settings for UAE 5% inclusive VAT invoices
  await ok('taxSave', { trn: '100234567800003', address: 'Marina Promenade, Dubai' })

  // Mixed order across all 3 stations
  const mainItem = s.menu.find(m => m.station === 'Main' && m.active)
  const tandoorItem = s.menu.find(m => m.station === 'Tandoor' && m.active)
  const chineseItem = s.menu.find(m => m.station === 'Chinese' && m.active)
  assert.ok(mainItem && tandoorItem && chineseItem)

  const sendFields = {
    table: 1,
    items: [
      { id: mainItem.id, qty: 2, note: 'Less salt' },
      { id: tandoorItem.id, qty: 1, note: 'Extra crispy' },
      { id: chineseItem.id, qty: 1, note: 'No MSG' }
    ],
    key: 'mixed-order-dedupe-key'
  }
  const order = await ok('send', sendFields)
  // Duplicate submission key must return same order without extra tickets/jobs
  const duplicate = await ok('send', sendFields)
  assert.equal(duplicate.order, order.order)

  s = await ok()
  assert.equal(s.tickets.length, 3)
  assert.deepEqual(
    s.tickets.map(t => t.station).sort(),
    ['Chinese', 'Main', 'Tandoor']
  )
  assert.equal(s.jobs.length, 3)
  assert.ok(s.jobs.every(j => j.status === 'virtual' && j.created && j.dedupe_key))

  // Void one portion on the Main ticket -> creates 1 VOID ticket and 1 job
  const mainTicket = s.tickets.find(t => t.station === 'Main')
  await ok('void', { order: order.order, line: mainTicket.lines[0].id })
  await ok('ready', { ticket: mainTicket.id })

  s = await ok()
  assert.equal(s.tickets.length, 4)
  assert.equal(s.jobs.length, 4)

  // Verify subtotal after void
  const expectedSubtotal = mainItem.cents * 1 + tandoorItem.cents * 1 + chineseItem.cents * 1

  // Reject discount exceeding subtotal
  const badDisc = await call('discount', { order: order.order, cents: expectedSubtotal + 100, note: 'Too big' }, '/api/action', cookie)
  assert.equal(badDisc.status, 400)

  // Apply valid discount
  const discCents = 500
  const discRes = await ok('discount', { order: order.order, cents: discCents, note: 'Staff courtesy' })
  assert.equal(discRes.total, expectedSubtotal - discCents)

  // Reject stale expectedTotal
  const stalePay = await call('pay', { order: order.order, method: 'Card', expectedTotal: expectedSubtotal }, '/api/action', cookie)
  assert.equal(stalePay.status, 400)

  // Record confirmed Card payment (not gateway-charged)
  await ok('pay', { order: order.order, method: 'Card', expectedTotal: expectedSubtotal - discCents })

  s = await ok()
  const invoice = s.invoices.find(i => i.order_id === order.order)
  assert.ok(invoice)
  assert.equal(invoice.discount_cents, discCents)
  assert.equal(invoice.gross, expectedSubtotal - discCents)
  assert.equal(invoice.net + invoice.vat, invoice.gross)
  assert.equal(invoice.vat, Math.round(invoice.gross / 21))

  const receiptJob = s.jobs.find(j => j.dedupe_key === 'bill:' + order.order)
  assert.ok(receiptJob)
  assert.match(receiptJob.content, /Discount \(Staff courtesy\)/)
  assert.match(receiptJob.content, /not gateway-charged/)

  // Reprint creates linked job with retry_of
  await ok('retryPrint', { id: receiptJob.id })
  s = await ok()
  const reprintJob = s.jobs.find(j => j.retry_of === receiptJob.id)
  assert.ok(reprintJob)
  assert.match(reprintJob.content, /REPRINT OF JOB #/)
})
