const rateLimit = require('express-rate-limit')

const options = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Слишком много запросов. Попробуйте позже.' }
}

// Protect email quota and confirmation/reset codes independently.
const emailLimiter = rateLimit({ ...options, max: 5 })
const confirmationLimiter = rateLimit({ ...options, max: 20 })

module.exports = { emailLimiter, confirmationLimiter }
