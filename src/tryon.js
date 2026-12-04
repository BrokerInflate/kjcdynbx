import { enabled, STYLES } from "./analysis.js";

export const TRYON_MODEL="@cf/black-forest-labs/flux-2-klein-4b";
export const BEARDS=Object.freeze({
 keep:{name:"Оставить как есть",prompt:"Keep the original facial hair exactly as in the reference."},
 clean:{name:"Без бороды",prompt:"Clean shaven, no beard or moustache, natural skin texture."},
 stubble:{name:"Лёгкая щетина · 1–3 мм",prompt:"Natural subtle 1 to 3 millimeter stubble, following the original facial hair growth."},
 heavy_stubble:{name:"Густая щетина · 4–6 мм",prompt:"Natural 4 to 6 millimeter heavy stubble, tidy edges."},
 short_boxed:{name:"Короткая оформленная борода",prompt:"Short boxed beard with neat cheek and neck lines, about 8 to 15 millimeters."},
 full:{name:"Полная борода",prompt:"Natural medium-length full beard, about 2 to 4 centimeters, realistic individual hairs."},
 goatee:{name:"Эспаньолка",prompt:"Neat goatee and connected moustache, shaved cheeks."},
 moustache:{name:"Усы",prompt:"Natural well-groomed moustache with clean-shaven chin and cheeks."}
});
const hair={
 french_crop:"French crop, short textured fringe, neat sides",caesar:"Caesar cut, short forward fringe",buzz:"uniform short buzz cut",crew:"crew cut, short tapered sides",
 ivy:"Ivy League haircut, neat short side-swept top",side_part:"classic side part",slick_back:"slicked-back hair",quiff:"textured quiff",
 pompadour:"classic pompadour",flat_top:"flat top",undercut:"undercut with longer top",textured_medium:"medium-length textured hair",
 curtains:"center-parted curtains",bro_flow:"medium-length brushed-back bro flow",shag:"layered shag",mullet:"modern mullet",long_layers:"long layered hair",
 ponytail:"low ponytail",man_bun:"man bun",curly_fringe:"curly fringe",afro:"rounded natural afro texture",french_bob:"chin-length French bob"
};
export function tryonEnabled(env){return enabled(env)&&env.TRYON_ENABLED==="true"}
export function catalogue(){return {hair:[{id:"keep",name:"Оставить свою причёску"},...Object.entries(STYLES).map(([id,name])=>({id,name}))],beard:Object.entries(BEARDS).map(([id,v])=>({id,name:v.name}))}}
export function makeTryonPrompt(h,b){
 if(typeof h!=="string"||typeof b!=="string"||!(h==="keep"||Object.hasOwn(hair,h))||!Object.hasOwn(BEARDS,b)||(h==="keep"&&b==="keep"))throw Error("Invalid style");
 return "Edit the reference photograph of one person. Preserve their identity, facial geometry, eyes, nose, lips, jaw, skin tone and skin texture, expression, pose, camera perspective, clothing, lighting and background. Change only requested scalp hair or facial hair. "+(h==="keep"?"Keep original scalp hair exactly unchanged.":"Change scalp hair to: "+hair[h]+". Keep natural hair color and realistic hair texture.")+" "+BEARDS[b].prompt+" Photorealistic barber consultation visualization. Do not beautify, smooth skin, reshape the face, add text or change any other person or object. Keep the entire head and shoulders visible. Hypothetical styling preview, not a prediction of hair growth.";
}
export function normalizeImage(result){
 const value=result?.image;
 if(typeof value!=="string"||value.length<16||value.length>6_000_000||value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error("Invalid image");
 const sig=atob(value.slice(0,16));
 let mime;
 if(sig.startsWith("\x89PNG\r\n\x1a\n"))mime="image/png";
 else if(sig.startsWith("\xff\xd8\xff"))mime="image/jpeg";
 else if(sig.startsWith("RIFF")&&sig.slice(8,12)==="WEBP")mime="image/webp";
 else throw Error("Unsupported generated image");
 return "data:"+mime+";base64,"+value;
}
export async function generateTryon(ai,file,h,b){
 const form=new FormData();
 form.append("prompt",makeTryonPrompt(h,b));
 form.append("width","768");form.append("height","768");
 form.append("input_image_0",file,"front.jpg");
 const serialized=new Response(form);
 const result=await ai.run(TRYON_MODEL,{multipart:{body:serialized.body,contentType:serialized.headers.get("content-type")}});
 return {image:normalizeImage(result),hair:h,beard:b};
}
