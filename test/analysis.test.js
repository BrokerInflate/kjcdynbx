import test from "node:test";
import assert from "node:assert/strict";
import {parseAnalysis,infer,enabled,STYLES,makePrompt} from "../src/analysis.js";
const keys=Object.keys(STYLES);
const row=id=>({id,reason:"Учитывает форму лица",feasibility:"Сейчас"});
const example=()=>({status:"ok",metrics:{face:"Овальная",texture:"Прямые",density:"Неясно по фото",length:"4–6 см",beard:"Короткая"},confidence:"high",notes:"Оценка предварительная",groups:{best:keys.slice(0,3).map(row),alternatives:keys.slice(3,6).map(row),avoid:keys.slice(6,9).map(row)}});
const wrap=x=>({choices:[{message:{content:JSON.stringify(x)}}]});
test("valid model output has nine unique catalogue styles",()=>assert.equal(new Set(Object.values(parseAnalysis(wrap(example())).groups).flat().map(x=>x.id)).size,9));
test("duplicate or unknown styles are rejected",()=>{const x=example();x.groups.best[0].id=x.groups.avoid[0].id;assert.throws(()=>parseAnalysis(wrap(x)));x.groups.best[0].id="unknown";assert.throws(()=>parseAnalysis(wrap(x)))});
test("retake is returned without fabricated recommendations",()=>assert.deepEqual(parseAnalysis(wrap({status:"retake",message:"Пересними анфас"})),{status:"retake",message:"Пересними анфас"}));
test("invalid or truncated outputs fail",()=>{assert.throws(()=>parseAnalysis({response:"{"}));const x=example();x.groups.best.pop();assert.throws(()=>parseAnalysis(wrap(x)))});
test("one photo confidence capped, one call, images supplied",async()=>{let calls=0;const r=await infer({run:async(model,params)=>{calls++;assert.equal(params.messages[0].content.filter(p=>p.type==="image_url").length,1);return wrap(example())}},["data:image/jpeg;base64,abc"]);assert.equal(calls,1);assert.equal(r.confidence,"medium")});
test("activation fails closed",()=>{assert.equal(enabled({AI_ENABLED:"false"}),false);assert.equal(enabled({AI_ENABLED:"true",AI:{run(){}}}),false)});

test("single-photo prompt limits hair-density claims and clarifies beard recommendation",()=>{
 const prompt=makePrompt(1);
 assert.match(prompt,/Неясно по одному ракурсу/);
 assert.match(prompt,/РЕКОМЕНДУЕМЫЙ стиль бороды/);
 assert.match(prompt,/confidence не выше medium/);
});
test("multi-angle prompt still limits invisible scalp conclusions",()=>{
 const prompt=makePrompt(3);
 assert.match(prompt,/Три фото не показывают макушку и затылок/);
});

test("Gemma 4 inference disables thinking and uses the supported completion token parameter",async()=>{
 let received;
 await infer({run:async(model,params)=>{received=params;return wrap(example())}},["data:image/jpeg;base64,abc"]);
 assert.equal(received.chat_template_kwargs.enable_thinking,false);
 assert.equal(received.max_completion_tokens,2400);
 assert.equal(Object.hasOwn(received,"max_tokens"),false);
});
test("inference failures identify the failing stage without retrying",async()=>{
 await assert.rejects(
  infer({run:async()=>{throw new Error("provider unavailable")}},["data:image/jpeg;base64,abc"]),
  error=>error.stage==="model_call"&&error.cause?.message==="provider unavailable"
 );
 await assert.rejects(
  infer({run:async()=>wrap({status:"broken"})},["data:image/jpeg;base64,abc"]),
  error=>error.stage==="response_validation"
 );
});


test("multi-angle prompt anchors face shape to the frontal photo and handles conflicting angles conservatively",()=>{
 const prompt=makePrompt(3);
 assert.match(prompt,/анфас — главный и обязательный ориентир для формы лица/);
 assert.match(prompt,/не форсируй одну геометрическую категорию/);
 assert.match(prompt,/не выдавай уверенно «круглая» или «овальная» только по профилю/);
});
test("beard recommendations must specify shape, contour, and growth caveat",()=>{
 const prompt=makePrompt(3);
 assert.match(prompt,/короткая boxed beard/);
 assert.match(prompt,/плотность роста позволяет/);
 assert.match(prompt,/более короткими боками и чуть большей длиной на подбородке/);
});
test("best styles cover distinct length scenarios",()=>{
 const prompt=makePrompt(3);
 assert.match(prompt,/один вариант, максимально сохраняющий текущую длину/);
 assert.match(prompt,/один вариант со средней\/текстурной длиной/);
 assert.match(prompt,/один более короткий вариант/);
});
