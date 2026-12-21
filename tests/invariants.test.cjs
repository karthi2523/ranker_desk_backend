const {test} = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
Object.assign(process.env, {
  JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  DATABASE_URL: 'postgresql://localhost:1/unused',
  CASHFREE_ENV: 'SANDBOX',
  CASHFREE_APP_ID: 'cf_test_app',
  CASHFREE_SECRET_KEY: crypto.randomUUID(),
})
const gateway = require('../dist/utils/cashfree')
const {isHttpsProductionRequest} = require('../dist/utils/authCookie')
const db = { $transaction:async fn=>fn(db), $queryRaw:async()=>[],order:{},user:{},material:{},notification:{}}
require.cache[require.resolve('../dist/utils/prisma')] = {exports:{__esModule:true,default:db}}
const {syncCashfreeOrder,createPaymentOrder,handleCashfreeWebhook} = require('../dist/controllers/paymentController')

const orderId = 'RD_' + '1'.repeat(32)
const base = {
  id:'o', provider:'CASHFREE', providerOrderId:'cf_order_1', merchantOrderId:orderId,
  amount:10, amountInPaise:1000, currency:'INR', userId:'u', materialId:'m', status:'PENDING'
}
const paidOrder = { cf_order_id:'cf_order_1', order_id:orderId, order_status:'PAID', order_amount:10, order_currency:'INR' }
const paidPayment = { cf_payment_id:'cf_pay_1', order_id:orderId, payment_status:'SUCCESS', payment_amount:10, payment_currency:'INR', payment_group:'upi' }

function response(){
  return {status(n){this.code=n;return this},json(data){this.data=data;return this}}
}
function fixture(t, remoteOrder, remotePayments = [paidPayment], row = {}) {
  const order = {...base, ...row}
  const stub = (obj,method,fn)=>{
    if(!obj[method]) obj[method]=()=>{throw Error('Missing stub')}
    return t.mock.method(obj,method,fn)
  }
  stub(gateway,'fetchCashfreeOrder',async()=>remoteOrder)
  stub(gateway,'fetchCashfreeOrderPayments',async()=>remotePayments)
  stub(db.order,'findUniqueOrThrow',async()=>order)
  stub(db.order,'findFirst',async({where})=>where.status==='COMPLETED'?null:order)
  stub(db.order,'updateMany',async({data})=>{Object.assign(order,data);return {count:1}})
  stub(db.order,'create',async()=>({...order}))
  stub(db.order,'update',async()=>order)
  stub(db.order,'delete',async()=>order)
  stub(db.user,'findUnique',async()=>({id:'u',email:'student@example.org',name:'Student',phone:'9876543210'}))
  stub(db.material,'findFirst',async()=>({price:10}))
  stub(db.material,'findUnique',async()=>({id:'m',title:'Study',price:10,isActive:true}))
  stub(db.notification,'createMany',async()=>({count:1}))
  stub(db.user,'findMany',async()=>[])
  stub(gateway,'createCashfreeOrder',async()=>({cf_order_id:'cf_new',order_id:orderId,order_status:'ACTIVE',payment_session_id:'session_new'}))
  return order
}

for (const [name, orderPatch, payments] of [
  ['wrong cf_order_id', { cf_order_id: 'other' }, [paidPayment]],
  ['wrong merchant order_id', { order_id: 'different' }, [paidPayment]],
  ['missing payment attempt', {}, []],
  ['no payment ID', {}, [{ ...paidPayment, cf_payment_id: undefined }]],
  ['wrong order currency', { order_currency: 'USD' }, [paidPayment]],
  ['wrong payment currency', {}, [{ ...paidPayment, payment_currency: 'USD' }]],
  ['incomplete payment attempt', {}, [{ ...paidPayment, payment_status: 'PENDING' }]],
  ['wrong order amount', { order_amount: 1 }, [paidPayment]],
  ['wrong payment amount', {}, [{ ...paidPayment, payment_amount: 1 }]],
]) test('reject ' + name, async t => {
  const order = fixture(t, { ...paidOrder, ...orderPatch }, payments)
  assert.equal((await syncCashfreeOrder({ ...order })).status, 'MISMATCH')
  assert.notEqual(order.status, 'COMPLETED')
})

