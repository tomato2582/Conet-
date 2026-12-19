module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return res.status(405).end()
 if(!req.headers.authorization)return res.status(401).end()
 const {query,check,provider}=req.body||{}
 const deep=provider==='dsKey'&&!check
 if(!check&&(typeof query!=='string'||!query.trim()||Array.from(query).length>(deep?128:400)))return res.status(400).end()
 try{
 const options={headers:{Authorization:req.headers.authorization,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)}
 if(!check)Object.assign(options,{method:'POST',body:JSON.stringify(deep?{query,count:5}:{query,search_depth:'basic',max_results:5,auto_parameters:false})})
 const r=await fetch(deep?'https://api.deepseek.com/v1/tools/search':'https://api.tavily.com/'+(check?'usage':'search'),options)
 if(!r.ok)return res.status(r.status).end()
 const data=await r.json()
 if(check)return res.json({ok:true})
 const results=[]
 for(const item of data.results){
 if(typeof item?.url!=='string'||!/^https?:\/\//i.test(item.url))continue
 const content=[item.summary,item.snippet,item.content].find(t=>typeof t==='string'&&t.trim())
 if(content)results.push({title:String(item.title||'').slice(0,200),url:item.url,content:content.trim().slice(0,1600)})
 if(results.length===5)break
 }
 return res.json({results})
 }catch{return res.status(502).end()}
}
