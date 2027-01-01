const DEMO_EMAIL = 'demo@zling.test'
const DEMO_PASSWORD = 'ZlingDemo1!' // intentionally public; this account is read-only
const DEMO_USERNAME = 'zling_demo'
const DEMO_AVATAR_URL = '/demo-avatar.svg'
const DEMO_SESSION_TTL = 2 * 60 * 60

function isDemoEmail(email) {
  return typeof email === 'string' && email.trim().toLowerCase() === DEMO_EMAIL
}
function isDemoUsername(name) {
  return typeof name === 'string' && name.trim().toLowerCase() === DEMO_USERNAME
}
function isDemoUser(user) {
  return isDemoEmail(user?.email)
}

async function getOrCreateDemoUser(prisma, bcrypt) {
  let user = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } })
  if (!user) {
    try {
      user = await prisma.user.create({
        data: {
          email: DEMO_EMAIL,
          password: await bcrypt.hash(DEMO_PASSWORD, 10),
          userName: DEMO_USERNAME,
          name: 'Zling Demo',
          avatarUrl: DEMO_AVATAR_URL,
          bio: 'Демонстрационный аккаунт. Только просмотр.',
          isEmailVerified: true,
          showEmail: false,
          showLocation: false,
          showDateOfBirth: false,
          enablePushNotifications: false,
          enableEmailNotifications: false
        }
      })
    } catch (error) {
      // Concurrent first sign-ins can both attempt to create the account.
      if (error.code !== 'P2002') throw error
      user = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } })
    }
  }
  // Never overwrite or take over an existing account with conflicting data.
  if (!user || user.userName !== DEMO_USERNAME || !user.isEmailVerified ||
      !(await bcrypt.compare(DEMO_PASSWORD, user.password))) {
    throw new Error('Demo account has conflicting data')
  }
  // Existing demos created before the avatar was added receive it on next login.
  if (!user.avatarUrl) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: { avatarUrl: DEMO_AVATAR_URL }
    })
  }
  return user
}

function demoGuard(req, res, next) {
  if (!isDemoUser(req.user)) return next()
  const path = (req.originalUrl || '').split('?')[0].replace(/\/+$/, '').toLowerCase()
  const method = req.method
  if (method === 'POST' && path === '/apis/posts/views/batch') {
    // Browsing does not modify analytics for a shared account.
    return res.json({ viewed: Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isSafeInteger) : [] })
  }
  if (method === 'POST' && /^\/apis\/posts\/\d+\/(view|share)$/.test(path)) {
    return res.json({ message: 'Демонстрационный режим', viewed: true, shared: true })
  }
  if ((method === 'POST' && path === '/apis/auth/logout') ||
      (method === 'DELETE' && path === '/apis/sessions/current')) return next()
  if (method === 'GET' || method === 'HEAD') {
    const settings = path.match(/^\/apis\/users\/(\d+)\/settings$/)
    if (settings && Number(settings[1]) === Number(req.user.id)) return next()
    if (path === '/apis/users/getrandomimage') return demoDenied(res)
    if (/^\/apis\/(current|search|sessions|posts|posts\/\d+(\/comments)?|users\/[^/]+(\/posts)?|likes\/\d+|comments\/\d+\/likes)$/.test(path)) return next()
  }
  return demoDenied(res)
}

function demoDenied(res) {
  return res.status(403).json({ error: 'Демо-аккаунт доступен только для просмотра. Для изменений создайте свой аккаунт.' })
}

module.exports = { DEMO_EMAIL, DEMO_PASSWORD, DEMO_USERNAME, DEMO_AVATAR_URL, DEMO_SESSION_TTL, isDemoEmail, isDemoUsername, isDemoUser, getOrCreateDemoUser, demoGuard, demoDenied }
