import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function el(){return {dataset:{},children:[],style:{setProperty(){}},classList:{toggle(){}},textContent:"",disabled:false,append(x){this.children.push(x)},setAttribute(k,v){this[k]=v},scrollIntoView(){},click(){},set innerHTML(x){this.children=[];this.html=x},get innerHTML(){return this.html||""}}}
function harness(){
  const ids={}, modes=[1,3,5].map(n=>({...el(),dataset:{count:String(n)}}));
  const doc={querySelector:s=>ids[s]??(ids[s]=el()),querySelectorAll:()=>modes,createElement:()=>el()};
  let seq=0, revoked=[],size=[800,1000],decode=true;
  const mockURL={createObjectURL:()=> "blob:test-"+(++seq),revokeObjectURL:v=>revoked.push(v)};
  class Img{set src(s){this.naturalWidth=size[0];this.naturalHeight=size[1];if(decode)this.onload();else this.onerror()}}
  const api=new Function("document","URL","Image","setTimeout","clearTimeout","matchMedia",script+"\nreturn {picker,choosePhotos,analyze,clearPhotos,progress,counter,result,status,slots,getPhotos:()=>photos};")(doc,mockURL,Img,()=>1,()=>{},()=>({matches:false}));
  function fake({bytes=[255,216,255,1,2,3],n=1000,type="image/jpeg",name="test.jpg"}={}){return {size:n,type,name,slice:()=>({arrayBuffer:async()=>new Uint8Array(bytes).buffer})}}
  async function upload(file=fake()){api.choosePhotos.onclick();api.picker.files=[file];await api.picker.onchange()}
  return {api,modes,revoked,upload,fake,setSize:(w,h)=>{size=[w,h]},setDecode:v=>{decode=v}};
}
test("photo workflow: 1/3/5, full mode completion, result invalidation and cleanup",async()=>{
  const {api,modes,revoked,upload}=harness();
  assert.equal(api.slots.children.length,1);assert.equal(api.analyze.disabled,true);
  await upload();assert.equal(api.progress.value,1);assert.equal(api.analyze.disabled,false);
  api.analyze.onclick();assert.equal(api.result.style.display,"block");assert.match(api.status.textContent,/недоступен/);
  modes[1].onclick();assert.equal(api.progress.value,1);assert.equal(api.analyze.disabled,true);assert.equal(api.result.style.display,"none");
  await upload();await upload();assert.equal(api.progress.value,3);assert.equal(api.analyze.disabled,false);
  modes[2].onclick();await upload();await upload();assert.equal(api.progress.value,5);assert.equal(api.analyze.disabled,false);
  modes[0].onclick();assert.equal(api.progress.value,1);assert.equal(revoked.length,4);
  api.clearPhotos.onclick();assert.equal(api.progress.value,0);assert.equal(revoked.length,5);assert.equal(api.analyze.disabled,true);
});
test("photo workflow rejects oversize, spoofed, HEIC, small, huge and unreadable files",async()=>{
  const {api,upload,fake,setSize,setDecode}=harness();
  await upload(fake({n:8388609}));assert.match(api.status.textContent,/8 МБ/);
  await upload(fake({bytes:[1,2,3]}));assert.equal(api.status.dataset.error,"true");
  await upload(fake({bytes:[1,2,3],type:"image/heic",name:"test.heic"}));assert.match(api.status.textContent,/HEIC/);
  setSize(128,128);await upload();assert.match(api.status.textContent,/256/);
  setSize(10000,5000);await upload();assert.match(api.status.textContent,/Разрешение/);
  setSize(800,1000);setDecode(false);await upload();assert.match(api.status.textContent,/Не удалось открыть/);
  assert.equal(api.progress.value,0);
});
test("photo workflow rejects total above 20 MiB and retains valid prior images",async()=>{
  const {api,modes,upload,fake}=harness();modes[1].onclick();
  await upload(fake({n:8*1024*1024}));await upload(fake({n:8*1024*1024}));await upload(fake({n:5*1024*1024}));
  assert.equal(api.progress.value,2);assert.match(api.status.textContent,/20 МБ/);
});
test("preview script does not invoke network upload primitives",()=>{
  assert.doesNotMatch(script,/\bfetch\s*\(|XMLHttpRequest|sendBeacon/);
});
