require('../register')
const nodemailer = require('nodemailer')
const { render } = require('@react-email/render')
const VerificationEmail = require('../emails/VerificationEmail').default
const ResetPasswordEmail = require('../emails/ResetPasswordEmail').default
const NewLoginEmail = require('../emails/NewLoginEmail').default
const NewPostEmail = require('../emails/NewPostEmail').default
const NewCommentEmail = require('../emails/NewCommentEmail').default
const { createMailTransport } = require('./mail-transport')

class EmailService {
  constructor() {
    this.transport = createMailTransport({
      createSmtp: options => nodemailer.createTransport(options)
    })
  }

  async deliver(to, subject, template, props, category) {
    try {
      const html = await render(template(props))
      const result = await this.transport.send({ to, subject, html, category })
      console.log('[Mail] accepted', result.provider, category, result.id)
      return true
    } catch (error) {
      // Only a bounded, safe status is logged; do not log API/SMTP payloads,
      // verification codes, recipient addresses, or credentials.
      const message = error?.message || ''
      const safe = /^(Resend rejected mail \(HTTP \d{3}\)|Resend configuration missing|Resend did not acknowledge mail|SMTP configuration missing)$/.test(message)
        ? message : 'Mail request failed'
      console.error('[Mail] failed', category, safe)
      return false
    }
  }

  sendVerificationEmail(email, code) {
    return this.deliver(email, 'Zling - Подтверждение аккаунта',
      VerificationEmail, { verificationCode: code }, 'verification')
  }

  sendPasswordResetEmail(email, resetToken) {
    return this.deliver(email, 'Сброс пароля в Zling',
      ResetPasswordEmail, { resetToken }, 'password_reset')
  }

  sendPasswordResetCode(email, code) {
    return this.deliver(email, 'Сброс пароля в Zling',
      ResetPasswordEmail, { resetCode: code }, 'password_reset')
  }

  sendNewLoginEmail(ipAddress, device, location, loginTime, userEmail) {
    return this.deliver(userEmail, 'Zling - Новый вход в аккаунт',
      NewLoginEmail, { ipAddress, device, location, loginTime, userEmail }, 'new_login')
  }

  sendNewPostEmail(subscriberEmail, authorName, postContent, postId, postPreviewImage) {
    return this.deliver(subscriberEmail, `Новый пост от ${authorName} в Zling!`,
      NewPostEmail, { authorName, postContent, postId, postPreviewImage }, 'new_post')
  }

  sendNewCommentEmail(to, commenterName, commentText, postId, postAuthorUserName,
    userEmail, postContent, postPreviewImage) {
    return this.deliver(to, 'Новый комментарий к вашему посту в Zling!',
      NewCommentEmail, { commenterName, commentText, postId, postAuthorUserName,
        userEmail, postContent, postPreviewImage }, 'new_comment')
  }
}

module.exports = new EmailService()
