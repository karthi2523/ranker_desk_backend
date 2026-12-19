const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const paths = require('../openapi.json').paths
const random = () => crypto.randomBytes(16).toString('hex')

test('route inventory', () => {
  assert.equal(Object.values(paths).flatMap(Object.keys).length,40)
})

test('HTTP contracts with isolated PostgreSQL', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const target = new URL(process.env.TEST_DATABASE_URL)
  assert.ok(['127.0.0.1','localhost'].includes(target.hostname) &&
    (target.pathname.endsWith('_test') || (target.port==='55439' && target.username==='qa')))
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'test@example.org', SMTP_PASSWORD: random(), DATABASE_URL: target.href, JWT_SECRET: random(), RAZORPAY_KEY_SECRET: random(),
    RAZORPAY_KEY_ID: 'test', STORAGE_ROOT: fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'ranker-'))
  })
  let code, remote
  const mail = require('../dist/utils/email')
  mail.sendOtpEmail = async (_,otp) => { code = otp }
  mail.sendInvoiceEmail = async () => {}
  require('razorpay')
  require.cache[require.resolve('razorpay')].exports = class {
    orders = { create: async data => remote = {...data,id:'order_test'}, fetch: async () => remote }
    payments = { fetch: async () => ({id:'pay_test',order_id:'order_test',currency:'INR',amount:1000,status:'captured'}) }
  }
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
    assert.equal(response.status,status,method+' '+path+' expected '+status+' got '+response.status+' '+(result.message||''))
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
    if (op.security?.length===1 || (method==='post' && !op.security?.length))
      await call(method.toUpperCase(),path.replace(/\{\w+\}/g,'unknown'),op.security.length ? 401 : 400,null,
        ['post','put','patch'].includes(method) ? {materialId:'unknown',razorpay_order_id:'order_test',razorpay_payment_id:'pay_test',eventType:'test',currentPassword:'test',newPassword:'longpassword',code:'123456'} : undefined)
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
  await call('PUT',auth+'update-profile',200,token,{name:'Student'})
  await get(auth+'users',token,403)
  const admin = {...credentials,email:random()+'@example.org'}
  await db.user.create({data:{email:admin.email,role:'ADMIN',isVerified:true,passwordHash:await require('bcryptjs').hash(admin.password,10)}})
  assert.ok((await post(auth+'login',admin)).require2FA)
  const a = (await post(auth+'verify-login-2fa',{email:admin.email,code})).accessToken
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
  const mat = await post(m,upload(false,'10'),a,201)
  const pack = await post(p,upload(true,'0'),a,201)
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
  await post(m,bad,a,422)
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
  await call('PATCH',pid,200,a,{visibility:'PUBLIC'})
  const file = p+'/files/'+(await get(pid,token)).files[0].id+'/stream'
  await get(file,token,403)
  await post(orders,{packageId:pack.id},token,201)
  await get(file,token,206,{Range:'bytes=0-9'})
  await get(file,token,416,{Range:'bytes=999999-1000000'})
  const item = {materialId:mat.id}
  await post(orders,item,token,402)
  await post('/api/payment/create-order',item,token)
  const payment = {...item,razorpay_order_id:'order_test',razorpay_payment_id:'pay_test',
    razorpay_signature:crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update('order_test|pay_test').digest('hex')}
  await post('/api/payment/verify',{...payment,razorpay_signature:'invalid'},token,403)
  await post('/api/payment/verify',payment,a,403)
  await post('/api/payment/verify',payment,token,201)
  await post('/api/payment/verify',payment,token,400)
  await get(mid+'/stream',token)
  const library = await get(orders,token)
  assert.equal(library.find(o=>o.packageId===pack.id).package.thumbnail,pack.packageFiles[0].thumbnail)
  assert.equal(library.find(o=>o.materialId===mat.id).material.thumbnail,updated.thumbnail)
  await get(orders+'/sales',a)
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
