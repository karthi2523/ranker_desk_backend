const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const paths = require('../openapi.json').paths
const random = () => crypto.randomBytes(16).toString('hex')

test('route inventory', () => {
  assert.equal(Object.values(paths).flatMap(Object.keys).length,46)
})

test('HTTP contracts with isolated PostgreSQL', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const target = new URL(process.env.TEST_DATABASE_URL)
  assert.ok(['127.0.0.1','localhost'].includes(target.hostname) &&
    (target.pathname.endsWith('_test') || (target.port==='55439' && target.username==='qa')))
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'test@example.org', SMTP_PASSWORD: random(), DATABASE_URL: target.href, JWT_SECRET: random(),
    CASHFREE_ENV: 'SANDBOX', CASHFREE_APP_ID: 'cf_test_app', CASHFREE_SECRET_KEY: random(),
    FRONTEND_URL: 'http://127.0.0.1:3199',
    STORAGE_ROOT: fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'ranker-'))
  })
  let code, mockOrder, mockCfOrder, mockPayments = [], createdOrders = 0
  const mail = require('../dist/utils/email')
  mail.sendOtpEmail = async (_,otp) => { code = otp }
  mail.sendInvoiceEmail = async () => {}
  const cashfree = require('../dist/utils/cashfree')
  cashfree.createCashfreeOrder = async data => {
    createdOrders++
    const cfOrderId = 'cf_order_' + random()
    mockOrder = { ...data, cfOrderId }
    mockCfOrder = {
      cf_order_id: cfOrderId,
      order_id: data.merchantOrderId,
      order_status: 'ACTIVE',
      order_amount: data.amountInPaise / 100,
      order_currency: 'INR',
      payment_session_id: 'session_test_' + createdOrders
    }
    mockPayments = []
    return mockCfOrder
  }
  cashfree.fetchCashfreeOrder = async orderId => {
    assert.equal(orderId, mockOrder.merchantOrderId)
    return mockCfOrder
  }
  cashfree.fetchCashfreeOrderPayments = async orderId => {
    assert.equal(orderId, mockOrder.merchantOrderId)
    return mockPayments
  }
  const origVerifyWebhook = cashfree.verifyCashfreeWebhookSignature
  process.env.CORS_ORIGINS = 'http://127.0.0.1:3199'
  const db = require('../dist/utils/prisma').default
  const server = require('../dist/index').default.listen(0,'127.0.0.1')
  await require('node:events').once(server,'listening')
  t.after(async () => { server.close(); await db.$disconnect() })
  const base = 'http://127.0.0.1:'+server.address().port
  let origin = base
  if (process.env.TEST_FRONTEND_DIR) {
    const cwd = process.env.TEST_FRONTEND_DIR
    const next = require('node:child_process').spawn(process.execPath,
      ['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3199'], {
        cwd, windowsHide: true, stdio: ['ignore','pipe','inherit'],
        env: {...process.env, NEXT_PUBLIC_API_URL: base+'/api'}
      })
    t.after(() => next.kill())
    await new Promise((resolve,reject) => {
      next.once('exit', () => reject(new Error('Next startup failed')))
      next.stdout.on('data', data => { if (/Ready/i.test(String(data))) resolve() })
    })
    origin = 'http://127.0.0.1:3199'
    await require('node:util').promisify(require('node:child_process').execFile)(
      process.execPath, ['--test','tests/routes.test.mjs'], {cwd,windowsHide:true,env:{...process.env,TEST_ORIGIN:origin}})
    t.diagnostic('Next route tests passed')
  }
  async function call(method,path,status,token,data,extra={}) {
    const form = data instanceof FormData
    const response = await fetch((path.startsWith('/api/') ? origin : base)+path,{method,headers:{
      ...(token ? {authorization:'Bearer '+token} : {}),
      ...(data && !form ? {'content-type':'application/json'} : {}),...extra
    },body: form ? data : JSON.stringify(data)})
    if (status===206) assert.ok(response.headers.get('content-range'))
    const result = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.arrayBuffer()
    assert.ok([status].flat().includes(response.status),method+' '+path+' expected '+status+' got '+response.status+' '+(result.message||''))
    if (result.accessToken) {
      const cookieHeader = response.headers.get('set-cookie') || ''
      assert.ok(cookieHeader.includes('token='+result.accessToken) && /HttpOnly/i.test(cookieHeader) && /SameSite=Lax/i.test(cookieHeader))
      assert.equal(response.headers.get('cache-control'),'private, no-store')
    }
    assert.ok(!result.passwordHash && !result.tokenHash)
    return result
  }
  const get=(p,token,status=200,h)=>call('GET',p,status,token,undefined,h)
  const post=(p,data,token,status=200)=>call('POST',p,status,token,data)
  const auth='/api/auth/', m='/api/materials', p='/api/packages', orders='/api/orders'
  await get('/')
  await get('/',null,403,{Origin:'https://unlisted.invalid'})
  await get('/storage/secure/missing',null,404)
  for (const [path,methods] of Object.entries(paths)) for (const [method,op] of Object.entries(methods)) {
    if (path === '/api/payment/webhook') {
      await call('POST',path,401,null,{merchantOrderId:'missing'})
      continue
    }
    if (op.security?.length===1 || (method==='post' && !op.security?.length))
      await call(method.toUpperCase(),path.replace(/\{\w+\}/g,'unknown'),op.security.length ? 401 : 400,null,
        method==='post' && [orders,'/api/payment/create-order','/api/payment/verify'].includes(path) ? {materialId:'unknown'} : ['post','put','patch'].includes(method) ? {materialId:'unknown',eventType:'test',currentPassword:'test',newPassword:'longpassword',code:'123456'} : undefined)
  }
  const credentials = {email:random()+'@example.org',password:random(),deviceFingerprint:'a'}
  const user = await post(auth+'register',credentials,null,201)
  await post(auth+'resend-otp',{email:credentials.email})
  await post(auth+'verify-login-2fa',{email:credentials.email,code},null,403)
  const verified = await post(auth+'verify-otp',{email:credentials.email,code,deviceFingerprint:credentials.deviceFingerprint})
  assert.equal(verified.user.role,'USER')
  assert.equal((await get(auth+'me',verified.accessToken)).id,user.userId)
  await post(auth+'verify-otp',{email:credentials.email,code},null,400)
  const first = (await post(auth+'login',credentials)).accessToken
  const other = {...credentials,deviceFingerprint:'b'}
  await post(auth+'login',other,null,403)
  const token = (await post(auth+'login',{...other,forceLogin:true})).accessToken
  await get(auth+'me',first,401)
  await get(auth+'me',token)
  const cookie = {cookie:'token='+token}
  await get(auth+'me',null,200,cookie)
  await call('PUT',auth+'update-profile',403,null,{name:'Rejected'},cookie)
  await call('PUT',auth+'update-profile',200,null,{name:'Student'},{...cookie,origin:'http://127.0.0.1:3199'})
  await call('PUT',auth+'update-profile',200,token,{name:'Student'})
  await get(auth+'users',token,403)
  const admin = {...credentials,email:random()+'@example.org'}
  await db.user.create({data:{email:admin.email,role:'ADMIN',isVerified:true,passwordHash:await require('bcryptjs').hash(admin.password,10)}})
  assert.ok((await post(auth+'login',admin)).require2FA)
  const a = (await post(auth+'verify-login-2fa',{email:admin.email,code})).accessToken
  await require('./notifications.cjs')({db,call,get,post,token,a,admin,user})
  await get(auth+'users',a)
  await get(m+'/admin',a)
  const pdf = await require('pdf-lib').PDFDocument.create()
  pdf.addPage().drawText('First page', {x:50, y:650})
  const blob = new Blob([await pdf.save()],{type:'application/pdf'})
  function upload(pkg,price) {
    const form = new FormData()
    form.set('price',price)
    form.set('title','Test')
    form.set(pkg?'files':'secureFile',blob,'test.pdf')
    if(!pkg) form.set('demoFile',blob,'demo.pdf')
    return form
  }
  const batch = random()
  await db.user.createMany({data:Array.from({length:202},(_,i)=>({
    email:batch+i+'@example.org',passwordHash:'disabled',isVerified:i!==201
  }))})
  const mat = await post(m,upload(false,'10'),a,201)
  const draft = upload(true,'0')
  draft.set('visibility','DRAFT')
  const pack = await post(p,draft,a,201)
  assert.equal(await db.notification.count({where:{referenceId:pack.id}}),0)
  await call('PATCH',p+'/'+pack.id,200,a,{visibility:'PUBLIC'})
  for (const [category,resource] of [['MATERIAL',mat],['PACKAGE',pack]]) {
    const where = {category,referenceId:resource.id}
    assert.equal(await db.notification.count({where:{...where,user:{email:{startsWith:batch}}}}),201)
    assert.equal(await db.notification.count({where:{...where,user:{role:'ADMIN'}}}),0)
    assert.equal(await db.notification.count({where:{...where,user:{isVerified:false}}}),0)
    assert.equal(await db.notification.count({where:{...where,userId:user.userId}}),1)
  }
  const mid = m+'/'+mat.id, pid = p+'/'+pack.id
  const {createCanvas,loadImage} = require('@napi-rs/canvas')
  const custom = createCanvas(80,40)
  custom.getContext('2d').fillRect(0,0,80,40)
  const png = new Blob([await custom.encode('png')],{type:'image/png'})
  async function checkCover(url) {
    assert.match(url,/^\/storage\/packages\/thumbnails\/.*\.webp$/)
    const img = await loadImage(Buffer.from(await get(url)))
    assert.ok(img.width<=480 && img.height<=560)
    return img
  }
  const auto = await checkCover(mat.thumbnail)
  assert.ok(auto.height>auto.width)
  await checkCover(pack.packageFiles[0].thumbnail)
  assert.equal((await get(p)).find(x=>x.id===pack.id).thumbnail,pack.packageFiles[0].thumbnail)
  const replace = new FormData()
  replace.append('thumbnail',png,'custom.png')
  const updated = await call('PATCH',mid,200,a,replace)
  assert.equal((await checkCover(updated.thumbnail)).width,80)
  await get(mat.thumbnail,null,404)
  const bad = upload(false,'10')
  bad.set('thumbnail',new Blob(['bad'],{type:'image/png'}),'invalid.png')
  await post(m,bad,a,415)
  const extra = upload(true,'12')
  extra.append('fileMetadata',JSON.stringify([{originalFilename:'test.pdf',hasThumbnail:true}]))
  extra.append('fileThumbnails',png,'file.png')
  const extraPkg=await post(p,extra,a,201)
  assert.equal((await checkCover(extraPkg.packageFiles[0].thumbnail)).width,80)
  await call('DELETE',p+'/'+extraPkg.id,200,a)
  await get(m)
  await get(m+'?limit=0',null,400)
  assert.equal((await get(m+'?page=1&limit=1&sort=asc&q=test')).length,1)
  await get(p)
  await get(mid+'/demo')
  await get('/storage/'+mat.filePath,null,404)
  await get(mid,token)
  await get(mid+'/stream',token,403)
  await call('PATCH',mid,400,a,{price:-1})
  await call('PATCH',mid,200,a,{price:10,title:'Paid'})
  await call('PATCH',mid+'/toggle',200,a)
  await call('PATCH',mid+'/toggle',200,a)
  await call('PATCH',pid,200,a,{visibility:'PRIVATE'})
  await get(pid,token,404)
  const adminCatalog=await get(p,null,200,{cookie:'token='+a})
  assert.ok(adminCatalog.some(entry=>entry.id===pack.id),'Cookie-authenticated admin must see private packages')
  assert.ok(!(await get(p,null,200,cookie)).some(entry=>entry.id===pack.id))
  await call('PATCH',pid,200,a,{visibility:'PUBLIC'})
  const file = p+'/files/'+(await get(pid,token)).files[0].id+'/stream'
  await get(file,token,403)
  await post(orders,{packageId:pack.id},token,201)
  await get(file,token,206,{Range:'bytes=0-9'})
  await get(file,token,416,{Range:'bytes=999999-1000000'})
  const item = {materialId:mat.id}
  await post(orders,item,token,402)
  // Reject tampered numeric amount from frontend
  await post('/api/payment/create-order',{...item,amount:1},token,400)
  // Create Cashfree order strictly from DB price (₹10 = 1000 paise)
  const simultaneous = await Promise.all([1,2].map(()=>post('/api/payment/create-order',item,token,[200,409])))
  const created=simultaneous.find(result=>result.paymentSessionId)
  assert.ok(created)
  assert.equal(simultaneous[0].merchantOrderId,simultaneous[1].merchantOrderId)
  assert.equal(createdOrders,1)
  await post('/api/payment/create-order',item,token,409)
  assert.equal(createdOrders,1)
  assert.match(created.merchantOrderId,/^RD_[a-f0-9]{32}$/)
  assert.equal(created.currency,'INR')
  assert.equal(created.amountInPaise,1000)
  assert.equal(mockOrder.amountInPaise,1000)
  // Another user cannot verify or check status of this order
  await post('/api/payment/verify',{merchantOrderId:created.merchantOrderId},a,404)
  await get('/api/payment/status/'+created.merchantOrderId,a,404)
  // Pending status does not grant access
  assert.equal((await post('/api/payment/verify',{merchantOrderId:created.merchantOrderId},token,202)).status,'PENDING')
  assert.equal((await get('/api/payment/status/'+created.merchantOrderId,token,202)).status,'PENDING')
  await get(mid+'/stream',token,403)
  // Cancelled (USER_DROPPED) status does not grant access
  mockPayments = [{cf_payment_id:'cf_drop_'+random(),order_id:mockOrder.merchantOrderId,payment_status:'USER_DROPPED',payment_amount:10,payment_currency:'INR',payment_group:'upi'}]
  assert.equal((await post('/api/payment/verify',{merchantOrderId:created.merchantOrderId},token,200)).status,'CANCELLED')
  await get(mid+'/stream',token,403)
  // Expired retry uses a new provider reference
  const expRetry = await post('/api/payment/create-order',item,token,200)
  mockCfOrder = {...mockCfOrder,order_status:'EXPIRED'}
  assert.equal((await post('/api/payment/verify',{merchantOrderId:expRetry.merchantOrderId},token,200)).status,'EXPIRED')
  await get(mid+'/stream',token,403)
  // A failed retry uses a new provider reference
  const retry = await post('/api/payment/create-order',item,token,200)
  mockPayments = [{cf_payment_id:'cf_fail_'+random(),order_id:mockOrder.merchantOrderId,payment_status:'FAILED',payment_amount:10,payment_currency:'INR',payment_group:'upi'}]
  assert.equal((await post('/api/payment/verify',{merchantOrderId:retry.merchantOrderId},token,200)).status,'FAILED')
  await get(mid+'/stream',token,403)
  // Amount mismatch does not grant access
  const created2 = await post('/api/payment/create-order',item,token,200)
  assert.notEqual(created2.merchantOrderId,created.merchantOrderId)
  mockCfOrder = {...mockCfOrder,order_status:'PAID',order_amount:1}
  mockPayments = [{cf_payment_id:'cf_bad_'+random(),order_id:mockOrder.merchantOrderId,payment_status:'SUCCESS',payment_amount:1,payment_currency:'INR',payment_group:'upi'}]
  await post('/api/payment/verify',{merchantOrderId:created2.merchantOrderId},token,409)
  await get(mid+'/stream',token,403)
  await post('/api/payment/create-order',item,token,409)
  mockCfOrder = {...mockCfOrder,order_status:'EXPIRED',order_amount:10}
  mockPayments = []
  assert.equal((await post('/api/payment/verify',{merchantOrderId:created2.merchantOrderId},token)).status,'EXPIRED')
  // Valid HMAC webhook reconciles order authoritatively when Cashfree reports PAID + exact INR amount
  const created3 = await post('/api/payment/create-order',item,token,200)
  const okPaymentId = 'cf_ok_'+random()
  mockCfOrder = {...mockCfOrder,order_status:'PAID',order_amount:10}
  mockPayments = [{cf_payment_id:okPaymentId,order_id:mockOrder.merchantOrderId,payment_status:'SUCCESS',payment_amount:10,payment_currency:'INR',payment_group:'upi'}]
  const whRaw = JSON.stringify({type:'PAYMENT_SUCCESS_WEBHOOK',data:{order:{order_id:created3.merchantOrderId}}})
  const whTs = String(Date.now())
  const whSig = crypto.createHmac('sha256',process.env.CASHFREE_SECRET_KEY).update(whTs+whRaw).digest('base64')
  const whBad = await fetch(base+'/api/payment/webhook',{method:'POST',headers:{'content-type':'application/json','x-webhook-timestamp':whTs,'x-webhook-signature':'invalid'},body:whRaw})
  assert.equal(whBad.status,401)
  const service = require('../dist/services/notifications')
  const original = service.notifyOrder
  const pending = await db.order.findFirstOrThrow({where:{merchantOrderId:created3.merchantOrderId}})
  try {
    service.notifyOrder = async (...args) => {
      await original(...args)
      throw new Error('Simulated notification failure')
    }
    await post('/api/payment/verify',{merchantOrderId:created3.merchantOrderId},token,500)
  } finally {
    service.notifyOrder = original
  }
  assert.equal((await db.order.findUniqueOrThrow({where:{id:pending.id}})).status,'PENDING')
  assert.equal(await db.notification.count({where:{referenceId:pending.id}}),0)
  const [whOk] = await Promise.all([
    fetch(base+'/api/payment/webhook',{method:'POST',headers:{'content-type':'application/json','x-webhook-timestamp':whTs,'x-webhook-signature':whSig},body:whRaw}),
    post('/api/payment/verify',{merchantOrderId:created3.merchantOrderId},token),
    post('/api/payment/verify',{merchantOrderId:created3.merchantOrderId},token)
  ])
  assert.equal(whOk.status,200)
  const replay=await fetch(base+'/api/payment/webhook',{method:'POST',headers:{'content-type':'application/json','x-webhook-timestamp':whTs,'x-webhook-signature':whSig},body:whRaw})
  assert.equal(replay.status,200)
  assert.equal(await db.order.count({where:{userId:user.userId,materialId:mat.id,status:'COMPLETED'}}),1)
  assert.equal(await db.notification.count({where:{userId:user.userId,title:'Payment Successful!'}}),1)
  // Duplicate verify is idempotent and returns stored details without exposing paymentSessionId
  const verifiedPay = await post('/api/payment/verify',{merchantOrderId:created3.merchantOrderId},token,200)
  assert.equal(verifiedPay.status,'COMPLETED')
  assert.equal(verifiedPay.order.merchantOrderId,created3.merchantOrderId)
  assert.equal(verifiedPay.order.providerPaymentId,okPaymentId)
  assert.equal(verifiedPay.order.amountInPaise,1000)
  assert.equal(verifiedPay.order.paymentMode,'upi')
  assert.equal(verifiedPay.order.paymentSessionId,undefined)
  // Unauthenticated reconcile returns ONLY status (no order/user data exposed)
  const reconciled = await post('/api/payment/reconcile',{merchantOrderId:created3.merchantOrderId},null,200)
  assert.deepEqual(reconciled,{status:'COMPLETED'})
  // Duplicate purchase is blocked
  await post('/api/payment/create-order',item,token,409)
  await get(mid+'/stream',token)
  const library = await get(orders,token)
  assert.equal(library.find(o=>o.packageId===pack.id).package.thumbnail,pack.packageFiles[0].thumbnail)
  assert.equal(library.find(o=>o.materialId===mat.id).material.thumbnail,updated.thumbnail)
  await get(orders+'/sales',a)
  const refundId = 'ref_'+random()
  const refundBody = JSON.stringify({type:'REFUND_STATUS_WEBHOOK',data:{refund:{order_id:created3.merchantOrderId,refund_id:refundId}}})
  const refundSig = crypto.createHmac('sha256',process.env.CASHFREE_SECRET_KEY).update(whTs+refundBody).digest('base64')
  cashfree.fetchCashfreeRefund = async () => ({order_id:created3.merchantOrderId,refund_id:refundId,refund_status:'SUCCESS',refund_currency:'INR',refund_amount:10})
  cashfree.verifyCashfreeWebhookSignature = origVerifyWebhook
  for(let i=0;i<2;i++) {
    const callback=await fetch(base+'/api/payment/webhook',{method:'POST',headers:{'content-type':'application/json','x-webhook-timestamp':whTs,'x-webhook-signature':refundSig},body:refundBody})
    assert.equal(callback.status,200)
  }
  assert.equal((await post('/api/payment/verify',{merchantOrderId:created3.merchantOrderId},token)).status,'REFUNDED')
  for (const [checkout,status] of [[created,'CANCELLED'],[expRetry,'EXPIRED'],[retry,'FAILED'],[created3,'COMPLETED'],[created3,'REFUNDED']]) {
    const {id}=await db.order.findFirstOrThrow({where:{merchantOrderId:checkout.merchantOrderId}})
    const notes=await db.notification.findMany({where:{referenceId:id,eventKey:'order:'+id+':'+status}})
    assert.equal(notes.length,1)
    assert.equal(notes[0].userId,user.userId)
    assert.equal(notes[0].category,'PAYMENT')
    assert.ok(!JSON.stringify(notes).includes(checkout.merchantOrderId))
    const sales=await db.notification.count({where:{referenceId:id,category:'SALE',user:{email:admin.email}}})
    assert.equal(sales,checkout===created3?1:0)
  }
  // Legacy PhonePe completed orders preserve access without calling Cashfree
  const legacyOrderId = 'RD_'+random()
  await db.order.create({data:{userId:user.userId,materialId:mat.id,provider:'PHONEPE',merchantOrderId:legacyOrderId,currency:'INR',amount:10,amountInPaise:1000,status:'COMPLETED'}})
  assert.equal((await get('/api/payment/status/'+legacyOrderId,token,200)).status,'COMPLETED')
  await get(mid+'/stream',token,200)
  await db.order.deleteMany({where:{merchantOrderId:legacyOrderId}})
  await get(mid+'/stream',token,403)
  await post('/api/security/events',{eventType:'QA'},token,201)
  const notifications = '/api/notifications'
  const [note] = await get(notifications,token)
  await call('PATCH',notifications+'/'+note.id+'/read',200,token)
  await call('DELETE',notifications,200,token)
  await post(auth+'logout',{exceptCurrent:true},token)
  const [session] = await get(auth+'sessions',token)
  assert.ok(!session.tokenHash)
  await call('PUT',auth+'sessions/'+session.id+'/revoke',200,token)
  await get(auth+'me',token,401)
  const fresh = (await post(auth+'login',credentials)).accessToken
  await post(auth+'request-password-change',{currentPassword:credentials.password},fresh)
  await post(auth+'complete-password-change',{code,newPassword:random()},fresh)
  await get(auth+'me',fresh,401)
  await call('PATCH',auth+'users/'+user.userId+'/role',400,a,{role:'INVALID'})
  const changed = await call('PATCH',auth+'users/'+user.userId+'/role',200,a,{role:'ADMIN'})
  assert.ok(!changed.user.passwordHash)
  await call('DELETE',auth+'users/'+user.userId,200,a)
  await post(auth+'logout',{},a)
  await get(auth+'me',a,401)
  if (process.env.TEST_PLAYWRIGHT) {
    await require('./browser.cjs')(origin,admin,()=>code,pack)
    return
  }
  const cleanup = {...admin,deviceFingerprint:'cleanup'}
  await post(auth+'login',cleanup)
  const cleaner = (await post(auth+'verify-login-2fa',{...cleanup,code})).accessToken
  await call('DELETE',mid,200,cleaner)
  await call('DELETE',pid,200,cleaner)
})
