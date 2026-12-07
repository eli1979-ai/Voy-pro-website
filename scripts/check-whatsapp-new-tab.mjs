import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const site=fs.readFileSync('site/assets/site.js','utf8');
const start=site.indexOf('(function configureWhatsAppLinks(){');
const end=site.indexOf('\n(async function(){',start);
assert.ok(start>=0&&end>start,'Site-wide WhatsApp new-tab handler missing');
const makeLink=(href)=>({
  attrs:{href},getAttribute(key){return this.attrs[key]??null;},
  set target(value){this.attrs.target=value;},get target(){return this.attrs.target;},
  set rel(value){this.attrs.rel=value;},get rel(){return this.attrs.rel;}
});
const built=makeLink('https://wa.me/36300993099?text=Hello%20Budapest');
const portugal=makeLink('https://wa.me/351935695004?text=Hello%20Marvao');
const normal=makeLink('/manage/');
const events={};
const doc={
  querySelectorAll(selector){assert.equal(selector,'a[href]');return [built,portugal,normal];},
  addEventListener(type,callback,capture){assert.equal(type,'click');assert.equal(capture,true);events.click=callback;}
};
vm.runInNewContext(site.slice(start,end),{document:doc,URL,location:{href:'https://voy-pro.com/'}},{timeout:1000});
for(const link of [built,portugal]){
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener noreferrer');
  assert.ok(link.getAttribute('href').includes('text=Hello%20'),'Authored WhatsApp text changed');
}
assert.equal(normal.target,undefined,'Non-WhatsApp destination changed');
const dynamic=makeLink('https://api.whatsapp.com/send?phone=36300993099&text=Private%20tour');
events.click({target:{closest:()=>dynamic}});
assert.equal(dynamic.target,'_blank','Dynamically created WhatsApp link not handled');
assert.equal(dynamic.rel,'noopener noreferrer');
const internal=makeLink('/budapest/');
events.click({target:{closest:()=>internal}});
assert.equal(internal.target,undefined,'Ordinary site navigation must remain same tab');
for(const token of [
  "openWhatsAppNewTab('https://wa.me/351935695004?text='+encodeURIComponent(message))",
  'openWhatsAppNewTab(whatsAppLink);',
  'openWhatsAppNewTab(href);',
  "link.target='_blank';",
  "link.rel='noopener noreferrer';"
])assert.ok(site.includes(token),'Direct WhatsApp form handoff missing '+token);
assert.ok(!site.includes('location.href=whatsAppLink;'),'B2B form still replaces website');
assert.ok(!site.includes('location.href=href;'),'Extended request form still replaces website');
console.log('WhatsApp new-tab PASS: static and dynamic links, preserve message and origin, 3 direct request flows');
