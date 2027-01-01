const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const demo = require('../utils/demo-account')
const { DEMO_EMAIL, DEMO_PASSWORD, DEMO_USERNAME, DEMO_AVATAR_URL, DEMO_SESSION_TTL, demoGuard, getOrCreateDemoUser } = demo
const makeUser = () => ({ id: 42, email: DEMO_EMAIL, password: 'hash', userName: DEMO_USERNAME, name: 'Zling Demo', avatarUrl: DEMO_AVATAR_URL, isEmailVerified: true })
const bcrypt = { hash: async (pass, rounds) => { assert.equal(pass, DEMO_PASSWORD); assert.equal(rounds, 10); return 'hash' }, compare: async (input, hash) => input === DEMO_PASSWORD && hash === 'hash' }

function response() {
  return { code: 200, cookies: [], body: undefined,
    status(code){this.code=code;return this}, json(body){this.body=body;return this},
    cookie(...args){this.cookies.push(args);return this}
  }
}
function guard(method, originalUrl, user=makeUser(), body={}) {
  const res=response(); let passed=false
  demoGuard({method,originalUrl,user,body}, res, ()=>{passed=true})
  return {res,passed}
}
test('demo account provisioned once, preverified, notifications off, password hashed', async ()=>{
  let user, creates=0
  const prisma={user:{findUnique:async()=>user,create:async({data})=>{
    creates++;assert.equal(data.email,DEMO_EMAIL);assert.equal(data.userName,DEMO_USERNAME)
    assert.equal(data.password,'hash');assert.equal(data.isEmailVerified,true);assert.equal(data.avatarUrl,DEMO_AVATAR_URL)
    assert.equal(data.enableEmailNotifications,false);assert.equal(data.enablePushNotifications,false)
    user={...data,id:42};return user
  }}}
  assert.equal((await getOrCreateDemoUser(prisma,bcrypt)).id,42)
  assert.equal((await getOrCreateDemoUser(prisma,bcrypt)).id,42)
  assert.equal(creates,1)
})
test('unrelated account is never overwritten; first-login race is safe',async()=>{
  const existing={...makeUser(),userName:'someone_else'}
  await assert.rejects(getOrCreateDemoUser({user:{findUnique:async()=>existing,create:async()=>assert.fail('never overwrite')}},bcrypt),/conflicting/)
  let calls=0
  const prisma={user:{findUnique:async()=>++calls===1?undefined:makeUser(),create:async()=>{throw Object.assign(Error('race'),{code:'P2002'})}}}
  assert.equal((await getOrCreateDemoUser(prisma,bcrypt)).id,42)
})
test('demo can browse and log out, but cannot mutate content or shared sessions',()=>{
  for(const [method,url] of [['GET','/apis/current'],['GET','/apis/posts?feed=new'],['GET','/apis/posts/1/comments'],['GET','/apis/users/@someone'],['GET','/apis/users/42/settings'],['GET','/apis/search?query=test'],['GET','/apis/sessions'],['POST','/apis/auth/logout'],['DELETE','/apis/sessions/current']]) assert.equal(guard(method,url).passed,true,url)
  for(const [method,url] of [['POST','/apis/posts'],['PUT','/apis/posts/1'],['DELETE','/apis/posts/1'],['POST','/apis/like'],['POST','/apis/follow'],['POST','/apis/comments'],['PUT','/apis/users/42'],['DELETE','/apis/users/1'],['PUT','/apis/users/settings'],['GET','/apis/users/getRandomImage'],['GET','/apis/users/1/settings'],['POST','/apis/media/upload'],['DELETE','/apis/media/delete'],['POST','/apis/push/subscribe'],['POST','/apis/auth/logout-all'],['DELETE','/apis/sessions/all'],['DELETE','/apis/sessions/other-session']]) {
    const {res,passed}=guard(method,url);assert.equal(passed,false,url);assert.equal(res.code,403,url)
  }
  assert.equal(guard('POST','/apis/posts', {id:1,email:'normal@example.com'}).passed,true)
})
test('automatic view tracking returns a harmless no-op',()=>{
  const {res,passed}=guard('POST','/apis/posts/views/batch',makeUser(),{ids:[1,2,'bad']})
  assert.equal(passed,false);assert.equal(res.code,200);assert.deepEqual(res.body.viewed,[1,2])
})
function loadController(overrides={}) {
  let persisted, logged=false, emailed=false, push=false, geo=false
  const user=makeUser()
  const prisma={user:{findUnique:async()=>user,create:async()=>assert.fail('existing'),update:async()=>assert.fail('demo login must not update shared user')},
    authLog:{create:async()=>{logged=true}},pushSubscription:{findMany:async()=>{push=true;return []}}}
  class Agent{getBrowser(){return {name:'Browser',version:'1'}}getOS(){return {name:'OS'}}getDevice(){return {type:'desktop'}}}
  const stubs={
    '../prisma/prisma-client':{prisma},bcryptjs:bcrypt,jdenticon:{},cloudinary:{v2:{}},uuid:{v4:()=> 'demo-session'},
    '../services/email.service':{sendNewLoginEmail(){emailed=true},sendPasswordResetCode(){emailed=true}},
    '../services/redis.service':{setSession:async(id,data,ttl)=>{persisted={id,data,ttl};return true}},
    '../utils/session-store-error':require('../utils/session-store-error'),'../utils/demo-account':demo,'../utils/auth.utils':{},'request-ip':{getClientIp:()=> '127.0.0.1'},dns:{},util:{promisify:x=>x},'ua-parser-js':Agent,
    axios:{get:async()=>{geo=true;return {data:{}}}},'../services/websocket.service':{notifySessionUpdate:async()=>assert.fail('shared sessions must not broadcast')},'../services/webpush.service':{},
    ...overrides
  }
  const mod={exports:{}}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../controllers/UserController.js'),'utf8'),{module:mod,exports:mod.exports,require:n=>{if(Object.hasOwn(stubs,n)) return stubs[n]; throw Error(n)},Date,Buffer,console:{log(){},error(){}},process:{env:{NODE_ENV:'production'}}})
  return {controller:mod.exports, state:()=>({persisted,logged,emailed,push,geo})}
}
test('demo login issues an isolated short session, no email/push/geo or auth logging',async()=>{
  const {controller,state}=loadController()
  let res=response()
  await controller.login({body:{email:'DEMO@ZLING.TEST',password:DEMO_PASSWORD},headers:{'user-agent':'test'}},res)
  assert.equal(res.code,200)
  assert.equal(res.body.user.email,DEMO_EMAIL)
  assert.equal(state().persisted.ttl,DEMO_SESSION_TTL)
  assert.equal(res.cookies[0][2].maxAge,DEMO_SESSION_TTL*1000)
  assert.equal(state().logged,false);assert.equal(state().emailed,false);assert.equal(state().push,false);assert.equal(state().geo,false)
  res=response();await controller.login({body:{email:DEMO_EMAIL,password:'wrong'}},res)
  assert.equal(res.code,400);assert.equal(res.cookies.length,0)
})
test('public demo cannot recover/change its password or be claimed during registration', async()=>{
  const {controller,state}=loadController()
  for(const action of ['forgotPassword','verifyResetCode','resetPassword','register']) {
    const res=response();await controller[action]({body:{email:DEMO_EMAIL,password:'x',code:'123456',newPassword:'x',name:'x',userName:'x'}},res)
    assert.equal(res.code,403,action)
  }
  const res=response()
  await controller.updateUser({params:{id:'1'},body:{email:DEMO_EMAIL},user:{id:1,email:'real@example.com'}},res)
  assert.equal(res.code,403);assert.equal(state().emailed,false)
})
test('session list exposes only the current demo session and performs no all-user lookup',async()=>{
  const mod={exports:{}}
  const file=path.join(__dirname,'../controllers/SessionController.js')
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,require:n=>{
    if(n==='../utils/demo-account')return demo
    if(n==='../services/redis.service')return {getUserSessions:async()=>assert.fail('must not enumerate sessions')}
    if(n==='../services/websocket.service')return {}
    throw Error(n)
  },console:{error(){}}})
  const res=response()
  await mod.exports.getUserSessions({user:makeUser(),session:{sessionId:'own-session'}},res)
  assert.equal(res.body.length,1);assert.equal(res.body[0].sessionId,'own-session');assert.equal(res.body[0].isCurrentSession,true)
})
test('websocket requires matching verified session and never registers demo clients', async()=>{
  const mod={exports:{}}
  const handlers={}
  const io={on:(name,fn)=>{handlers[name]=fn}}
  const sessions={
    'demo-session':{user:makeUser()},
    'normal-session':{user:{id:5,email:'normal@example.com',isEmailVerified:true}}
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/websocket.service.js'),'utf8'),{
    module:mod,exports:mod.exports,require:n=>{
      if(n==='socket.io')return ()=>io
      if(n==='./redis.service')return {getSession:async(id)=>sessions[id]}
      if(n==='../utils/demo-account')return demo
      throw Error(n)
    },console:{log(){},error(){}},setInterval:()=>0,Date,Map,process:{env:{}}
  })
  const service=mod.exports
  service.initialize({})
  const socket=(id,cookie)=>{const h={};const s={id,handshake:{headers:{cookie}},on:(name,fn)=>{h[name]=fn},disconnect(){},getAuth:()=>h.authenticate};handlers.connection(s);return s}
  await socket('no-cookie','').getAuth()(5)
  await socket('spoof','sessionId=demo-session').getAuth()(5)
  await socket('demo','sessionId=demo-session').getAuth()(42)
  await socket('other','sessionId=normal-session').getAuth()(42)
  assert.equal(service.userSockets.size,0)
  const real=socket('normal','other=one; sessionId=normal-session')
  await real.getAuth()('5')
  assert.equal(service.userSockets.get(5).size,1)
  assert.equal(real.userId,5)
})

test('existing demo without avatar is backfilled without changing other data',async()=>{
  let user={...makeUser(),avatarUrl:null},updates=0
  const prisma={user:{findUnique:async()=>user,update:async({where,data})=>{
    updates++;assert.deepEqual(where,{id:42});assert.deepEqual(data,{avatarUrl:DEMO_AVATAR_URL})
    user={...user,...data};return user
  }}}
  assert.equal((await getOrCreateDemoUser(prisma,bcrypt)).avatarUrl,DEMO_AVATAR_URL)
  assert.equal((await getOrCreateDemoUser(prisma,bcrypt)).avatarUrl,DEMO_AVATAR_URL)
  assert.equal(updates,1)
})
