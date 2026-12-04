import test from "node:test";
import assert from "node:assert/strict";
import {makeTryonPrompt,normalizeImage,tryonEnabled,catalogue,generateTryon,TRYON_MODEL} from "../src/tryon.js";
test("beard only, hair only and combined prompts",()=>{
 assert.match(makeTryonPrompt("keep","stubble"),/Keep original scalp hair exactly unchanged/);
 assert.match(makeTryonPrompt("french_crop","keep"),/Keep the original facial hair/);
 assert.match(makeTryonPrompt("quiff","full"),/Preserve their identity/);
 assert.throws(()=>makeTryonPrompt("keep","keep"));assert.throws(()=>makeTryonPrompt("unknown","full"));assert.throws(()=>makeTryonPrompt("quiff","unknown"));
});
test("catalogue contains eight beard choices and unique IDs",()=>{const c=catalogue();assert.equal(c.beard.length,8);assert.equal(new Set(c.hair.map(x=>x.id)).size,c.hair.length)});
test("image output requires valid base64 image signature",()=>{const b=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]).toString("base64");assert.match(normalizeImage({image:b}),/^data:image\/png;base64,/);assert.throws(()=>normalizeImage({image:"https://evil.example/x"}));assert.throws(()=>normalizeImage({image:Buffer.from("not an image at all").toString("base64")}))});
test("tryon requires explicit separate activation",()=>{assert.equal(tryonEnabled({TRYON_ENABLED:"true"}),false);const env={AI_ENABLED:"true",AI:{run(){}},ANALYSIS_GUARD:{},TURNSTILE_SECRET_KEY:"x",TURNSTILE_HOSTNAME:"x",TURNSTILE_SITE_KEY:"x"};assert.equal(tryonEnabled(env),false);assert.equal(tryonEnabled({...env,TRYON_ENABLED:"true"}),true)});
test("one documented multipart call with reference image",async()=>{let calls=0;const b=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]).toString("base64");const ai={run:async(model,p)=>{calls++;assert.equal(model,TRYON_MODEL);const f=await new Response(p.multipart.body,{headers:{"content-type":p.multipart.contentType}}).formData();assert.equal(f.get("width"),"768");assert.equal(f.get("height"),"768");assert.ok(f.get("input_image_0") instanceof File);assert.match(f.get("prompt"),/stubble/);return {image:b}}};const r=await generateTryon(ai,new File(["fixture"],"front.jpg",{type:"image/jpeg"}),"keep","stubble");assert.equal(calls,1);assert.equal(r.beard,"stubble")});
