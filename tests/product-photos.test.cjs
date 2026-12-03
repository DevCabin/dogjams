const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(new URL('../content.js','file://'+__filename),'utf8');
const current='https://www.temu.com/western-cowboy-g-606175911339278.html?source=test';
const other='https://www.temu.com/unrelated-g-1234567890.html';
const first='https://img.kwcdn.com/product/fancy/fbe38808-bc5f-46b6-9269-a3ca4881298d.jpg';
const second='https://img.kwcdn.com/product/fancy/5e87debc-456d-44bf-b8f6-9bdb8816c3fa.jpg';
const recommendation='https://img.kwcdn.com/product/fancy/another-product.jpg';
const furniture=[
 'https://commimg.kwcdn.com/upload_commimg/frontpage/promo.png',
 'https://aimg.kwcdn.com/upload_aimg/temu/badge.png',
 'https://aimg.kwcdn.com/upload_aimg/goods_product/promo.png',
 'https://aimg.kwcdn.com/upload_aimg_b/trade_design/logo.png',
];
function scrape({ scripts=[], og, galleries=[], location=current } = {}){
 let listener;
 const metadata=new Map(og ? [['meta[property="og:image"]',og]] : []);
 const doc={
   querySelectorAll(s){
     if(s==='script[type="application/ld+json"]')return scripts.map(x=>({textContent:typeof x==='string'?x:JSON.stringify(x)}));
     if(s.includes('[data-testid*="gallery"'))return galleries;
     throw new Error('Unexpected query '+s);
   },
   querySelector(s){return metadata.has(s)?{getAttribute:()=>metadata.get(s)}:null;},
 };
 const window={location:new URL(location)};
 vm.runInNewContext(source,{URL,window,document:doc,chrome:{runtime:{onMessage:{addListener(fn){listener=fn;}}}}});
 let reply;
 listener({action:'scrape'},null,x=>reply=JSON.parse(JSON.stringify(x)));
 return reply;
}
function gallery(urls, excluded=false) {
 return {closest:()=>excluded?{}:null,querySelectorAll:()=>urls.map(src=>({closest:()=>null,currentSrc:src,getAttribute:k=>k==='src'?src:null}))};
}
test('removed Western Cowboy case keeps exactly two product photos, not page assets',()=>{
 const r=scrape({scripts:[{'@type':'Product',url:current,name:'Western Cowboy',image:[first,second,...furniture]}],og:recommendation,galleries:[gallery([first,recommendation],true)]});
 assert.deepEqual(r.data.image_urls,[first,second]);
});
test('malformed scripts and unrelated Product metadata do not win over the current record',()=>{
 const r=scrape({scripts:['bad json',{'@graph':[{'@type':'Product',url:other,image:recommendation},{'@type':'Product',url:current,image:{contentUrl:first}}]}]});
 assert.deepEqual(r.data.image_urls,[first]);
});
test('adds only photos from an anchored product gallery and deduplicates sizes',()=>{
 const r=scrape({og:first,galleries:[gallery([recommendation,second]),gallery([first+'?width=60',first+'?width=700',second,...furniture])]});
 assert.deepEqual(r.data.image_urls,[first,second]);
});
test('without a trusted anchor, gallery suggestions do not become product photos',()=>{
 const r=scrape({scripts:[{'@type':'Product',url:other,image:recommendation}],galleries:[gallery([first,second])]});
 assert.deepEqual(r.data.image_urls,[]);
});
test('a non-product page is not scraped',()=>{
 const r=scrape({location:'https://www.temu.com/category/other.html',og:first});
 assert.equal(r.success,false);
});