test('expired Cashfree order transitions to EXPIRED without granting access', async t => {
  const order = fixture(t, { ...paidOrder, order_status: 'EXPIRED' }, [])
  const result = await syncCashfreeOrder({ ...order })
  assert.equal(result.status, 'EXPIRED')
  assert.equal(order.status, 'EXPIRED')
})

test('user dropped payment on ACTIVE order transitions to CANCELLED', async t => {
  const order = fixture(
    t,
    { ...paidOrder, order_status: 'ACTIVE' },
    [{ ...paidPayment, payment_status: 'USER_DROPPED' }]
  )
  const result = await syncCashfreeOrder({ ...order })
  assert.equal(result.status, 'CANCELLED')
  assert.equal(order.status, 'CANCELLED')
})

test('active order with no payment attempts remains PENDING', async t => {
  const order = fixture(t, { ...paidOrder, order_status: 'ACTIVE' }, [])
  const result = await syncCashfreeOrder({ ...order })
  assert.equal(result.status, 'PENDING')
  assert.equal(order.status, 'PENDING')
})

test('legacy PhonePe orders are preserved without calling Cashfree', async t => {
  const order = fixture(t, null, [], { provider: 'PHONEPE', status: 'COMPLETED' })
  const result = await syncCashfreeOrder({ ...order })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(gateway.fetchCashfreeOrder.mock.callCount(), 0)
  assert.equal(gateway.fetchCashfreeOrderPayments.mock.callCount(), 0)
})

test('stale pending status cannot reopen a terminal order', async t => {
  const order = fixture(t, { ...paidOrder, order_status: 'ACTIVE' }, [], { status: 'FAILED' })
  assert.equal((await syncCashfreeOrder({ ...order })).status, 'FAILED')
})

test('no second checkout while provider is pending', async t => {
  fixture(t, { ...paidOrder, order_status: 'ACTIVE' }, [])
  const res = response()
  await createPaymentOrder({ user:{userId:'u'}, body:{materialId:'m'} }, res)
  assert.equal(gateway.createCashfreeOrder.mock.callCount(), 0)
  assert.equal(res.code, 409)
  assert.equal(res.data.status, 'PENDING')
})

test('provider outage preserves pending state', async t => {
  const order = fixture(t, null, [])
  gateway.fetchCashfreeOrder.mock.mockImplementation(async () => { throw Error('outage') })
  await createPaymentOrder({ user:{userId:'u'}, body:{materialId:'m'} }, response())
  assert.equal(order.status, 'PENDING')
  assert.equal(gateway.createCashfreeOrder.mock.callCount(), 0)
})

test('refund webhook confirmation revokes completed access', async t => {
  const order = fixture(t, paidOrder, [paidPayment], { status: 'COMPLETED' })
  const refundPayload = { order_id: order.merchantOrderId, refund_id: 'ref_1' }
  t.mock.method(gateway, 'verifyCashfreeWebhookSignature', () => ({
    type: 'REFUND_STATUS_WEBHOOK',
    object: { data: { refund: refundPayload } },
  }))
  t.mock.method(gateway, 'fetchCashfreeRefund', async () => ({
    order_id: order.merchantOrderId,
    refund_id: 'ref_1',
    refund_currency: 'INR',
    refund_status: 'SUCCESS',
    refund_amount: 10,
  }))
  const res = response()
  await handleCashfreeWebhook({ header: () => 'sig', body: Buffer.from('{}') }, res)
  assert.equal(res.code, 200)
  assert.equal(order.status, 'REFUNDED')
})

