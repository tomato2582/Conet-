const {owner,folder}=require('../owner')
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','private, no-store')
 const path=folder(req)
 if(!path)return res.status(403).end()
 const id=req.query.id
 if(typeof id!=='string'||!/^\w{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return res.status(400).end()
 const {get,put}=await import('@vercel/blob')
 if(req.method==='POST'){
 if(req.body?.action!=='stop')return res.status(400).end()
 await put(path+id+'.stop','stop',{access:'private',addRandomSuffix:false,allowOverwrite:true})
 return res.json({requested:true})
 }
 if(req.method!=='GET')return res.status(405).end()
 let data=await get(path+id+'.json',{access:'private',useCache:false})
 if(!data&&owner(req))data=await get('answers/'+id+'.json',{access:'private',useCache:false})
 if(!data)return res.status(202).json({pending:true})
 const result=await new Response(data.stream).json()
 if(Date.now()-result.time>=604800000)return res.status(410).end()
 res.json(result)
}
