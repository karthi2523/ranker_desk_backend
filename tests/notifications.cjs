const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')

module.exports = async function checkInbox({db,call,get,post,token,a,admin,user}) {
  const root = '/api/notifications'
  const adminId = (await db.user.findUniqueOrThrow({where:{email:admin.email}})).id
  const { createNotifications } = require('../dist/services/notifications')
  const event = {category:'GENERAL',title:'QA',message:'Test',type:'INFO',eventKey:'qa:'+randomUUID()}
  for (const actionUrl of ['//example.org','/dashboard/orders?token=example','/dashboard/../orders','https://example.org']) {
    assert.throws(()=>createNotifications(db,[adminId],{...event,actionUrl}))
  }
  const writes = await Promise.all([1,2].map(()=>createNotifications(db,[user.userId],event)))
  assert.equal(writes[0].count+writes[1].count,1)
  const other = await db.notification.findFirstOrThrow({where:{userId:user.userId,eventKey:event.eventKey}})
  const rows = Array.from({length:56},(_,i)=>({
    id:randomUUID(),userId:adminId,title:'QA',message:String(i),
    category:i<4?'ACCOUNT':'GENERAL',createdAt:new Date(1700000000000+Math.floor(i/2))
  }))
  await db.notification.createMany({data:rows})
  const legacy = await get(root,a)
  assert.ok(Array.isArray(legacy))
  assert.equal(legacy.length,50)
  assert.ok(legacy.every(n=>n.userId===adminId && !('eventKey' in n)))
  assert.equal((await get(root+'/unread-count',a)).unreadCount,56)
  const page = await get(root+'?page=2&includeMeta=true',a)
  assert.deepEqual(page.pagination,{page:2,limit:50,total:56,totalPages:2,hasMore:false})
  assert.deepEqual([...legacy,...page.notifications].map(n=>n.id),
    rows.sort((x,y)=>y.createdAt-x.createdAt||x.id.localeCompare(y.id)).map(n=>n.id))
  for (const q of ['limit=101','page=0','sort=no','category=UNKNOWN','includeMeta=1','unreadOnly=true&unreadOnly=false','userId=x']) {
    await get(root+'?'+q,a,400)
  }
  for (const [method,end] of [['PATCH','/read'],['DELETE','']]) {
    const request = (id,status)=>call(method,root+'/'+id+end,status,a)
    await request('bad',400)
    assert.deepEqual(await request(other.id,404),await request(randomUUID(),404))
  }
  const read = root+'/'+rows.at(-1).id+'/read'
  assert.equal((await call('PATCH',read,200,a)).updatedCount,1)
  assert.equal((await call('PATCH',read,200,a)).updatedCount,0)
  const filtered = await get(root+'?includeMeta=true&category=ACCOUNT&unreadOnly=true&limit=2&sort=asc',a)
  assert.equal(filtered.unreadCount,55)
  assert.equal(filtered.pagination.total,3)
  assert.equal(filtered.pagination.hasMore,true)
  assert.deepEqual(filtered.notifications.map(n=>n.id),[rows.at(-2).id,rows.at(-4).id])
  assert.ok(filtered.notifications[0].createdAt < filtered.notifications[1].createdAt)
  assert.equal((await call('PATCH',root+'/read-all',200,a)).updatedCount,55)
  assert.equal((await get(root+'/unread-count',a)).unreadCount,0)
  assert.equal(await db.notification.count({where:{userId:adminId,readAt:null}}),0)
  assert.equal((await call('DELETE',root+'/'+legacy[0].id,200,a)).deletedCount,1)
  assert.equal((await call('DELETE',root,200,a)).deletedCount,55)
  assert.deepEqual(await db.notification.findUnique({where:{id:other.id}}),other)
  await Promise.all([1,2].map(()=>post('/api/security/events',{eventType:'SCREENSHOT_ATTEMPT'},token,201)))
  assert.equal(await db.notification.count({where:{userId:user.userId,category:'SECURITY'}}),1)
  const where = {userId:user.userId,eventType:'SCREENSHOT_ATTEMPT'}
  assert.equal(await db.securityEvent.count({where}),2)
  await db.securityEvent.updateMany({where,data:{createdAt:new Date(Date.now()-301000)}})
  await post('/api/security/events',{eventType:where.eventType,metadata:{token:'discard-me'}},token,201)
  assert.equal(await db.notification.count({where:{userId:user.userId,category:'SECURITY'}}),2)
  const last = await db.securityEvent.findFirst({where,orderBy:{createdAt:'desc'}})
  assert.ok(!JSON.stringify(last.metadata).includes('discard-me'))
}
