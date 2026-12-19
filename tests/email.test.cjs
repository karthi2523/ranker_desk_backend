const test = require('node:test')
const assert = require('node:assert/strict')
const nodemailer = require('nodemailer')
const { randomUUID } = require('node:crypto')
const { sendOtpEmail, isEmailConfigured } = require('../dist/utils/email')

test('Gmail SMTP settings and TLS modes', async t => {
  const user = 'sender@example.org'
  const pass = randomUUID()
  Object.assign(process.env, {
    SMTP_HOST: 'smtp.gmail.com', SMTP_USER: user, SMTP_PASSWORD: pass.slice(0, 4)+' '+pass.slice(4),
    SMTP_PORT: '587', SMTP_SECURE: 'false'
  })
  let calls = 0
  t.mock.method(nodemailer, 'createTransport', options => {
    assert.ok(options.auth.user === user && options.auth.pass === pass)
    assert.equal(options.host, 'smtp.gmail.com')
    assert.equal(options.port, calls === 0 ? 587 : 465)
    assert.equal(options.secure, calls === 1)
    assert.equal(options.requireTLS, calls === 0)
    calls++
    return { sendMail: async message => {
      assert.ok(message.from.includes(user))
      return { accepted: [message.to] }
    } }
  })
  await sendOtpEmail(user, '000000')
  process.env.SMTP_SECURE = 'true'
  assert.equal(isEmailConfigured(), false)
  process.env.SMTP_PORT = '465'
  await sendOtpEmail(user, '000000')
  assert.equal(calls, 2)
  process.env.SMTP_PASSWORD = ''
  assert.equal(isEmailConfigured(), false)
})
