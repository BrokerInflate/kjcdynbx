import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import {STYLES,MODEL} from "../src/analysis.js";
import {TRYON_MODEL} from "../src/tryon.js";
const origin="https://barberlab-kontur.artixxxxx.workers.dev";
const jpeg=(w,h)=>new Uint8Array([255,216,255,192,0,8,8,h>>8,h&255,w>>8,w&255,1,255,217]);
const ids=Object.keys(STYLES),row=id=>({id,reason:"Тест",feasibility:"Сейчас"});
const output={status:"ok",metrics:{face:"Овал",texture:"Прямые",density:"Средняя",length:"4 см",beard:"Щетина"},confidence:"high",notes:"Тест",groups:{best:ids.slice(0,3).map(row),alternatives:ids.slice(3,6).map(row),avoid:ids.slice(6,9).map(row)}};
function setup(t,{quota=true,challenge=true,fail=false}={}){
 const old=globalThis.fetch,calls=[];
 globalThis.fetch=async()=>{calls.push("turnstile");return Response.json({success:challenge,hostname:new URL(origin).hostname,action:"analyze"})};t.after(()=>{globalThis.fetch=old});
 const env={AI_ENABLED:"true",TRYON_ENABLED:"true",TURNSTILE_SECRET_KEY:"secret-fixture",TURNSTILE_SITE_KEY:"site-fixture",TURNSTILE_HOSTNAME:new URL(origin).hostname,ANALYSIS_GUARD:{idFromName:()=>1,get:()=>({fetch:async(url)=>{const a=new URL(url).pathname;calls.push(a);return Response.json({allowed:a==="/rate"||quota})}})},AI:{run:async(model,p)=>{calls.push(model);if(fail)throw Error("private provider error");if(model===MODEL)return {response:JSON.stringify(output)};const f=await new Response(p.multipart.body,{headers:{"content-type":p.multipart.contentType}}).formData();assert.ok(f.get("input_image_0") instanceof File);return {image:Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]).toString("base64")}}}};
 async function post({tryon=false,consent=true,size=400,n=1,token=true}={}){
  const fd=new FormData();for(let i=0;i<n;i++)fd.append("photos",new File([jpeg(size,size)],"fixture.jpg",{type:"image/jpeg"}));
  fd.append("mode",String(n));if(consent)fd.append("consent","yes");if(token)fd.append("cf-turnstile-response","fixture");fd.append("hair","keep");fd.append("beard","stubble");
  const res=await worker.fetch(new Request(origin+(tryon?"/api/tryon":"/api/analyze"),{method:"POST",headers:{origin,"cf-connecting-ip":"203.0.113.1"},body:fd}),env);
  return {status:res.status,data:await res.json()};
 }
 return {env,calls,post};
}
test("readiness returns no keys and no AI calls",async t=>{const {env,calls}=setup(t);const res=await worker.fetch(new Request(origin+"/api/readiness"),env);const s=await res.text();assert.equal(JSON.parse(s).tryon,true);assert.ok(!s.includes("secret-fixture")&&!s.includes("site-fixture"));assert.deepEqual(calls,[])});
test("analysis reserves quota before exactly one model call",async t=>{const {calls,post}=setup(t);const r=await post();assert.equal(r.status,200);assert.equal(r.data.result.confidence,"medium");assert.deepEqual(calls,["/rate","turnstile","/reserve",MODEL])});
test("tryon reserves shared quota before exactly one model call",async t=>{const {calls,post}=setup(t);const r=await post({tryon:true,size:511});assert.equal(r.status,200);assert.match(r.data.result.image,/^data:image\/png;base64,/);assert.deepEqual(calls,["/rate","turnstile","/reserve-tryon",TRYON_MODEL])});
test("tryon rejects 512px before reservation",async t=>{const {calls,post}=setup(t);assert.equal((await post({tryon:true,size:512})).status,400);assert.deepEqual(calls,["/rate","turnstile"])});
test("missing consent never calls model or reserves quota",async t=>{const {calls,post}=setup(t);assert.equal((await post({consent:false})).status,403);assert.deepEqual(calls,["/rate","turnstile"])});
test("failed Turnstile never reserves quota",async t=>{const {calls,post}=setup(t,{challenge:false});assert.equal((await post()).status,403);assert.deepEqual(calls,["/rate","turnstile"])});
test("exhausted quota never invokes model",async t=>{const {calls,post}=setup(t,{quota:false});assert.equal((await post({tryon:true})).status,429);assert.deepEqual(calls,["/rate","turnstile","/reserve-tryon"])});
test("provider failure has no retry or leaked internal error",async t=>{const {calls,post}=setup(t,{fail:true});const r=await post();assert.equal(r.status,502);assert.ok(!JSON.stringify(r.data).includes("private provider error"));assert.deepEqual(calls,["/rate","turnstile","/reserve",MODEL])});
