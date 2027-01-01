const test = require('node:test')
const assert = require('node:assert/strict')
const { createMailTransport } = require('../services/mail-transport')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const env = { EMAIL_TRANSPORT: 'resend', RESEND_API_KEY: 'test-key',
  RESEND_FROM: 'Zling <noreply@mail.example.invalid>' }
const mail = { to: 'example@example.invalid', subject: 'Reset code',
  html: '<p>123456</p>', category: 'password_reset' }

test('Resend submits mail only over HTTPS with scoped authorization and existing HTML', async () => {
  let payload
  const transport = createMailTransport({ env, fetchImpl: async (url, options) => {
    assert.equal(url,'https://api.resend.com/emails')
    assert.equal(options.method,'POST')
    assert.equal(options.headers.Authorization,'Bearer test-key')
    assert.equal(options.redirect,'error')
    payload=JSON.parse(options.body)
    return {ok:true,json:async()=>({id:'message-id'})}
  },createSmtp:()=>assert.fail('SMTP must not be used') })
  assert.deepEqual(await transport.send(mail),{provider:'resend',id:'message-id'})
  assert.equal(payload.from,env.RESEND_FROM)
  assert.deepEqual(payload.to,[mail.to])
  assert.equal(payload.html,mail.html)
  assert.equal(payload.subject,mail.subject)
  assert.deepEqual(payload.tags,[{name:'category',value:'password_reset'}])
})

test('provider rejection and missing configuration are not accepted as sent', async () => {
  const failed=createMailTransport({env,fetchImpl:async()=>({ok:false,status:403,json:async()=>assert.fail('private provider response must not be read')})})
  await assert.rejects(failed.send(mail),/HTTP 403/)
  const missing=createMailTransport({env:{EMAIL_TRANSPORT:'resend'},fetchImpl:async()=>assert.fail('should not send without key')})
  await assert.rejects(missing.send(mail),/configuration missing/)
  const noId=createMailTransport({env,fetchImpl:async()=>({ok:true,json:async()=>({})})})
  await assert.rejects(noId.send(mail),/did not acknowledge/)
})

test('old SMTP transport remains available for local deployments with TLS validation', async () => {
  const t=createMailTransport({env:{EMAIL_TRANSPORT:'smtp',SMTP_FROM:'local@example.invalid',SMTP_HOST:'smtp.example.invalid'},createSmtp:options=>{
    assert.notEqual(options.tls?.rejectUnauthorized,false)
    assert.equal(options.connectionTimeout,5000)
    return {sendMail:async opts=>{assert.equal(opts.to,mail.to);return {messageId:'smtp-id'}}}
  }})
  assert.deepEqual(await t.send(mail),{provider:'smtp',id:'smtp-id'})
})

function loadController(sendResult, {verified=true, registering=false}={}) {
  const mod={exports:{}}
  const user={id:1,email:'test@example.invalid',password:'fake-hash',name:'Test',userName:'test',isEmailVerified:verified}
  const prisma={user:{findUnique:async()=>registering?null:({...user}),findFirst:async()=>null,create:async()=>({...user}),update:async()=>({...user})},
    emailVerification:{deleteMany:async()=>{},create:async()=>({id:1})},passwordReset:{deleteMany:async()=>{},create:async()=>({id:1})}}
  const stub={
    '../prisma/prisma-client':{prisma},
    bcryptjs:{compare:async()=>true,hash:async()=> 'hashed'},jdenticon:{toPng:()=>Buffer.from('test')},cloudinary:{v2:{uploader:{upload_stream:(opts,cb)=>({end:()=>cb(null,{secure_url:'https://example.invalid/avatar'})})}}},uuid:{v4:()=> 'synthetic'},
    '../services/email.service':{sendVerificationEmail:async()=>sendResult,sendPasswordResetCode:async()=>sendResult},
    '../services/redis.service':{},'../utils/session-store-error':require('../utils/session-store-error'),
    '../utils/auth.utils':{generateVerificationCode:()=> '000000'},'request-ip':{},dns:{resolveMx:async()=>[{}]},util:{promisify:x=>x},
    'ua-parser-js':class{},axios:{},'../services/websocket.service':{},'../services/webpush.service':{}
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','controllers/UserController.js'),'utf8'),{
    module:mod,exports:mod.exports,require:n=>{if(n==='../utils/demo-account')return require('../utils/demo-account');if(Object.hasOwn(stub,n))return stub[n];throw Error(n)},
    Date,Buffer,console:{log(){},error(){}},process:{env:{NODE_ENV:'production'}}
  })
  return mod.exports
}
function response() {
  return {code:200,body:null,status(c){this.code=c;return this},json(b){this.body=b;return this}}
}
test('reset request never claims success when email sending fails',async()=>{
  for(const [sent,expected] of [[false,503],[true,200]]){
    const res=response()
    await loadController(sent).forgotPassword({body:{email:'test@example.invalid'}},res)
    assert.equal(res.code,expected)
  }
})
test('unverified login and resend return explicit 503 when delivery fails',async()=>{
  const controller=loadController(false,{verified:false})
  const res=response()
  await controller.login({body:{email:'test@example.invalid',password:'synthetic'}},res)
  assert.equal(res.code,503)
  const resend=response()
  await controller.resendVerification({body:{token:Buffer.from('1_test').toString('base64')}},resend)
  assert.equal(resend.code,503)
})

test('registration reports preserved unverified account when provider rejects delivery',async()=>{
  for(const [sent,expected] of [[false,503],[true,200]]){
    const res=response()
    await loadController(sent,{registering:true,verified:false}).register({
      body:{email:'test@gmail.com',password:'synthetic',name:'Test',userName:'test'},
      ip:'127.0.0.1',headers:{}
    },res)
    assert.equal(res.code,expected)
    if(!sent) assert.equal(res.body.requiresVerification,true)
  }
})
