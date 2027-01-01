const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { sessionStoreUnavailable } = require('../utils/session-store-error')

// Load the real handlers with isolated dependency stubs: no DB, external
// geolocation, email, push notifications, Redis or real credentials in tests.
function load(file, stubs) {
  const full = path.join(__dirname, '..', file)
  const mod = { exports: {} }
  vm.runInNewContext(fs.readFileSync(full, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require: name => {
      if (Object.hasOwn(stubs, name)) return stubs[name]
      if (name === '../utils/demo-account') return require('../utils/demo-account')
      if (name === '../utils/session-store-error') return require('../utils/session-store-error')
      throw new Error('Unstubbed import: ' + name)
    },
    process: { env: { NODE_ENV: 'production' } },
    console: { log() {}, error() {} },
    Date, Buffer, setTimeout, clearTimeout
  }, { filename: full })
  return mod.exports
}

const fakeUser = { id: 1, email: 'test@example.invalid', password: 'fake-hash',
  name: 'Test', userName: 'test', isEmailVerified: true, failedLoginAttempts: 0 }
const fakeUA = class {
  getBrowser() { return { name: 'Test', version: '1' } }
  getOS() { return { name: 'Test OS' } }
  getDevice() { return { type: 'desktop' } }
}
function response() {
  return { code: 200, cookies: [], body: undefined,
    status(code) { this.code = code; return this },
    cookie(...args) { this.cookies.push(args); return this },
    json(body) { this.body = body; return this }
  }
}
function request() {
  return { cookies: {}, headers: {'user-agent':'test'}, body: { email: fakeUser.email, password: 'synthetic' } }
}
function controller(redis, valid = true) {
  return load('controllers/UserController.js', {
    '../prisma/prisma-client': { prisma: { user: { findUnique: async () => fakeUser, update: async () => fakeUser },
      authLog: { create: async () => ({}) }, pushSubscription: { findMany: async () => [] } } },
    bcryptjs: { compare: async () => valid }, jdenticon: {}, cloudinary: { v2: {} },
    uuid: { v4: () => 'synthetic-session' }, '../services/email.service': { sendNewLoginEmail(){} },
    '../services/redis.service': redis, '../utils/auth.utils': { generateVerificationCode:()=> '000000' },
    'request-ip': { getClientIp: () => '127.0.0.1' }, dns: {}, util: { promisify: x => x },
    'ua-parser-js': fakeUA, axios: { get: async () => ({data:{}}) },
    '../services/websocket.service': { notifySessionUpdate: async()=>{} }, '../services/webpush.service': {}
  })
}
function middleware(redis) {
  return load('middleware/auth.middleware.js', {
    jsonwebtoken: {}, '../services/redis.service': redis, 'express-rate-limit': () => () => {},
    'ua-parser-js': fakeUA, axios: { get: async()=>({data:{}}) }, uuid:{v4:()=> 'synthetic-session'},
    'request-ip':{getClientIp:()=> '127.0.0.1'}
  })
}
test('correct password with failed Redis write has clear 503 and no session cookie', async () => {
  const res = response()
  await controller({setSession: async()=>false}).login(request(),res)
  assert.equal(res.code,503)
  assert.equal(res.cookies.length,0)
  assert.match(res.body.error,/временно недоступен/)
})
test('successful login persists session before sending cookie', async () => {
  let saved
  const res=response()
  await controller({setSession:async(id,data)=>{saved={id,data};return true}}).login(request(),res)
  assert.equal(res.code,200)
  assert.equal(saved.id,'synthetic-session')
  assert.equal(saved.data.user.id,1)
  assert.equal(res.cookies[0][0],'sessionId')
  assert.equal(res.cookies[0][1],saved.id)
  assert.equal(res.cookies[0][2].httpOnly,true)
  assert.equal(res.cookies[0][2].secure,true)
})
test('invalid password still fails even when Redis is unavailable', async () => {
  const res=response()
  await controller({setSession:async()=>{throw new Error('must not be called')}},false).login(request(),res)
  assert.equal(res.code,400)
  assert.equal(res.cookies.length,0)
})
test('an unavailable session store is not reported as invalid credentials', async () => {
  const m=middleware({getSession:async()=>{throw sessionStoreUnavailable()}})
  const req=request(),res=response()
  req.cookies.sessionId='synthetic'
  await m.authMiddleware(req,res,()=>assert.fail('unauthenticated request passed'))
  assert.equal(res.code,503)
})
test('missing session still returns 401; healthy verified session passes', async () => {
  const req=request(),res=response()
  req.cookies.sessionId='synthetic'
  await middleware({getSession:async()=>null}).authMiddleware(req,res,()=>assert.fail('missing session passed'))
  assert.equal(res.code,401)
  const ok=response()
  let passed=false
  await middleware({getSession:async()=>({user:fakeUser}),updateSessionActivity:async()=>true}).authMiddleware(req,ok,()=>{passed=true})
  assert.equal(passed,true)
})
test('Redis read errors throw a typed dependency error while absent keys are null', async () => {
  class FakeRedis {
    on() {}
    async get(key) {
      if(key.endsWith('broken')) throw new Error('connection lost')
      return null
    }
  }
  const store=load('services/redis.service.js',{ioredis:FakeRedis,'../config/config':{redis:{}}})
  await assert.rejects(store.getSession('broken'),{code:'SESSION_STORE_UNAVAILABLE'})
  assert.equal(await store.getSession('missing'),null)
})
test('session-creating middleware does not set a cookie after write failure', async () => {
  const req=request(),res=response()
  await middleware({setSession:async()=>false}).createSessionMiddleware(req,res,()=>assert.fail('failed session passed'))
  assert.equal(res.code,503)
  assert.equal(res.cookies.length,0)
})
