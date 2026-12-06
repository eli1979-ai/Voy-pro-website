// Read-only acceptance for new VOY PRO global editorial pages.
// No website runtime calls, provider calls or business logic.
import fs from 'node:fs';
import path from 'node:path';
const root=process.cwd(), locales=['en','he','hu','es','pt'];
const slugs=['about','accessibility-safety','contact'], errors=[];
const url=(loc,slug)=>'/'+(loc==='en'?'':loc+'/')+slug+'/';
const read=(p)=>fs.readFileSync(path.join(root,p),'utf8');
const sitemap=read('site/sitemap.xml');
for(const loc of locales){
 for(const slug of slugs){
  const p='site/'+(loc==='en'?'':loc+'/')+slug+'/index.html';
  if(!fs.existsSync(path.join(root,p))){errors.push('Missing page '+p);continue}
  const html=read(p),locUrl='https://voy-pro.com'+url(loc,slug);
  if(!html.includes('<html lang="'+loc+'"'))errors.push(p+': incorrect lang');
  if(loc==='he'&&!html.includes('dir="rtl"'))errors.push(p+': missing RTL');
  if(!html.includes('rel="canonical" href="'+locUrl+'"'))errors.push(p+': canonical mismatch');
  if(!sitemap.includes('<loc>'+locUrl+'</loc>'))errors.push(p+': missing sitemap');
  if(!html.includes('href="/assets/global-info.css"'))errors.push(p+': shared CSS absent');
  for(const x of locales)if(!html.includes('hreflang="'+x+'" href="https://voy-pro.com'+url(x,slug)+'"'))errors.push(p+': missing alternate '+x);
  if(!html.includes('href="mailto:support@voy-pro.com"')&&slug!=='contact')errors.push(p+': support footer absent');
  if(slug==='accessibility-safety'){
   if(!html.includes('>12')&&!/12/.test(html))errors.push(p+': missing group maximum');
   if(!/[Ss]ix|[Ss]eis|[Hh]at|שישה/.test(html))errors.push(p+': group escort threshold review');
   if(!html.includes(url(loc,'contact')+'#contact'))errors.push(p+': no suitability CTA');
  }
  if(slug==='about'&&!html.includes('EZRaider'))errors.push(p+': product/story missing');
  if(slug==='contact'){
    for(const a of ['id="contact"','id="faq"','id="buy-ezraider"','https://wa.me/36300993099','mailto:support@voy-pro.com?subject=EZRaider'])if(!html.includes(a))errors.push(p+': missing '+a);
    if(html.includes('<form')||html.includes('payment-intent'))errors.push(p+': unauthorised sales or booking flow');
  }
  for(const a of [...html.matchAll(/href="(\/[^"#?]*\/)(?:[#?][^"]*)?"/g)]){
    const href=a[1]; if(href.startsWith('//'))continue;
    const target=path.join(root,'site',href,'index.html');
    if(!fs.existsSync(target))errors.push(p+': broken internal link '+href);
  }
 }
}
for(const [loc,base] of [['en','site/index.html'],['he','site/he/index.html'],['hu','site/hu/index.html'],['es','site/es/index.html']]){
 const src=read(base);for(const slug of slugs)if(!src.includes('href="'+url(loc,slug)+'"'))errors.push(base+': missing navigation '+slug)
}
// Owner visual regression guards: the Budapest hub footer has seven sections,
// and the source About portrait belongs in a balanced two-column hero.
for(const loc of locales){
 const about='site/'+(loc==='en'?'':loc+'/')+'about/index.html';
 const markup=read(about);
 if(!markup.includes('class="wrap vp-info-about-layout"')||
    !markup.includes('class="vp-info-about-media"'))
   errors.push(about+': portrait must be in side-by-side hero layout');
}
for(const loc of ['en','he','hu','es']){
 const hub='site/'+(loc==='en'?'':loc+'/')+'budapest/index.html';
 const markup=read(hub),begin='<footer><div class="wrap footergrid footergrid-v2">';
 const footer=markup.slice(markup.lastIndexOf(begin));
 if(!footer.startsWith(begin+'<div><div class="brand">'))
   errors.push(hub+': footer brand must precede Discover in DOM');
 const headings=[...footer.matchAll(/<div><b>/g)].length;
 if(headings!==6)errors.push(hub+': expected six link headings plus brand');
}
const footerCSS=read('site/assets/site.css'),editorialCSS=read('site/assets/global-info.css');
if(!footerCSS.includes('.footergrid-v2:has(>div:nth-child(7))'))
 errors.push('site.css: seven-section Budapest footer grid rule absent');
if(!editorialCSS.includes('.vp-info-hero-about .vp-info-about-layout'))
 errors.push('global-info.css: About two-column grid rule absent');
if(errors.length){console.error('Global pages QA failed:\n'+errors.join('\n'));process.exit(1)}
console.log('Global pages QA PASS: 15 localized pages; canonical/hreflang/sitemap; safety, FAQ, sales-inquiry and internal link guards');
