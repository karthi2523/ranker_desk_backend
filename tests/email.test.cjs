const test = require('node:test')
const assert = require('node:assert/strict')
const { isEmailConfigured, sendOtpEmail, sendInvoiceEmail } = require('../dist/utils/email')

test.beforeEach(() => {
  process.env.RESEND_API_KEY = 'test-only'
  process.env.RESEND_FROM_EMAIL = 'alerts@example.org'
})

test('OTP uses authenticated Resend HTTPS and preserves both templates', async t => {
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({ id: 'accepted' }))
  assert.ok(isEmailConfigured())
  await sendOtpEmail('student@example.org', '012345')
  const [url, options] = post.mock.calls[0].arguments
  assert.equal(url, 'https://api.resend.com/emails')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers.Authorization, 'Bearer test-only')
  assert.equal(options.redirect, 'error')
  const message = JSON.parse(options.body)
  assert.deepEqual(message.to, ['student@example.org'])
  assert.match(message.from, /<alerts@example.org>/)
  assert.match(message.html, /012345/)
  assert.match(message.text, /012345/)
  assert.equal(message.reply_to, 'alerts@example.org')
})

test('missing key and invalid sender fail before contacting Resend', async t => {
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  process.env.RESEND_FROM_EMAIL = 'invalid'
  assert.equal(isEmailConfigured(), false)
  process.env.RESEND_FROM_EMAIL = 'alerts@example.org'
  process.env.RESEND_API_KEY = ''
  assert.equal(isEmailConfigured(), false)
  await assert.rejects(sendOtpEmail('student@example.org','123456'), /Email delivery failed/)
  assert.equal(post.mock.callCount(), 0)
})

test('OTP rejects provider errors, missing IDs and timeouts without leaking details', async t => {
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'private' }, { status: 403 }))
  for (const failure of [403, 429, 500, 200, 0]) {
    post.mock.mockImplementation(async () => {
      if (!failure) throw new Error('private')
      return Response.json({ message: 'private' }, { status: failure })
    })
    await assert.rejects(sendOtpEmail('student@example.org','123456'), {message: 'Email delivery failed'})
  }
})

test('invoice is keyed by order and delivery failure does not interrupt purchase', async t => {
  const post = t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 429 }))
  const log = t.mock.method(console, 'error', () => {})
  await sendInvoiceEmail('student@example.org', 'Student', 'order-99', 'Workbook', 50, new Date())
  const [, options] = post.mock.calls[0].arguments
  assert.equal(options.headers['Idempotency-Key'], 'invoice/order-99')
  assert.match(JSON.parse(options.body).subject, /Workbook/)
  assert.equal(log.mock.callCount(), 1)
})
