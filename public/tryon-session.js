// Session only. Never persist photos or generated images.
export function createTryonSession(limit=6){
 if(!Number.isInteger(limit)||limit<1||limit>6)throw Error("Invalid limit");
 const items=new Map();
 const key=(hair,beard)=>JSON.stringify([hair,beard]);
 return {
  get(hair,beard){return items.get(key(hair,beard))||null},
  put(entry){
   if(!entry||typeof entry.hair!=="string"||typeof entry.beard!=="string"||typeof entry.label!=="string"||
      typeof entry.image!=="string"||entry.image.length>6_000_100||
      !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(entry.image))throw Error("Invalid preview");
   const id=key(entry.hair,entry.beard);
   items.delete(id);items.set(id,Object.freeze({...entry}));
   while(items.size>limit)items.delete(items.keys().next().value);
   return items.get(id);
  },
  remove(hair,beard){return items.delete(key(hair,beard))},
  clear(){items.clear()},
  list(){return [...items.values()].reverse()}
 };
}
