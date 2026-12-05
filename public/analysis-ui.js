import { createTryonSession } from "./tryon-session.js";
// Public activation requires explicit server flag plus all security bindings.
(async()=>{
 const panel=document.querySelector("#cloudConsent"), consent=document.querySelector("#consent"), output=document.querySelector("#cloudResult");
 const hair=document.querySelector("#tryHair"),beard=document.querySelector("#tryBeard"),tryButton=document.querySelector("#tryGenerate"),tryInfo=document.querySelector("#tryInfo"),tryStatus=document.querySelector("#tryStatus"),compare=document.querySelector("#tryCompare"),original=document.querySelector("#tryOriginal"),edited=document.querySelector("#tryEdited");
 let config;
 try{const r=await fetch("/api/config",{cache:"no-store"});if(!r.ok)return;config=await r.json()}catch{return}
 function options(select,items){if(!Array.isArray(items))return;select.replaceChildren();for(const item of items){const o=document.createElement("option");o.value=item.id;o.textContent=item.name;select.append(o)}}
 options(hair,config.styles?.hair);options(beard,config.styles?.beard);
 if(config.enabled!==true||typeof config.siteKey!=="string")return;
 const savePreview=document.querySelector("#savePreview"),gallery=document.querySelector("#tryGallery"),galleryList=document.querySelector("#tryGalleryList"),galleryCount=document.querySelector("#tryGalleryCount"),galleryClear=document.querySelector("#tryGalleryClear");
 const session=createTryonSession();
 let selected=null;
 function clearTry(){selected=null;compare.hidden=true;original.removeAttribute("src");edited.removeAttribute("src");savePreview.hidden=true;savePreview.removeAttribute("href")}
 function showPreview(entry){
   if(!photos[0])return;
   selected=entry;original.src=photos[0].url;edited.src=entry.image;
   document.querySelector("#tryCaption").textContent="После · "+entry.label;
   savePreview.href=entry.image;savePreview.download="kontur-"+entry.hair+"-"+entry.beard+"."+(entry.image.startsWith("data:image/png")?"png":entry.image.startsWith("data:image/webp")?"webp":"jpg");
   savePreview.hidden=false;compare.hidden=false;
 }
 function renderGallery(){
   const entries=session.list();gallery.hidden=!entries.length;galleryCount.textContent=entries.length+" из 6";galleryList.replaceChildren();
   for(const entry of entries){
     const card=node("article","","gallery-item"),open=node("button","","gallery-open");
     open.type="button";open.disabled=busy||validating;open.setAttribute("aria-label","Открыть "+entry.label);
     const img=document.createElement("img");img.src=entry.image;img.alt="AI-примерка: "+entry.label;img.loading="lazy";
     open.append(img,node("span",entry.label));
     open.onclick=()=>{if(busy||validating)return;hair.value=entry.hair;beard.value=entry.beard;showPreview(entry);tryStatus.textContent="Открыта готовая примерка. AI-квота не расходуется."};
     const remove=node("button","Удалить","clear-btn");remove.type="button";remove.disabled=busy||validating;
     remove.onclick=()=>{if(busy||validating)return;session.remove(entry.hair,entry.beard);if(selected===entry)clearTry();renderGallery()};
     card.append(open,remove);galleryList.append(card);
   }
   galleryClear.disabled=busy||validating;
 }
 function selectionChanged(){
   clearTry();const entry=session.get(hair.value,beard.value);
   if(entry){showPreview(entry);tryStatus.textContent="Этот образ уже готов. Повторный запрос не нужен."}
 }
 const oldInvalidate=invalidate;invalidate=function(){oldInvalidate();session.clear();clearTry();renderGallery()};
 hair.onchange=beard.onchange=selectionChanged;
 galleryClear.onclick=()=>{if(busy||validating)return;session.clear();clearTry();renderGallery();tryStatus.textContent="Галерея очищена."};
 if(config.tryon===true){tryButton.disabled=false;tryInfo.textContent="Оставь текущую причёску или выбери новую. Измени только бороду либо оба элемента. Одна примерка — один запрос."}

 let widget, token="", busy=false;
 const load=document.createElement("script");load.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";load.async=true;
 load.onload=()=>{widget=turnstile.render("#challenge",{sitekey:config.siteKey,action:"analyze",theme:"dark",callback:t=>{token=t;console.info("[Kontur] Turnstile verification passed")},"expired-callback":()=>{token="";tell("Проверка безопасности истекла. Обнови её перед анализом.",true)},"timeout-callback":()=>{token="";tell("Проверка безопасности заняла слишком много времени. Попробуй ещё раз.",true)},"error-callback":code=>{token="";const diagnostic=String(code??"unknown").slice(0,16);console.warn("[Kontur] Turnstile error code:",diagnostic);tell("Cloudflare не завершил проверку (код "+diagnostic+"). Не закрывай это окно — пришли мне код ошибки.",true);return false}})};
 load.onerror=()=>tell("Защита не загрузилась. Обнови страницу.",true);
 document.head.append(load);panel.hidden=false;
 analyze.textContent="НАЧАТЬ AI-АНАЛИЗ ↗";
 document.querySelector(".privacy").textContent="Фото отправляются в Cloudflare только после согласия и нажатия кнопки анализа. Приложение не сохраняет их в базе. Результат — ориентир для консультации.";
 document.querySelector(".hero p").textContent="Загрузи снимки и получи персональные рекомендации по форме лица, волосам и стрижкам.";
 document.querySelector(".feature-section .section-note").textContent=config.tryon?"Персональный анализ и экспериментальная виртуальная примерка.":"Персональный анализ по фотографиям. Фотореалистичная примерка пока не подключена.";
 const faq=document.querySelectorAll(".faq details");if(faq[1])faq[1].querySelector("p").textContent="Снимки хранятся в памяти браузера до удаления или обновления. При согласии и запуске анализа уменьшенные копии передаются в Cloudflare Workers AI. Приложение не записывает фото в хранилище.";
 if(faq[2])faq[2].querySelector("p").textContent=config.tryon?"Да, можно выбрать стрижку и бороду в разделе примерки. Результат является AI-визуализацией.":"Текстовые рекомендации доступны; фотореалистичная примерка пока не подключена.";
 async function optimize(photo,maxSide=1280){
   const image=new Image();image.src=photo.url;await image.decode();
   const scale=Math.min(1,maxSide/Math.max(image.naturalWidth,image.naturalHeight));
   const c=document.createElement("canvas");c.width=Math.round(image.naturalWidth*scale);c.height=Math.round(image.naturalHeight*scale);
   if(Math.min(c.width,c.height)<256)throw Error("Слишком узкое фото. Выбери другой кадр.");
   const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(image,0,0,c.width,c.height);
   const blob=await new Promise(r=>c.toBlob(r,"image/jpeg",.84));c.width=c.height=1;
   if(!blob||blob.size>1024*1024)throw Error("Не удалось уменьшить фото. Выбери другой снимок.");return blob;
 }
 function node(tag,text,cls){const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e}
 function show(data){
   output.replaceChildren();output.hidden=true;
   document.querySelector("#resultTitle").textContent=data.status==="retake"?"Нужно уточнить фотографии":"Твоя карта стиля";
   document.querySelector("#resultText").textContent=data.status==="retake"?data.message:"Оценка по видимым признакам · уверенность: "+({low:"низкая",medium:"средняя",high:"высокая"}[data.confidence]||"не определена")+". "+data.notes;
   if(data.status==="ok"){
     const grid=node("div","","analysis-metrics");
     for(const [key,label] of Object.entries({face:"◎ Форма лица",texture:"≋ Тип волос",density:"▥ Видимая густота",length:"↗ Оптимальная длина",beard:"◇ Рекомендуемая борода"})){
       const card=node("div","","metric");card.append(node("small",label),node("strong",data.metrics[key]));grid.append(card)
     }
     output.append(grid);
     for(const [key,label] of Object.entries({best:"01 / Лучшие варианты",alternatives:"02 / Альтернативы",avoid:"03 / Менее подходящие"})){
       const section=node("section","","analysis-group");section.dataset.kind=key;section.append(node("h3",label));
       const cards=node("div","","cards");for(const s of data.groups[key]){const card=node("article","","look");card.append(node("b",s.name),node("p",s.reason),node("small",s.feasibility));if(config.tryon){const button=node("button","Примерить","choose-btn");button.type="button";button.onclick=()=>{if(busy||validating)return;hair.value=s.id;selectionChanged();document.querySelector("#tryonTitle").scrollIntoView({block:"start"})};card.append(button)}cards.append(card)}section.append(cards);output.append(section)
     }
     output.append(node("p",config.tryon?"Выбери вариант для примерки. Итоговую форму и укладку обсуди с Имраном.":"Варианты пока без виртуальной примерки. Итоговую форму и укладку обсуди с Имраном.","section-note"));output.hidden=false;
   }
   result.style.display="block";result.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
 }
 analyze.onclick=async()=>{
   if(busy||validating||photos.filter(Boolean).length!==count)return;
   if(!consent.checked){tell("Подтверди согласие на обработку фото.",true);return}
   if(!token){tell("Дождись проверки безопасности.",true);return}
   busy=true;validating=true;analyze.disabled=true;const ticket=revision, snapshot=photos.slice(), mode=count;
   output.hidden=true;result.style.display="none";tell("Подготавливаем снимки…");
   const controls=[...document.querySelectorAll(".mode button,.slot button"),clearPhotos,choosePhotos,consent,hair,beard,tryButton];
   controls.forEach(e=>e.disabled=true);
   try{
     const fd=new FormData();for(let i=0;i<snapshot.length;i++){fd.append("photos",await optimize(snapshot[i]),"photo-"+i+".jpg")}
     if(ticket!==revision||!consent.checked)throw Error("Фотографии изменились.");
     fd.append("mode",String(mode));fd.append("consent","yes");fd.append("cf-turnstile-response",token);
     tell("AI анализирует форму лица и волосы…");
     const response=await fetch("/api/analyze",{method:"POST",body:fd,signal:AbortSignal.timeout(90000)});
     const data=await response.json().catch(()=>null);if(!response.ok||!data?.result)throw Error((data?.message||"Сервис анализа временно недоступен.")+(data?.incidentId?" Код: "+data.incidentId:""));
     if(ticket===revision){show(data.result);tell(data.result.status==="retake"?"Нужны другие фотографии.":"Анализ завершён.")}
   }catch(e){if(ticket===revision)tell(e.name==="TimeoutError"?"Превышено время ожидания. Запрос мог уже расходовать квоту.":e.message||"Ошибка анализа.",true)}
   finally{token="";if(widget!==undefined)try{turnstile.reset(widget)}catch{};controls.forEach(e=>e.disabled=false);busy=false;validating=false;tryButton.disabled=!config.tryon;render();renderGallery()}
 };
 tryButton.onclick=async()=>{
   if(!config.tryon||busy||validating)return;
   if(!photos[0]){tryStatus.textContent="Добавь снимок анфас.";return}
   if(!consent.checked){tryStatus.textContent="Подтверди согласие в разделе фотографий.";return}
   const cached=session.get(hair.value,beard.value);if(cached){showPreview(cached);tryStatus.textContent="Открыта готовая примерка. AI-квота не расходуется.";return}
   if(!token){tryStatus.textContent="Дождись проверки безопасности в разделе фотографий.";return}
   if(hair.value==="keep"&&beard.value==="keep"){tryStatus.textContent="Выбери изменение причёски или бороды.";return}
   const ticket=revision, snapshot=photos[0], h=hair.value,b=beard.value, label=hair.selectedOptions[0].textContent+" / "+beard.selectedOptions[0].textContent;
   busy=true;validating=true;clearTry();renderGallery();analyze.disabled=true;
   const controls=[...document.querySelectorAll(".mode button,.slot button"),clearPhotos,choosePhotos,consent,hair,beard,tryButton];
   controls.forEach(e=>e.disabled=true);tryStatus.textContent="Подготавливаем фото…";
   try{
     const fd=new FormData();fd.append("photos",await optimize(snapshot,511),"front.jpg");
     if(ticket!==revision||!consent.checked)throw Error("Фотография изменена.");
     fd.append("mode","1");fd.append("consent","yes");fd.append("cf-turnstile-response",token);fd.append("hair",h);fd.append("beard",b);
     tryStatus.textContent="AI создаёт примерку…";
     const response=await fetch("/api/tryon",{method:"POST",body:fd,signal:AbortSignal.timeout(90000)});
     const data=await response.json().catch(()=>null);if(!response.ok||!data?.result)throw Error(data?.message||"Сервис примерки временно недоступен.");
     if(ticket!==revision)return;
     if(!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(data.result?.image||""))throw Error("Некорректное изображение.");
     const entry=session.put({hair:h,beard:b,label,image:data.result.image});
     showPreview(entry);renderGallery();tryStatus.textContent="Готово. Это AI-визуализация, а не гарантия совпадения с реальной стрижкой или ростом бороды.";
   }catch(e){if(ticket===revision)tryStatus.textContent=e.name==="TimeoutError"?"Превышено время ожидания. Запрос мог уже расходовать квоту.":e.message||"Ошибка примерки."}
   finally{token="";if(widget!==undefined)try{turnstile.reset(widget)}catch{};controls.forEach(e=>e.disabled=false);busy=false;validating=false;tryButton.disabled=!config.tryon;render();renderGallery()}
 };
})();
