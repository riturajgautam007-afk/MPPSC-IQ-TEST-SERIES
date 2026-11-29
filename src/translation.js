// Bounded, field-safe translation for MPPSC IQ question content.
function decodeHtml(value){
 return String(value||"").replace(/&amp;/g,"&").replace(/&#39;/g,"'").replace(/&#x27;/gi,"'").replace(/&quot;/g,'"').replace(/&lt;/g,"<").replace(/&gt;/g,">");
}
const PRIMARY_TIMEOUT_MS=4500,FALLBACK_TIMEOUT_MS=3500;
async function mapLimit(items,limit,mapper){
 const out=new Array(items.length);let cursor=0;
 async function worker(){while(true){const index=cursor++;if(index>=items.length)return;out[index]=await mapper(items[index],index);}}
 await Promise.all(Array.from({length:Math.min(limit,items.length)},()=>worker()));
 return out;
}
async function translateOneChunk(value,source,target){
 const url=new URL("https://translate.googleapis.com/translate_a/single");
 url.searchParams.set("client","gtx");url.searchParams.set("sl",source);url.searchParams.set("tl",target);url.searchParams.set("dt","t");url.searchParams.set("q",value);
 try{
  const response=await fetch(url,{headers:{"Accept":"application/json"},signal:AbortSignal.timeout(PRIMARY_TIMEOUT_MS)});
  if(response.ok){
   const data=await response.json();
   const translated=Array.isArray(data?.[0])?data[0].map(x=>x?.[0]||"").join(""):"";
   if(translated.trim())return decodeHtml(translated);
  }
 }catch(error){console.warn("Primary translation provider unavailable:",error.message);}
 const fallback=new URL("https://api.mymemory.translated.net/get");
 fallback.searchParams.set("q",value);fallback.searchParams.set("langpair",source+"|"+target);
 const response=await fetch(fallback,{signal:AbortSignal.timeout(FALLBACK_TIMEOUT_MS),headers:{"Accept":"application/json"}});
 if(!response.ok)throw new Error("Fallback translation provider HTTP "+response.status);
 const data=await response.json(),translated=data?.responseData?.translatedText;
 if(Number(data?.responseStatus)!==200||typeof translated!=="string"||!translated.trim())throw new Error(data?.responseDetails||"Translation provider returned no text");
 return decodeHtml(translated);
}
async function translateSegment(text,source,target){
 const value=String(text||"").trim();if(!value)return "";
 const chunks=[];let current="";
 for(const word of value.split(/\\s+/)){
  if(new TextEncoder().encode(word).length>430)throw new Error("A single word exceeds the translation provider limit");
  const next=current?current+" "+word:word;
  if(current&&new TextEncoder().encode(next).length>430){chunks.push(current);current=word;}else current=next;
 }
 if(current)chunks.push(current);
 const translated=await mapLimit(chunks,2,chunk=>translateOneChunk(chunk,source,target));
 return translated.join(" ");
}
async function translateQuestion(input){
 const payload={question:String(input.question||"").trim(),options:Array.isArray(input.options)?input.options.map(v=>String(v||"").trim()):[],explanation:String(input.explanation||"").trim()};
 const direction=input.direction==="en-hi"?["en","hi"]:["hi","en"];
 if(!payload.question||payload.options.length!==4||payload.options.some(v=>!v))return null;
 try{
  const fields=await mapLimit([payload.question,...payload.options,payload.explanation],3,value=>translateSegment(value,...direction));
  if(fields.length!==6||fields.slice(0,5).some(value=>!value.trim()))return null;
  return {question:fields[0].trim(),options:fields.slice(1,5).map(value=>value.trim()),explanation:fields[5].trim()};
 }catch(error){console.warn("Quiz translation failed:",error.message);return null;}
}
module.exports={translateQuestion};