test('production cookie always secure', () => {
  const prev = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = 'production'
    assert.equal(isHttpsProductionRequest({ header: () => undefined, protocol: 'http' }), true)
  } finally {
    if (prev) process.env.NODE_ENV = prev
    else delete process.env.NODE_ENV
  }
})

test('paise fits PostgreSQL Int', () => assert.throws(() => gateway.rupeesToPaise(21474836.48)))

test('uncertain checkout creation retains the payment record', async t => {
  fixture(t, null, [])
  db.order.findFirst.mock.mockImplementation(async () => null)
  gateway.createCashfreeOrder.mock.mockImplementation(async () => { throw Error('timeout') })
  const res = response()
  await createPaymentOrder({ user:{userId:'u'}, body:{materialId:'m'} }, res)
  assert.equal(res.code, 502)
  assert.equal(db.order.delete.mock.callCount(), 0)
})

test('create response cannot overwrite a callback that already settled', async t => {
  fixture(t, null, [])
  db.order.findFirst.mock.mockImplementation(async () => null)
  const res = response()
  await createPaymentOrder({ user:{userId:'u'}, body:{materialId:'m'} }, res)
  assert.equal(res.code, 200)
  assert.equal(res.data.paymentSessionId, 'session_new')
  assert.equal(db.order.update.mock.callCount(), 0)
  assert.equal(db.order.updateMany.mock.calls[0].arguments[0].where.status, 'PENDING')
})

test('protected document is never a public demo', async t => {
  const fs = require('node:fs')
  const {getDemo} = require('../dist/controllers/materialController')
  db.material.findUnique = async () => ({ isActive: true, demoPath: 'secure/file.pdf' })
  const check = t.mock.method(fs, 'existsSync', () => false)
  await getDemo({ params: { id: 'm' } }, response())
  assert.equal(check.mock.callCount(), 0)
})

test('client-supplied amount and cancelled flag rejected', () => {
  const {validate} = require('../dist/middleware/validate')
  const res1 = response()
  validate({ method:'POST', path:'/payment/create-order', body:{materialId:'m', amount:'1'}, is:()=>false }, res1, () => {})
  assert.equal(res1.code, 400)
  const res2 = response()
  validate({ method:'POST', path:'/payment/verify', body:{merchantOrderId:orderId, cancelled:true}, is:()=>false }, res2, () => {})
  assert.equal(res2.code, 400)
})

test('missing origin on a cookie-only browser mutation is forbidden', async t => {
  const app = require('../dist/index').default
  const server = app.listen(0, '127.0.0.1')
  await require('node:events').once(server, 'listening')
  t.after(() => server.close())
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/logout', { method:'POST', headers:{cookie:'token=fixture'} })
  assert.equal(res.status, 403)
})

test('password replacement cannot consume a challenge outside the write transaction', async t => {
  const {completePasswordChange} = require('../dist/controllers/authController')
  const {otpDigest} = require('../dist/utils/jwt')
  const email = 'user@example.org'
  db.user.findUnique = async () => ({ email })
  db.user.update = () => null
  db.session = { updateMany: () => null }
  db.otp = { findFirst: async () => ({ email, id:'otp', code:otpDigest(email,'password','123456'), expiresAt:new Date(Date.now()+60000) }), delete:async()=>{}, deleteMany:async()=>({count:1}) }
  const tx = t.mock.method(db, '$transaction', async fn => typeof fn === 'function' ? fn(db) : null)
  const res = response()
  res.clearCookie = () => {}
  await completePasswordChange({ body:{newPassword:'new-test-password', code:'123456'}, user:{userId:'u'}, header:()=>null, protocol:'http' }, res)
  assert.equal(tx.mock.callCount(), 1)
  assert.equal(res.data?.message, 'Password updated successfully')
})

test('binary upload validation catches incorrect PDF content before custom cover', async () => {
  const {validateProduct} = require('../dist/middleware/validate')
  const res = response()
  res.once = () => {}
  const files = { secureFile: [{ path: __filename, mimetype: 'application/pdf' }] }
  await validateProduct({ body:{price:1, title:'x'}, method:'POST', files }, res, () => {})
  assert.equal(res.code, 415)
})

