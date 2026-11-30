"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {translateQuestion}=require("../src/translation");

test("translates question, four options and explanation without changing order",async t=>{
 const original=global.fetch;let active=0,maxActive=0,seen=[];
 t.after(()=>{global.fetch=original;});
 global.fetch=async input=>{
  active++;maxActive=Math.max(maxActive,active);
  const url=new URL(String(input));seen.push({source:url.searchParams.get("sl"),target:url.searchParams.get("tl"),q:url.searchParams.get("q")});
  await new Promise(resolve=>setTimeout(resolve,5));
  active--;
  return new Response(JSON.stringify([[["EN:"+url.searchParams.get("q")]]]),{status:200,headers:{"content-type":"application/json"}});
 };
 const result=await translateQuestion({direction:"hi-en",question:"प्रश्न",options:["एक","दो","तीन","चार"],explanation:"व्याख्या"});
 assert.deepEqual(result,{question:"EN:प्रश्न",options:["EN:एक","EN:दो","EN:तीन","EN:चार"],explanation:"EN:व्याख्या"});
 assert.ok(seen.every(x=>x.source==="hi"&&x.target==="en"));
 assert.ok(maxActive<=3,"field concurrency must stay within configured limit");
});

test("rejects malformed questions before making provider requests",async t=>{
 const original=global.fetch;t.after(()=>{global.fetch=original;});
 let calls=0;global.fetch=async()=>{calls++;throw new Error("unexpected provider call");};
 const result=await translateQuestion({question:"प्रश्न",options:["एक","दो","तीन"],explanation:""});
 assert.equal(result,null);assert.equal(calls,0);
});

test("supports English to Hindi direction",async t=>{
 const original=global.fetch;t.after(()=>{global.fetch=original;});
 const seen=[];
 global.fetch=async input=>{
  const url=new URL(String(input));seen.push([url.searchParams.get("sl"),url.searchParams.get("tl")]);
  return new Response(JSON.stringify([[["HI:"+url.searchParams.get("q")]]]),{status:200,headers:{"content-type":"application/json"}});
 };
 const result=await translateQuestion({direction:"en-hi",question:"Question",options:["One","Two","Three","Four"],explanation:"Explanation"});
 assert.equal(result.question,"HI:Question");
 assert.deepEqual(result.options,["HI:One","HI:Two","HI:Three","HI:Four"]);
 assert.ok(seen.every(([source,target])=>source==="en"&&target==="hi"));
});
test("splits long question text on whitespace and rejoins translated chunks",async t=>{
 const original=global.fetch;t.after(()=>{global.fetch=original;});
 const sent=[];
 global.fetch=async input=>{
  const url=new URL(String(input)),part=url.searchParams.get("q");sent.push(part);
  return new Response(JSON.stringify([[["EN:"+part]]]),{status:200,headers:{"content-type":"application/json"}});
 };
 const longQuestion=Array.from({length:180},(_,i)=>"शब्द"+i).join(" ");
 const result=await translateQuestion({question:longQuestion,options:["एक","दो","तीन","चार"],explanation:""});
 assert.ok(sent.length>6,"long question should be split into multiple provider requests");
 assert.equal(result.question,sent.slice(0,-4).map(part=>"EN:"+part).join(" "));
 assert.ok(sent.every(part=>new TextEncoder().encode(part).length<=430));
});
