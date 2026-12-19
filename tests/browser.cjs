const assert = require('node:assert/strict')
const crypto = require('node:crypto')
module.exports = async function browserChecks(origin, admin, otp, pack) {
  const browser = await require(process.env.TEST_PLAYWRIGHT).chromium.launch({channel:'msedge',headless:true})
  try {
    const failures = []
    async function page(expectUnverified = false) {
      const p = await browser.newPage()
      p.setDefaultTimeout(10000)
      p.on('pageerror', e => failures.push(e.name))
      p.on('response', r => {
        if (expectUnverified && r.status() === 403 && r.url() === origin+'/api/auth/login') {
          expectUnverified = false
          return
        }
        if (r.url().startsWith(origin+'/api/') && r.status() >= 400) failures.push(r.status()+' '+new URL(r.url()).pathname)
      })
      return p
    }
    const user = {email:crypto.randomUUID()+'@example.org',password:crypto.randomUUID()}
    const p = await page()
    const fill = (p,key,value) => p.getByPlaceholder(key,{exact:true}).fill(value)
    const submit = p => p.locator('form button:not([type=button])').last().click()
    async function checkDashboard(page,role) {
      const session = page.waitForResponse(r=>r.url()===origin+'/api/auth/me')
      await page.reload()
      const me = await session
      assert.equal(me.status(),200)
      assert.equal((await me.json()).role,role)
      await page.getByRole('heading',{name:role==='ADMIN' ? 'Monthly revenue' : 'Purchase activity'}).waitFor()
      assert.equal(page.url(),origin+'/dashboard')
    }
    async function login(p,credentials,expectsCode=false) {
      await p.goto(origin+'/login')
      await fill(p,'name@example.com',credentials.email)
      await fill(p,'Password',credentials.password)
      await submit(p)
      if (expectsCode) {
        await p.getByPlaceholder('6-digit code').waitFor()
        await fill(p,'6-digit code',otp())
        await submit(p)
      }
      await p.waitForURL('**/dashboard')
    }
    await p.goto(origin+'/register')
    await fill(p,'Full Name','QA Student')
    await fill(p,'name@example.com',user.email)
    await fill(p,'Phone Number','9876543210')
    await fill(p,'Password',user.password)
    await fill(p,'Confirm Password',user.password)
    await submit(p)
    await p.waitForURL('**/verify-email?**')
    await fill(p,'000000',otp())
    await submit(p)
    await p.waitForURL('**/dashboard')
    await checkDashboard(p,'USER')
    console.log('Browser registration, OTP and student login passed')
    const returning = await page(true)
    const unverified = {email:crypto.randomUUID()+'@example.org', password:crypto.randomUUID()}
    const registration = await returning.request.post(origin+'/api/auth/register',{data:unverified})
    assert.equal(registration.status(),201)
    const endpoints = []
    returning.on('request', req => {
      if (req.method()==='POST' && req.url().startsWith(origin+'/api/auth/')) endpoints.push(new URL(req.url()).pathname)
    })
    await login(returning,unverified,true)
    assert.deepEqual(endpoints,['/api/auth/login','/api/auth/verify-otp'])
    await checkDashboard(returning,'USER')
    await returning.close()
    console.log('Unverified student login confirmed email and reached dashboard')
    async function visit(p,routes) {
      for (const route of routes) {
        const url = origin+'/dashboard/'+route
        await p.goto(url,{waitUntil:'networkidle'})
        assert.equal(p.url(),url)
        assert.ok((await p.locator('body').innerText()).length > 20)
      }
    }
    await visit(p,['store','devices','settings','orders','vault'])
    await p.goto(origin+'/dashboard/store/checkout/'+pack.id+'?type=package')
    await p.getByRole('button',{name:/pay.*securely/i}).click()
    await p.waitForURL('**/dashboard/vault')
    await p.getByText(pack.title,{exact:true}).first().waitFor()
    console.log('Browser free checkout and vault passed')
    const a = await page()
    await login(a,admin,true)
    await checkDashboard(a,'ADMIN')
    await visit(a,['users','sales','admin-materials','upload','packages','packages/create','packages/'+pack.id,'packages/'+pack.id+'/edit'])
    await a.goto(origin+'/dashboard/upload')
    await a.getByPlaceholder('E.G. QUANTUM ECONOMY PACK').fill('QA Custom Cover')
    await a.getByPlaceholder('499').fill('20')
    const doc = await require('pdf-lib').PDFDocument.create()
    doc.addPage()
    await a.locator('input[type=file]').first().setInputFiles({name:'qa.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())})
    const cover = await require('@napi-rs/canvas').createCanvas(80,40).encode('png')
    await a.locator('input[accept*="image/png"]').setInputFiles({name:'qa.png',mimeType:'image/png',buffer:cover})
    await a.locator('img[src^="blob:"]').waitFor()
    const uploaded = a.waitForResponse(r=>r.url()===origin+'/api/materials' && r.request().method()==='POST')
    await a.getByRole('button',{name:/save material/i}).click()
    const result = await uploaded
    assert.equal(result.status(),201)
    assert.ok((await result.json()).thumbnail)
    console.log('Custom thumbnail selection, preview and upload passed')
    assert.deepEqual(failures,[])
    console.log('Browser admin login and dashboard navigation passed')
  } finally {
    await browser.close()
  }
}
