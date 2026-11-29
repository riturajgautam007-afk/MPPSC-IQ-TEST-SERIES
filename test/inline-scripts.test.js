"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
for(const file of ["public/index.html","public/pre2027-revision-quiz.html"]){
 test("inline scripts parse without syntax errors: "+file,()=>{
  const html=fs.readFileSync(file,"utf8");
  const scripts=[...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)];
  const inline=scripts.filter(match=>!/(?:^|\\s)src\\s*=/.test(match[1])&&match[2].trim());
  assert.ok(inline.length>0,"expected inline application scripts");
  for(let i=0;i<inline.length;i++)assert.doesNotThrow(()=>new vm.Script(inline[i][2],{filename:file+"#inline-"+i}));
 });
}
