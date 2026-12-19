module.exports=async(req,res)=>{
 if(!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET)return res.status(403).end()
 const {list,del}=await import('@vercel/blob')
 let cursor
 do{
 const page=await list({prefix:'answers/',cursor,limit:500})
 const expired=page.blobs.filter(x=>Date.now()-new Date(x.uploadedAt).getTime()>=604800000).map(x=>x.url)
 if(expired.length)await del(expired)
 cursor=page.hasMore?page.cursor:null
 }while(cursor)
 res.json({ok:true})
}
