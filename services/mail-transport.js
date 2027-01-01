const RESEND_EMAILS_URL = 'https://api.resend.com/emails'

// All production messages use the same verified sending identity. No credentials
// or message contents are written to logs, and errors are reported explicitly.
function createMailTransport({ env = process.env, fetchImpl = globalThis.fetch, createSmtp } = {}) {
  const mode = env.EMAIL_TRANSPORT || (env.RESEND_API_KEY ? 'resend' : 'smtp')

  if (mode === 'resend') {
    return {
      async send({ to, subject, html, category }) {
        if (!env.RESEND_API_KEY || !env.RESEND_FROM) {
          throw new Error('Resend configuration missing')
        }
        const response = await fetchImpl(RESEND_EMAILS_URL, {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: 'Bearer ' + env.RESEND_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: env.RESEND_FROM,
            to: [to],
            subject,
            html,
            tags: [{ name: 'category', value: category }]
          }),
          signal: AbortSignal.timeout(8000)
        })
        if (!response.ok) {
          // The provider response may contain recipient data; never log it.
          throw new Error('Resend rejected mail (HTTP ' + response.status + ')')
        }
        const result = await response.json()
        if (!result.id) throw new Error('Resend did not acknowledge mail')
        return { provider: 'resend', id: result.id }
      }
    }
  }

  if (mode !== 'smtp') throw new Error('Unsupported EMAIL_TRANSPORT')
  // Retain SMTP compatibility for local installations, without weakening TLS.
  let smtp
  return {
    async send({ to, subject, html }) {
      if (!env.SMTP_HOST || !env.SMTP_FROM) throw new Error('SMTP configuration missing')
      if (!smtp) smtp = createSmtp({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT) || 587,
        secure: env.SMTP_SECURE === 'true',
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 8000,
        pool: true,
        maxConnections: 2,
        maxMessages: 100,
        rateDelta: 1000,
        rateLimit: 5
      })
      const result = await smtp.sendMail({
        from: { name: 'Zling', address: env.SMTP_FROM },
        to,
        subject,
        html
      })
      return { provider: 'smtp', id: result.messageId }
    }
  }
}

module.exports = { createMailTransport }