test('password check rejects bcrypt input beyond 72 bytes', () => {
  const {validate} = require('../dist/middleware/validate')
  const res = response()
  validate({ method:'POST', path:'/auth/login', body:{email:'test@example.org', password:'x'.repeat(73)}, is:()=>false }, res, () => {})
  assert.equal(res.code, 400)
})

test('bad credentials are throttled by account independently of IP', async t => {
  const app = require('../dist/index').default
  const server = app.listen(0, '127.0.0.1')
  await require('node:events').once(server, 'listening')
  t.after(() => server.close())
  db.user.findUnique = async () => null
  let result
  for (let i = 0; i < 11; i++) {
    result = await fetch('http://127.0.0.1:' + server.address().port + '/api/auth/login', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({email:'test@example.org', password:'invalid'})
    })
  }
  assert.equal(result.status, 429)
})

test('reject invalid or missing purchase IDs without writing', () => {
  const {validate} = require('../dist/middleware/validate')
  const res = response()
  validate({ method:'POST', path:'/payment/create-order', body:{materialId:'    '}, is:()=>false }, res, () => {})
  assert.equal(res.code, 400)
})

test('unrelated body fields cannot pass through product validation as filters', () => {
  const {validateProduct} = require('../dist/middleware/validate')
  const res = response()
  return Promise.resolve(validateProduct({ body:{price:'5', title:'Demo', tags:'[]', fileMetadata:'[{"originalFilename":"foo","sortOrder":"bad"}]'}, method:'POST' }, res, () => {})).then(() => assert.equal(res.code, 400))
})

test('free order rejected if price changed before insert', async t => {
  fixture(t, null, [])
  const {createOrder} = require('../dist/controllers/orderController')
  db.material.findUnique.mock.mockImplementation(async () => ({ price: 0, isActive: true, title: 'Book' }))
  db.order.findFirst.mock.mockImplementation(async () => null)
  db.material.findFirst.mock.mockImplementation(async () => null)
  const res = response()
  await createOrder({ user:{userId:'u'}, body:{materialId:'m'} }, res)
  assert.equal(db.order.create.mock.callCount(), 0)
  assert.equal(res.code, 409)
})

test('missing Resend configuration is handled for post-purchase invoices', async () => {
  process.env.RESEND_FROM_EMAIL = ''
  process.env.RESEND_API_KEY = ''
  const mail = require('../dist/utils/email')
  await assert.doesNotReject(mail.sendInvoiceEmail('user@example.org', 'Test', 'o', 'Book', 0, new Date()))
})

test('incomplete remote evidence does not release a live checkout for a second charge', async t => {
  const order = fixture(t, paidOrder, [])
  await syncCashfreeOrder({ ...order })
  assert.equal(order.status, 'PENDING')
})

test('rapid checkout after pending provider error does not delete or create another order', async t => {
  const order = fixture(t, { ...paidOrder, order_status: 'ACTIVE' }, [])
  await createPaymentOrder({ user:{userId:'u'}, body:{materialId:'m'} }, response())
  assert.equal(order.status, 'PENDING')
  assert.equal(gateway.createCashfreeOrder.mock.callCount(), 0)
})

test('future expiry and HTTPS are enforced on production login cookies', () => {
  const {setAuthCookie} = require('../dist/utils/authCookie')
  const original = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = 'production'
    let options
    setAuthCookie({ secure: false }, { cookie: (_n, _v, o) => { options = o } }, 'test')
    assert.deepEqual(options, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 900000 })
  } finally {
    if (original) process.env.NODE_ENV = original
    else delete process.env.NODE_ENV
  }
})

test('unknown provider state with exact amount does not grant access', async t => {
  const order = fixture(t, { ...paidOrder, order_status: 'UNKNOWN' }, [paidPayment])
  assert.equal((await syncCashfreeOrder({ ...order })).status, 'PENDING')
})
