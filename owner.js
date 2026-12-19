const crypto=require('node:crypto')
const sign=t=>crypto.createHmac('sha256',process.env.CONET_OWNER_CODE).update('conet:'+t).digest('hex')
function owner(req){
 const [,t,s]=/(?:^|; *)__Host-conet=(\d+)\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')||[]
 return !!process.env.CONET_OWNER_CODE&&Number(t)>Date.now()&&s===sign(t)
}
module.exports={owner,sign}
module.exports.folder=req=>{
 const id=req.headers['x-conet-browser']
 if(typeof id!=='string'||!/^([a-f0-9]{8})(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return null
 return 'answers/'+crypto.createHash('sha256').update(id).digest('hex')+'/'
}
