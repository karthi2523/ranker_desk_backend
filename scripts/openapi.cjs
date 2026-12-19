const fs = require('node:fs')
const spec = {
  openapi: '3.0.3', info: { title: 'Ranker Desk API', version: '1.0.0' },
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  paths: { '/': { get: { summary: 'Service status', responses: { 200: { description: 'Online' } } } } }
}
const product = 'title price description?'
const bundle = product + ' category? tags? visibility? fileMetadata? thumbnail?'
const fields = {
  register: 'email password name? phone?', login: 'email password deviceFingerprint? forceLogin?',
  verifyOtp: 'email code deviceFingerprint? forceLogin?', resendOtp: 'email', verifyLogin2fa: 'email code deviceFingerprint? forceLogin?',
  requestPasswordChange: 'currentPassword', completePasswordChange: 'code newPassword',
  updateProfile: 'name phone?', updateUserRole: 'role', logSecurityEvent: 'eventType metadata?',
  createMaterial: product + ' secureFile demoFile? thumbnail?', updateMaterial: 'title? price? description? thumbnail?',
  createPackage: bundle + ' files fileThumbnails?', updatePackage: 'title? price? description? category? tags? visibility? fileMetadata? thumbnail? files? fileThumbnails? filesToDelete?',
  createOrder: 'materialId? packageId?', createPaymentOrder: 'materialId? packageId?',
  verifyPayment: 'materialId? packageId? razorpay_order_id razorpay_payment_id razorpay_signature'
}
for (const file of fs.readdirSync('src/routes')) {
  const group = file.replace('Routes.ts','')
  const prefix = '/api/' + (['order','notification','material','package'].includes(group) ? group+'s' : group)
  const source = fs.readFileSync('src/routes/'+file,'utf8')
  for (const [,method,route,chain,id] of source.matchAll(/router\.(\w+)\('([^']+)', (.*?)(\w+)\);/g)) {
    const path = prefix + (route==='/' ? '' : route.replace(/:(\w+)/g,'{$1}'))
    const status = ['register','createMaterial','createPackage','createOrder','verifyPayment','logSecurityEvent'].includes(id) ? 201 : 200
    const operation = {
      operationId: id, tags: [group], summary: id.replace(/[A-Z]/g, x=>' '+x.toLowerCase()),
      security: id==='listPackages' ? [{},{bearer:[]}] : chain.includes('authenticate') ? [{bearer:[]}] : [],
      description: chain.includes('requireAdmin') ? 'ADMIN only' : fields[id]?.includes('materialId') ? 'Supply exactly one item ID. Direct orders are free only.' : ['verifyOtp','verifyLogin2fa'].includes(id) ? 'Consumes a single-use code and returns accessToken and user for the active session.' : id==='login' ? 'Returns accessToken and user or require2FA. A device conflict returns 403 with activeSessionExists.' : '',
      parameters: [...path.matchAll(/{(\w+)}/g)].map(([,name])=>({name,in:'path',required:true,schema:{type:'string'}})),
      responses: { [status]: { description: /stream|getDemo/.test(id) ? 'Binary file' : 'JSON result' },
        default: { description: 'Error', content: { 'application/json': {schema:{type:'object',properties:{message:{type:'string'}}}} } } }
    }
    if (['listUsers','listOrders','adminListOrders','listMaterials','adminListMaterials','listPackages','listNotifications'].includes(id)) {
      operation.parameters.push(
        {name:'page',in:'query',schema:{type:'integer',minimum:1,maximum:999999}},
        {name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:100}},
        {name:'sort',in:'query',schema:{type:'string',enum:['asc','desc']}})
      if (/Materials|Packages/.test(id)) operation.parameters.push({name:'q',in:'query',schema:{type:'string',maxLength:120}})
    }
    if (id==='logout') operation.requestBody = {content:{'application/json':{schema:{type:'object',properties:{exceptCurrent:{type:'boolean'}}}}}}
    if (fields[id]) {
      const properties = {}, required = []
      for (const part of fields[id].split(' ')) {
        const key = part.replace('?','')
        if (key===part) required.push(key)
        const binary = {type:'string',format:'binary'}
        properties[key] = ['files','fileThumbnails'].includes(key) ? {type:'array',items:binary} : ['thumbnail','demoFile','secureFile'].includes(key) ? binary :
          {type:key==='forceLogin' ? 'boolean' : key==='metadata' ? 'object' : 'string'}
      }
      const mime = /Upload|uploadFields|upload.fields/.test(chain) ? 'multipart/form-data' : 'application/json'
      operation.requestBody = {required:true,content:{[mime]:{schema:{type:'object',properties,...(required.length ? {required} : {})}}}}
    }
    ;(spec.paths[path] ??= {})[method] = operation
  }
}
fs.writeFileSync('openapi.json', JSON.stringify(spec,null,2)+'\n')
console.log(Object.values(spec.paths).flatMap(Object.keys).length+' operations')
