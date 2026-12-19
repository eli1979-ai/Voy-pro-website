// Real Chromium layout/navigation smoke test against the *built local dist*.
// This never talks to the FBM backend, external analytics, or live websites.
// Screenshots + browser assertions complement (not replace) human design QA.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdir, writeFile, stat} from 'node:fs/promises';
import {resolve, sep, extname, join} from 'node:path';
import {chromium} from 'playwright';

const root=resolve('dist');
const out=resolve('visual-qa-output');
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.json':'application/json',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg',
  '.jpeg':'image/jpeg','.webp':'image/webp','.mp4':'video/mp4','.ico':'image/x-icon',
  '.woff2':'font/woff2','.woff':'font/woff'};
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1');
    let path=decodeURIComponent(url.pathname);
    // Local-only simulated fallback for visual QA; this does NOT validate
    // Vercel's actual public 404 rewrite or response headers.
    if(/^\/(?:(?:he|hu|pt|es)\/)?qa-not-found-visual-20261030\/$/.test(path)){
      const fallback=await readFile(resolve(root,'404.html'));
      res.writeHead(404,{'Content-Type':'text/html; charset=utf-8',
        'Cache-Control':'no-store'});
      return res.end(fallback);
    }
    if(path.endsWith('/'))path+='index.html';
    const full=resolve(root,'.'+path);
    if(!full.startsWith(root+sep))throw Error('Outside build directory');
    if(!(await stat(full)).isFile())throw Error('Not a file');
    const data=await readFile(full);
    res.writeHead(200,{'Content-Type':mime[extname(full)]||'application/octet-stream',
      'Cache-Control':'no-store'});res.end(data);
  }catch{res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');}
});
await mkdir(out,{recursive:true});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
// GitHub's hosted Ubuntu runner already includes Google Chrome; use the
// system browser in CI instead of downloading a large Playwright Chromium.
const browser=await chromium.launch({headless:true,...(process.env.CI?{channel:'chrome'}:{})});
const results=[];
let failures=0;
function check(condition,label){
  if(!condition){failures++;results.push('FAIL: '+label);}
  else results.push('PASS: '+label);
}
async function visit(name,path,viewport,{fullPage=false,guide=false,tourGuide=false,booking=false,request=false,b2b=null,rtb=false,localWhatsApp=null,tourFloat=false,heroImage=false}={}){
  const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce'});
  const runtimeErrors=[];
  page.on('pageerror',error=>runtimeErrors.push(error.message));
  // Avoid contact with actual vendors, FBM, Google/Meta tracking, or YouTube.
  await page.route('**/*',async route=>{
    try{
      const requested=new URL(route.request().url());
      if(requested.origin===base)return route.continue();
      // Absolute, first-party media URLs are part of the website snapshot:
      // replay only /assets from local dist for truthful screenshot QA.
      // Never fetch the public domain, payment/FBM APIs or external resources.
      if(['voy-pro.com','www.voy-pro.com'].includes(requested.hostname)&&
        requested.protocol==='https:'&&requested.pathname.startsWith('/assets/')){
        // Playwright route.continue forbids changing HTTPS to HTTP. Fulfill
        // the request with bytes read only from the local static test server.
        const local=await fetch(base+requested.pathname+requested.search);
        const body=Buffer.from(await local.arrayBuffer());
        return route.fulfill({
          status:local.status,
          body,
          contentType:local.headers.get('content-type')||'application/octet-stream'
        });
      }
    }catch{}
    return route.abort();
  });
  if(rtb)await page.addInitScript(()=>{
    // Detect even a transient legacy form: an assertion after page load alone
    // would miss it because the deferred RTB enhancer later removes it.
    window.__legacyRtbFormInsertions=0;
    new MutationObserver(records=>{
      for(const record of records)for(const node of record.addedNodes){
        if(node.nodeType!==1)continue;
        if(node.matches?.('[data-special-request-builder]')||
          node.querySelector?.('[data-special-request-builder]'))
          window.__legacyRtbFormInsertions++;
      }
    }).observe(document,{childList:true,subtree:true});
  });
  try{
    const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:20000});
    check(response?.status()===200,name+' HTTP 200');
    await page.waitForTimeout(300);
    const metrics=await page.evaluate(()=>({
      width:window.innerWidth,scrollWidth:document.documentElement.scrollWidth,
      bodyWidth:document.body.scrollWidth,
      heading:(document.querySelector('h1')?.textContent||'').trim(),
      hasNav:!!document.querySelector('.navlinks'),
      lang:document.documentElement.lang,
      direction:document.documentElement.dir||getComputedStyle(document.documentElement).direction,
      ready:document.readyState
    }));
    check(metrics.heading.length>0,name+' visible semantic H1');

    if(['/portugal/','/he/portugal/','/pt/portugal/'].includes(path)){
      const map=page.locator('[data-branch-meeting-point] iframe[data-map-src]');
      const load=page.locator('[data-branch-meeting-point] [data-map-load]');
      check(await map.count()===1&&await load.count()===1,
        name+' Marvão embedded map and explicit load button exist');
      if(await map.count()===1&&await load.count()===1){
        check(await map.getAttribute('src')===null,
          name+' third-party Google map does not load before click');
        await load.click();
        const mapSrc=await map.getAttribute('src');
        check(!!mapSrc&&mapSrc.startsWith('https://www.google.com/maps?q=')&&
          mapSrc.includes('output=embed'),
          name+' click activates the official Pombais map iframe');
        check(mapSrc?.includes('Pavilh%C3%A3o%206')&&
          !mapSrc?.includes('Pombais%20Experience'),
          name+' map targets one Pavilion 6 address, not a brand search');
        check(await page.locator('[data-branch-meeting-point] .meeting-map-card .meeting-map-label').count()===0,
          name+' no duplicate in-map meeting point badge');
        check(await load.isHidden(),name+' load control hides after activation');
        check((await page.locator('.meeting-point-address').innerText())
          .includes('7330-215 Santo António das Areias'),
          name+' Marvão full postal locality is visible');
      }
    }

    if(path.startsWith('/he/budapest/')){
      const type=await page.evaluate(()=>{
        const css=element=>element?getComputedStyle(element):null;
        return {
          font:css(document.body)?.fontFamily||'',
          base:Number.parseFloat(css(document.body)?.fontSize||'0'),
          heading:Number.parseFloat(css(document.querySelector('.hero h1'))?.fontSize||'0'),
          weight:Number.parseFloat(css(document.querySelector('.hero h1'))?.fontWeight||'0'),
          subheading:Number.parseFloat(css(document.querySelector('.section h2'))?.fontSize||'0'),
          body:Number.parseFloat(css(document.querySelector('.section p'))?.fontSize||'0')
        };
      });
      check(type.font.startsWith('"Segoe UI"'),name+' Hebrew Budapest uses preferred modern platform font');
      check(type.base>=17,name+' Hebrew baseline text is at least 17px');
      check(type.heading>=33,name+' Hebrew H1 remains readable on narrow screens');
      if(type.weight)check(type.weight<=750,name+' Hebrew heading avoids excessively heavy 900 weight');
      if(type.subheading)check(type.subheading>=27,name+' Hebrew section heading is at least 27px');
      if(type.body)check(type.body>=16.5,name+' Hebrew body copy remains at least 16.5px');
    }

    check(metrics.scrollWidth<=metrics.width+2,name+' no horizontal page overflow ('+metrics.scrollWidth+'/'+metrics.width+')');
    check(metrics.hasNav,name+' has navigation');
    check(await page.locator('footer').count()===1,name+' has exactly one footer');
    // The tour proof arrangement must work in a real browser, not just static HTML.
    if(path.includes('/budapest/tours/')||path.endsWith('/budapest/private-tours/')){
      if(path.includes('/budapest/tours/')){
        check(await page.locator('section.route-compare').count()===0,
          name+' specific tour detail does not display generic choose-your-route grid');
      }
      const compact=await page.evaluate(()=>{
        const top=document.querySelector('.trust .trust-grid');
        const bottom=document.querySelector('.tour-review-compact .review-source-grid');
        const ticker=document.querySelector('[data-vp-reviews-root]');
        const firstSection=document.querySelector('.tour-detail-page .section:not(.booking):not(.tour-review-compact)');
        const computed=top?getComputedStyle(top):null;
        return {
          top:!!top,bottom:!!bottom,ticker:!!ticker,
          columns:computed?.gridTemplateColumns.trim().split(' ').length||0,
          sourceCount:bottom?.querySelectorAll('a[href^="https://"]').length||0,
          visibleSources:[...(bottom?.querySelectorAll('a[href^="https://"]')||[])].filter(el=>getComputedStyle(el).display!=='none').length,
          topPadding:firstSection?parseFloat(getComputedStyle(firstSection).paddingTop):null,
          legacy:document.querySelectorAll('.review-source-grid').length
        };
      });
      check(compact.top&&compact.bottom&&compact.ticker,name+' has 2 compact ratings points + verified ticker');
      check(compact.sourceCount===3&&compact.legacy===1,name+' has precisely three verified platform links at bottom');
            check(compact.visibleSources===3,name+' displays Google, Tripadvisor and GetYourGuide source cards');
      if(viewport.width<=800){
        check(compact.columns===3,name+' shows all rating sources in one compact mobile row');
        check(compact.topPadding!==null&&compact.topPadding<=24,name+' mobile tour sections are tightened (<=24px top)');
      }
      const carousel=page.locator('[data-vp-reviews-root]');
      try{await carousel.waitFor({state:'visible',timeout:8000});}
      catch{/* Assert below also records failures without stopping screenshot capture. */}
      check(await carousel.isVisible(),name+' verified full-text review ticker renders from approved manifest');
      check(await page.locator('[data-vp-reviews-root] .vp-review-card').count()===60,
        name+' approved 20-review data powers three continuous carousel copies');
      const reviewMetrics=await carousel.evaluate(root=>{
        const all=[...root.querySelectorAll('.vp-review-card')];
        const quotes=all.flatMap(card=>[...card.querySelectorAll('.vp-review-text')]);
        const nested=quotes.filter(el=>['auto','scroll'].includes(getComputedStyle(el).overflowY)).length;
        const visible=[...root.querySelectorAll('.vp-review-card *')].filter(el=>{
          const style=getComputedStyle(el);
          return style.display!=='none'&&style.visibility!=='hidden'&&
            !el.closest('[aria-hidden="true"]')&&el.getBoundingClientRect().width>0;
        });
        const small=visible.filter(el=>el.children.length===0&&el.textContent.trim()&&parseFloat(getComputedStyle(el).fontSize)<12);
        const tiny=visible.filter(el=>el.matches('a,button')&&el.getBoundingClientRect().height<24);
        return {nested,small:small.length,tiny:tiny.length};
      });
      check(reviewMetrics.nested===0&&reviewMetrics.small===0&&reviewMetrics.tiny===0,
        name+' DR-05 no nested review scrollboxes, text <12px or tap targets <24px ('+
          JSON.stringify(reviewMetrics)+')');
      // New UI is still on this PR branch; test it against the actual locally
      // built HTML/JS in Chrome. The public alias keeps serving main until merge.
      if(viewport.width===390&&path.includes('buda-castle-ezraider-tour/')){
        const original=carousel.locator('.vp-review-group').nth(1).locator('.vp-review-card').first();
        const opener=original.locator('.vp-review-expand');
        check(await opener.count()===1,name+' can open the complete approved review');
        if(await opener.count()){
          const complete=(await original.locator('.vp-review-text').innerText()).trim();
          const realHref=await original.locator('.vp-review-bottom a[href]').getAttribute('href');
          await opener.click();
          const modal=page.locator('dialog.vp-review-dialog');
          try{await modal.waitFor({state:'visible',timeout:4000});}catch{}
          check(await modal.isVisible(),name+' full-review modal opens');
          if(await modal.isVisible()){
            check((await modal.locator('.vp-review-dialog-text').innerText()).trim()===complete,
              name+' modal shows the complete unchanged translated review');
            check(await modal.locator('.vp-review-dialog-link').getAttribute('href')===realHref,
              name+' full reader preserves authentic original-review link');
            await page.keyboard.press('Escape');
            check(!(await modal.isVisible()),name+' Escape closes full review');
            await page.waitForFunction(()=>document.activeElement?.classList.contains('vp-review-expand'),
              null,{timeout:2000}).catch(()=>{});
            check(await opener.evaluate(el=>document.activeElement===el),
              name+' closing review returns focus to opener');
            // The carousel's visual before/after copies are aria-hidden,
            // but their expanded review buttons can be clicked by pointer.
            // Test the real native dialog in Chrome, not only our VM fixture.
            const duplicate=carousel.locator('.vp-review-group--before .vp-review-expand').first();
            check(await duplicate.evaluate(el=>
              el.tabIndex===-1&&el.closest('.vp-review-group')?.getAttribute('aria-hidden')==='true'),
              name+' infinite-scroll duplicate is excluded from the accessible tab order');
            const rightControl=carousel.locator('[data-vp-reviews-right]');
            const pauseControl=carousel.locator('[data-vp-reviews-pause]');
            check(await pauseControl.isVisible(),
              name+' reduced-motion mode keeps an explicit opt-in Resume control available');
            await duplicate.evaluate(el=>el.click());
            await modal.waitFor({state:'visible',timeout:4000});
            await page.keyboard.press('Escape');
            // Native dialog close events (and focus restoration) can follow
            // Escape asynchronously; assert the eventual accessible focus
            // destination instead of racing the browser's close callback.
            await page.waitForFunction(()=>
              document.activeElement===document.querySelector('[data-vp-reviews-pause]'),
              null,{timeout:3000}).catch(()=>{});
            check(await pauseControl.evaluate(el=>document.activeElement===el),
              name+' duplicate review close focuses visible reduced-motion Resume control');
            await page.emulateMedia({reducedMotion:'no-preference'});
            await page.waitForFunction(()=>
              document.querySelector('[data-vp-reviews-pause]')?.hidden===false,
              null,{timeout:3000});
            await duplicate.evaluate(el=>el.click());
            await modal.waitFor({state:'visible',timeout:4000});
            await page.keyboard.press('Escape');
            await page.waitForFunction(()=>
              document.activeElement===document.querySelector('[data-vp-reviews-pause]'),
              null,{timeout:3000}).catch(()=>{});
            check(await pauseControl.evaluate(el=>document.activeElement===el),
              name+' duplicate review close focuses visible Pause/Resume control in normal motion');
          }
        }
      }
    }
    if(path==='/hu/budapest/'){
      // HU planner links should introduce individual tours before booking;
      // the extended tour is request-only, not a generic instant-booking CTA.
      const plannerLinks=await page.evaluate(()=>{
        const links=[...document.querySelectorAll('.budapest-seo-links .seo-links a')];
        const find=label=>links.find(a=>a.textContent.trim()===label)?.getAttribute('href')||null;
        return {
          buda:find('Budavári túra'),
          extended:find('Buda + Margitsziget hosszabb túra')
        };
      });
      check(plannerLinks.buda==='/hu/budapest/tours/buda-castle-ezraider-tour/',
        name+' HU Buda planner opens the actual tour details');
      check(plannerLinks.extended==='/hu/budapest/tours/buda-margaret-extended-tour/',
        name+' HU extended planner opens request-only tour details');
    }
    if(path==='/'){
      // Real Chrome regression for the Budapest-only network home ratings.
      // The global <=800px rule stacks generic .trust-grid into one column;
      // this particular three-source band must remain compact and in one row.
      const homeRatings=await page.evaluate(()=>{
        const sections=[...document.querySelectorAll('section.network-trust')];
        const band=sections[0];
        const grid=band?.querySelector('.trust-grid');
        const cards=[...(grid?.querySelectorAll('.trust-item')||[])];
        const bounds=grid?.getBoundingClientRect();
        const visibleCards=cards.filter(card=>getComputedStyle(card).display!=='none');
        const items=visibleCards.map(card=>card.getBoundingClientRect());
        const hero=document.querySelector('main .hero');
        const guide=document.querySelector('main .network-ez-after-destinations .network-ez-spotlight');
        const features=[...(guide?.querySelectorAll('.network-ez-feature-card')||[])];
        const featuresGrid=guide?.querySelector('.network-ez-feature-grid');
        const featuresRect=featuresGrid?.getBoundingClientRect();
        const image=guide?.querySelector('.network-ez-image img');
        const guideCta=guide?.querySelector('a.network-ez-cta');
        return {
          sectionCount:sections.length,
          count:cards.length,
          visibleCount:visibleCards.length,
          sources:cards.map(card=>card.querySelector('.trust-source')?.textContent.trim()).join('|'),
          visibleSources:visibleCards.map(card=>card.querySelector('.trust-source')?.textContent.trim()).join('|'),
          columns:grid?getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length:0,
          row:items.length===3&&items.every(item=>Math.abs(item.top-items[0].top)<=2),
          contained:!!bounds&&items.every(item=>item.width>0&&
            item.left>=bounds.left-2&&item.right<=bounds.right+2),
          attributed:!!band?.querySelector('.network-trust-label a[href="/budapest/"]'),
          order:!!(hero&&guide&&band&&document.querySelector('#destinations')&&
            hero.getBoundingClientRect().bottom<=band.getBoundingClientRect().top+2&&
            document.querySelector('#destinations').getBoundingClientRect().bottom<=guide.getBoundingClientRect().top+2),
          oneSpotlight:document.querySelectorAll('main .network-ez-spotlight').length===1&&
            document.querySelectorAll('main .ez-vehicle-bridge').length===0,
          fourFeatures:features.length===4&&features.every(feature=>{
            const b=feature.getBoundingClientRect();
            return !!featuresRect&&b.width>0&&b.height>0&&
              b.left>=featuresRect.left-2&&b.right<=featuresRect.right+2;
          }),
          productVisible:!!image&&image.complete&&image.naturalWidth>0&&
            image.getBoundingClientRect().width>0,
          cta:guideCta?.getAttribute('href')==='/ezraider/?from=home&amp;return_to=%2F'||
            guideCta?.getAttribute('href')==='/ezraider/?from=home&return_to=%2F'
        };
      });
      check(homeRatings.sectionCount===1&&homeRatings.count===3&&
        homeRatings.sources==='Google|Tripadvisor|GetYourGuide'&&
        homeRatings.visibleCount===3&&homeRatings.visibleSources==='Google|Tripadvisor|GetYourGuide',
        name+' visibly presents all three audited rating platforms');
      check(homeRatings.attributed&&homeRatings.order&&homeRatings.oneSpotlight,
        name+' one dedicated EZRaider spotlight after destinations, no duplicate bridge');
      check(homeRatings.fourFeatures&&homeRatings.productVisible&&homeRatings.cta,
        name+' visible and contained EZRaider image, four benefits and local CTA');
      check(homeRatings.columns===3&&homeRatings.row&&homeRatings.contained,
        name+' root trust stays in one contained three-column row at '+viewport.width+'px');
      if(viewport.width<=800&&(name.startsWith('home-')||name.startsWith('network-home'))){
        const destFirst=await page.evaluate(()=>{
          const action=document.querySelector('main .hero .hero-actions a[href="#destinations"]');
          const hero=document.querySelector('main .hero');
          const spotlight=document.querySelector('main .network-ez-after-destinations');
          const cards=document.querySelector('#destinations');
          if(!action||!hero||!spotlight||!cards)return false;
          const a=action.getBoundingClientRect();
          return a.width>0&&a.height>0&&a.top>=0&&a.bottom<=innerHeight+1&&
            cards.compareDocumentPosition(spotlight)&Node.DOCUMENT_POSITION_FOLLOWING;
        });
        check(destFirst,name+' DR-02 primary destination action visible first viewport');
      }
      const proof=await page.evaluate(()=>{
        const duplicates=document.querySelectorAll('.parent-hero-mosaic,.parent-hero-destination').length;
        const cards=[...document.querySelectorAll('.tour-picker#destinations .tour-choice-card')];
        const active=cards.filter(card=>!card.classList.contains('destination-card--coming-soon'));
        const lower=document.querySelector('.network-manage-section .proof');
        const prior=document.querySelector('.network-value-section .content-grid .content-card:last-child');
        const trust=document.querySelector('.network-trust');
        const destinations=document.querySelector('.tour-picker#destinations');
        const ribbon=document.querySelector('.network-review-ribbon');
        return {
          duplicates,
          cards:active.map(card=>({
            cls:card.className,
            href:card.querySelector('h3 a')?.getAttribute('href'),
            photo:getComputedStyle(card,'::before').backgroundImage,
            contained:(()=>{const b=card.getBoundingClientRect();return b.width>0&&b.left>=0&&b.right<=innerWidth+2})()
          })),
          ribbonPlaced:!!(trust&&destinations&&ribbon&&
            trust.getBoundingClientRect().top<destinations.getBoundingClientRect().top&&
            destinations.getBoundingClientRect().top<ribbon.getBoundingClientRect().top),
          ribbonTitle: ribbon?.querySelector('h2')?.textContent,
          supportLinks:[...document.querySelectorAll('.network-support-card .network-support-action')].map(a=>({href:a.getAttribute('href'),height:Math.round(a.getBoundingClientRect().height),width:Math.round(a.getBoundingClientRect().width)})),
          supportGrid:getComputedStyle(document.querySelector('.network-support-actions')).gridTemplateColumns.split(' ').filter(Boolean).length,
          supportContained:(()=>{
            const card=document.querySelector('.network-support-card');
            return card&&[...card.querySelectorAll('.network-support-action')].every(a=>{
              const b=a.getBoundingClientRect(),p=card.getBoundingClientRect();
              return b.left>=p.left-2&&b.right<=p.right+2;
            });
          })(),
          closingGap:lower&&prior?Math.round(lower.getBoundingClientRect().top-prior.getBoundingClientRect().bottom):999
        };
      });
      check(proof.duplicates===0&&proof.cards.length===2,
        name+' uses exactly two destination cards, without the former duplicate mosaic');
      check(proof.cards.map(c=>c.href).join('|')==='/budapest/|/portugal/',
        name+' destination choices still navigate to Budapest and Marvão');
      check(proof.cards.every(c=>c.contained&&/\/assets\/images\//.test(c.photo)),
        name+' first-party rider photographs remain inside both destination cards');
      check(proof.ribbonPlaced&&proof.ribbonTitle?.includes('EZRaider'),
        name+' real EZRaider reviews follow destinations, before support');
      check(proof.closingGap<=(viewport.width<=800?68:110),
        name+' network footer booking gap remains compact ('+proof.closingGap+'px)');
      check(proof.supportLinks.length===2&&proof.supportLinks[0].href?.startsWith('https://wa.me/36300993099')&&
        proof.supportLinks[1].href==='mailto:support@voy-pro.com',
        name+' direct WhatsApp and email links remain');
      check(proof.supportGrid===2&&proof.supportContained&&proof.supportLinks.every(a=>a.height>=44&&a.width>=44),
        name+' direct support actions remain mobile accessible');
      if(viewport.width<=800){
        // The cookie preferences intentionally hide all floating CTAs.
        // Explicitly choose essential-only in this isolated browser to
        // exercise the actual floating-button interaction without analytics.
        const essential=page.locator('[data-consent-essential]');
        if(await essential.isVisible())await essential.click();
        check(await page.locator('.home-whatsapp').isVisible(),
          name+' floating WhatsApp is available after essential-only consent');
        const manageButton=page.locator('.network-manage-section .btn');
        await manageButton.scrollIntoViewIfNeeded();
        await page.waitForFunction(()=>document.body.classList.contains('home-manage-visible'),null,{timeout:3500});
        const collision=await page.evaluate(()=>{
          const manage=document.querySelector('.network-manage-section .btn');
          const whatsapp=document.querySelector('.home-whatsapp');
          const button=manage.getBoundingClientRect();
          const elem=document.elementFromPoint(button.left+button.width/2,button.top+button.height/2);
          return {hidden:getComputedStyle(whatsapp).visibility==='hidden',
            clickSafe:elem===manage||manage.contains(elem)};
        });
        check(collision.hidden&&collision.clickSafe,name+' floating WhatsApp cannot obstruct visible Manage Booking CTA');
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.waitForFunction(()=>!document.body.classList.contains('home-manage-visible'),null,{timeout:3500});
        // Wait for rendering as well as observer/class state; browser can
        // evaluate CSS in a different frame from the IntersectionObserver.
        await page.waitForFunction(()=>{
          const link=document.querySelector('.home-whatsapp');
          const style=link&&getComputedStyle(link);
          return !!link&&!document.body.classList.contains('home-manage-visible')&&
            style.visibility==='visible'&&style.display!=='none'&&
            Number(style.opacity)>0;
        },null,{timeout:2500}).catch(()=>{});
        const restored=await page.evaluate(()=>{
          const whatsapp=document.querySelector('.home-whatsapp');
          const style=whatsapp&&getComputedStyle(whatsapp);
          return {ok:!!whatsapp&&!document.body.classList.contains('home-manage-visible')&&
            style.visibility==='visible'&&style.display!=='none'&&Number(style.opacity)>0,
            display:style?.display,visibility:style?.visibility,opacity:style?.opacity,
            bodyClass:document.body.className,
            hasManageClass:document.body.classList.contains('home-manage-visible')};
        });
        check(restored.ok,name+' floating WhatsApp becomes visible again after Manage Booking leaves the viewport');
        if(!restored.ok)results.push('DIAGNOSTIC '+name+' restore '+JSON.stringify(restored));
      }
      // Exercise the real static homepage card script in Chromium, not only a
      // Node DOM stub. Clicking card copy must navigate to the destination.
      const upcoming=page.locator('#destinations .destination-card--coming-soon');
      const cities=['prague','vienna','lisbon','athens'];
      const strips=await upcoming.evaluateAll(nodes=>nodes.map(node=>({
        classes:[...node.classList],
        cursor:getComputedStyle(node).cursor,
        width:node.getBoundingClientRect().width,
        direction:getComputedStyle(node).flexDirection
      })));
      check(strips.length===cities.length && cities.every((city,index)=>
        strips[index].classes.includes('destination-card--'+city) &&
        strips[index].cursor==='default' &&
        Math.abs(strips[index].width-strips[0].width)<1 &&
        strips[index].direction===strips[0].direction
      ),name+' all four upcoming cities match the non-clickable Prague strip');
      for(const [slug,selector] of [
        ['budapest','.destination-card--budapest > p'],
        ['portugal','.destination-card--marvao > p']
      ]){
        try{
          await page.locator('#destinations '+selector).evaluate(node=>node.click());
          await page.waitForURL('**/'+slug+'/',{timeout:5000});
          check(new URL(page.url()).pathname==='/'+slug+'/',
            name+' '+slug+' homepage destination card body opens the destination');
          await page.goBack({waitUntil:'domcontentloaded',timeout:10000});
        }catch(error){
          check(false,name+' '+slug+' homepage card body navigation: '+String(error).slice(0,170));
        }
      }
      // The duplicate hero photo mosaic was intentionally removed. Validate
      // the canonical destination CTAs instead of clicking deleted images.
      for(const slug of ['budapest','portugal']){
        try{
          const card=slug==='budapest'?'budapest':'marvao';
          await page.locator('#destinations .destination-card--'+card+' .tour-choice-actions a.btn').click({timeout:5000});
          check(new URL(page.url()).pathname==='/'+slug+'/',name+' clicking '+slug+' destination CTA opens local branch');
          await page.goBack({waitUntil:'domcontentloaded',timeout:10000});
        }catch(error){check(false,name+' destination CTA navigation '+slug+': '+String(error).slice(0,170));}
      }
    }
    if(path.startsWith('/he/'))check(metrics.direction==='rtl',name+' preserves Hebrew RTL direction');
    if(booking){
      check(await page.locator('#booking #availability-form').count()===1,name+' has one Budapest booking form');
      for(const key of ['experience','date','adults','children','babies']){
        check(await page.locator('#availability-form [name="'+key+'"]').count()===1,
          name+' booking form includes '+key);
      }
    }
    // Focused P1 participant-count visual regression (no real booking/provider calls).
    // The child passenger price note must sit above its count control and all
    // three selects must share a baseline in the desktop/3-column mobile grid.
    if(booking&&['budapest-en-desktop','budapest-en-mobile',
                 'budapest-he-mobile','budapest-hu-narrow'].includes(name)){
      try{
        await page.waitForSelector('#availability-form [data-passenger-price-info]',{timeout:5000});
        const layout=await page.evaluate(()=>{
          const form=document.querySelector('#availability-form');
          const names=['adults','children','babies'];
          const selects=names.map(n=>form?.querySelector('.party-fields select[name="'+n+'"]'));
          const hints=['children','babies'].map(n=>form?.querySelector('.party-fields select[name="'+n+'"]')?.closest('.field')?.querySelector('[data-passenger-price-info]'));
          const hint=hints[0];
          const parent=hint?.closest('.field');
          const row=form?.querySelector('.party-fields');
          const tops=selects.map(x=>x?.getBoundingClientRect().top);
          return {
            fields:selects.every(Boolean),
            hintBeforeSelect:hints.every((h,i)=>!!h&&h.parentElement===selects[i+1]?.closest('.field')&&h.nextElementSibling===selects[i+1]),
            hintVisible:hints.every(h=>!!h&&h.getBoundingClientRect().height>0),
            hintText:hints.map(h=>(h?.textContent||'').trim()),
            rowColumns:getComputedStyle(row).gridTemplateColumns.split(' ').length,
            controlTops:tops,
            pageOverflow:document.documentElement.scrollWidth>window.innerWidth+1,
            labelText:names.map(n=>form?.querySelector('.party-fields select[name="'+n+'"]')?.closest('.field')?.querySelector('label')?.textContent?.trim()||'')
          };
        });
        check(layout.fields&&layout.hintBeforeSelect&&layout.hintVisible&&layout.hintText.length===2&&layout.hintText.every(Boolean),
          name+' child and baby prices visible above their selectors');
        check(!layout.pageOverflow,name+' participant grid has no horizontal overflow');
        check(layout.labelText.every(Boolean),name+' participant controls retain accessible visible labels');
        if(viewport.width>360){
          check(layout.rowColumns===3&&layout.controlTops.every(t=>Number.isFinite(t))&&
            Math.max(...layout.controlTops)-Math.min(...layout.controlTops)<=2,
            name+' three participant selectors share a vertical baseline');
        }else{
          check(layout.rowColumns===1,name+' 320px participant selectors stack safely');
        }
        const party=page.locator('#availability-form .party-fields');
        await party.scrollIntoViewIfNeeded();
        await party.screenshot({path:join(out,'participant-'+name+'.png'),animations:'disabled'});
        results.push('SCREENSHOT: participant-'+name+'.png | '+viewport.width+'px | participant count controls');
      }catch(error){
        failures++;results.push('FAIL: participant '+name+' '+String(error).slice(0,380));
      }
    }
    if(request){
      const requestForm=page.locator('#request [data-portugal-request-form]');
      check(await requestForm.count()===1,
        name+' has local Marvão request form');
      const routeLinks=page.locator('[data-portugal-tour]');
      check(await routeLinks.count()===3,
        name+' offers three local route request links');
      const route=requestForm.locator('select[name="route"]');
      const date=requestForm.locator('input[name="date"]');
      const people=requestForm.locator('select[name="people"]');
      const language=requestForm.locator('select[name="guide_language"]');
      check((await route.inputValue())===''&&(await language.inputValue())==='',
        name+' does not silently preselect route or guide language');
      check(JSON.stringify(await people.locator('option').evaluateAll(list=>list.map(x=>x.value)))===
        JSON.stringify(['2','3','4']),name+' requests only published 2–4 person group sizes');
      check(JSON.stringify(await language.locator('option').evaluateAll(list=>list.map(x=>x.value)))===
        JSON.stringify(['','en','pt']),name+' asks explicitly for local EN/PT guiding');
      check(/^\d{4}-\d{2}-\d{2}$/.test(await date.getAttribute('min')||''),
        name+' rejects dates before local request date');
      // Each public tour CTA must prefill the corresponding local form route.
      for(const code of ['express','explorer','megalithic']){
        const cta=page.locator('[data-portugal-tour="'+code+'"]');
        check(await cta.getAttribute('href')==='#request',name+' '+code+' links to local request form');
        await cta.click();
        check(await route.inputValue()===code,name+' '+code+' preselects the correct route');
      }
      const initialStatus=await requestForm.locator('[data-portugal-request-status]').innerText();
      // Clicking a tour card must dispatch a real form change. A previously
      // visible missing-fields warning must clear without a WhatsApp handoff.
      await route.selectOption('');
      const missingPrevented=await requestForm.evaluate(el=>
        !el.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
      const missingStatus=await requestForm.locator('[data-portugal-request-status]').innerText();
      check(missingPrevented&&missingStatus!==initialStatus,
        name+' missing route shows a validation warning before changing a tour card');
      const beforeRouteClickUrl=page.url();
      await page.locator('[data-portugal-tour="explorer"]').click();
      check(await route.inputValue()==='explorer'&&
        await requestForm.locator('[data-portugal-request-status]').innerText()===initialStatus,
        name+' tour card updates select and clears obsolete form warning');
      check(page.url().split('#')[0]===beforeRouteClickUrl.split('#')[0],
        name+' tour-card correction stays on the same request page');
      await route.selectOption('express');
      await date.fill('2000-01-01');
      await language.selectOption('en');
      await requestForm.locator('input[name="full_name"]').fill('Browser fixture');
      // Bypass HTML native required validation only to exercise the site's
      // explicit past-date guard. This must never open WhatsApp or submit data.
      const prevented=await requestForm.evaluate(el=>{
        const ev=new Event('submit',{bubbles:true,cancelable:true});
        return !el.dispatchEvent(ev);
      });
      const changedStatus=await requestForm.locator('[data-portugal-request-status]').innerText();
      check(prevented&&changedStatus!==initialStatus&&changedStatus.length>5,
        name+' past date gives localized validation instead of sending a request');
      check(await date.inputValue()==='2000-01-01',name+' invalid preferred date stays editable');
      // Reproduce a mobile/desktop Marvão tab left open into the next Lisbon
      // calendar day. This cannot navigate to WhatsApp or contact real APIs.
      await page.clock.setFixedTime(new Date('2026-10-26T00:01:30.000Z'));
      await date.fill('2026-10-25');
      await date.blur();
      await date.focus();
      check(await date.getAttribute('min')==='2026-10-26',
        name+' overnight Lisbon calendar advances the displayed minimum');
      check(await date.inputValue()==='2026-10-25',
        name+' overnight guard preserves guest date for explicit correction');
      const originalUrl=page.url();
      const staleRequestPrevented=await requestForm.evaluate(el=>
        !el.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
      const message=await requestForm.locator('[data-portugal-request-status]').innerText();
      const expectedPastMessage=name.includes('-pt-')?'Escolha a data de hoje':
        name.includes('-he-')?'יש לבחור את התאריך':'Choose today or a future date';
      check(staleRequestPrevented&&message.includes(expectedPastMessage),
        name+' next-day past date is rejected with a localized status');
      check(page.url()===originalUrl&&
        await date.inputValue()==='2026-10-25',
        name+' rejected overnight date does not navigate or silently change');
    }
    if(b2b){
      const planner=page.locator('[data-b2b-planner="'+b2b+'"]');
      check(await planner.count()===1,
        name+' displays dedicated '+b2b+' B2B planner');
      const language=planner.locator('select[name="guide_language"]');
      const englishRow=planner.locator('.b2b-english-check');
      const english=planner.locator('input[name="english_ok"]');
      const decline=planner.locator('[data-b2b-english-decline]');
      check(await language.count()===1,name+' B2B planner asks for guide language');
      check(await english.count()===1&&await decline.count()===1,
        name+' offers explicit yes and no fallback choices');
      check(!(await english.isChecked()),name+' English fallback starts unanswered');
      check(!(await englishRow.isVisible())&&await english.isDisabled(),
        name+' English fallback is hidden until a non-English choice');
      await language.selectOption('he');
      check(await englishRow.isVisible()&&await english.isEnabled(),
        name+' non-English primary shows optional English question');
      await english.check();
      check(await english.isChecked(),name+' customer can explicitly accept alternative');
      await language.selectOption('hu');
      check(!(await english.isChecked())&&await english.isEnabled()&&
        await decline.getAttribute('aria-pressed')==='false',
        name+' changing non-English language clears previous acceptance');
      await decline.click();
      check(await decline.getAttribute('aria-pressed')==='true'&&!(await english.isChecked()),
        name+' customer can explicitly refuse English as a guide-language alternative');
      await english.check();
      check(await decline.getAttribute('aria-pressed')==='false',
        name+' opting into English clears explicit refusal');
      await language.selectOption('en');
      check(!(await english.isChecked())&&await english.isDisabled()&&
        !(await englishRow.isVisible())&&!(await decline.isVisible())&&
        await decline.getAttribute('aria-pressed')==='false',
        name+' English primary cannot inherit or duplicate either alternative choice');
    }
    if(rtb){
      // Exercise the actual progressive enhancement of all nine request-only
      // tour pages without sending any customer data or POSTing to a backend.
      const enquiry=page.locator('main form.voy-rtb-enquiry');
      await enquiry.waitFor({state:'visible',timeout:8000});
      check(await enquiry.count()===1,name+' has exactly one enhanced Request-to-Book enquiry');
      check(await page.evaluate(()=>window.__legacyRtbFormInsertions===0)&&
        await page.locator('[data-special-request-builder]').count()===0,
        name+' never renders even a transient deprecated WhatsApp form');
      const language=enquiry.locator('select[name="requested_guide_language"]');
      const fallback=enquiry.locator('input[name="english_alternative_accepted"]');
      const row=enquiry.locator('.voy-rtb-checkbox');
      const decline=enquiry.locator('[data-rtb-english-decline]');
      check(await language.count()===1&&await fallback.count()===1&&await decline.count()===1,
        name+' has requested guiding language plus yes/no/unknown English alternative');
      check(!(await fallback.isChecked())&&!(await row.isVisible()),
        name+' English fallback is initially unanswered and hidden');
      await language.selectOption('he');
      check(await row.isVisible()&&await decline.isVisible()&&
        await decline.getAttribute('aria-pressed')==='false',
        name+' non-English primary reveals unknown, explicit yes and no');
      await decline.click();
      check(await decline.getAttribute('aria-pressed')==='true'&&!(await fallback.isChecked()),
        name+' customer can explicitly decline English');
      await fallback.check();
      check(await fallback.isChecked()&&await decline.getAttribute('aria-pressed')==='false',
        name+' accepting English clears explicit refusal');
      await language.selectOption('hu');
      check(!(await fallback.isChecked())&&await decline.getAttribute('aria-pressed')==='false'&&
        await row.isVisible(),name+' primary-language change clears consent');
      await decline.click();
      await decline.click();
      check(await decline.getAttribute('aria-pressed')==='false'&&!(await fallback.isChecked()),
        name+' guest can return to unknown without falsely declining');
      await language.selectOption('en');
      check(!(await fallback.isChecked())&&!(await row.isVisible())&&
        !(await decline.isVisible()),name+' English primary hides alternative choices');
      const required=await enquiry.locator('[name="requested_date"],[name="requested_time"],[name="party_size"],[name="contact_name"]').count();
      check(required===4,name+' includes mandatory date/time/riders/contact details');
    }
    if(localWhatsApp){
      const links=await page.locator('a[href^="https://wa.me/"]').evaluateAll(anchors=>
        anchors.map(a=>a.href));
      check(links.length>0&&links.some(url=>url.startsWith('https://wa.me/'+localWhatsApp)),
        name+' has local '+localWhatsApp+' WhatsApp link');
      if(tourFloat){
        check(await page.locator('a.tour-floating-whatsapp[href^="https://wa.me/'+localWhatsApp+'"]').count()===1,
          name+' has destination-specific floating WhatsApp for request-only tour');
      }
    }
    if(heroImage){
      const hero=page.locator('.hero-photo-frame img').first();
      check(await hero.count()===1,name+' has a dedicated tour hero photo');
      if(await hero.count()){
        const loaded=await hero.evaluate(async img=>{
          try{await img.decode();return img.naturalWidth>0&&img.naturalHeight>0;}
          catch{return false;}
        });
        check(loaded,name+' tour hero photo decodes from the local built assets');
      }
    }
    await page.screenshot({path:join(out,name+'.png'),fullPage,animations:'disabled',timeout:20000});
    results.push('SCREENSHOT: '+name+'.png | '+viewport.width+'x'+viewport.height+' | '+metrics.lang+' | '+metrics.heading.slice(0,70));
    if(viewport.width<=1180){
      const menu=page.locator('.nav-menu-toggle');
      check(await menu.isVisible(),name+' mobile navigation control visible');
      if(await menu.isVisible()){
        await menu.click();
        const sheetOpened=await page.locator('#mobile-nav-sheet').isVisible();
        const expanded=await menu.getAttribute('aria-expanded');
        check(sheetOpened,name+' mobile sheet opens');
        check(expanded==='true',name+' menu reports expanded state');
        if(sheetOpened){
          check(await page.evaluate(()=>document.activeElement===document.querySelector('.mobile-nav-close')),
            name+' modal receives initial keyboard focus');
          await page.keyboard.press('Shift+Tab');
          check(await page.evaluate(()=>{
            const root=document.querySelector('#mobile-nav-sheet');
            return document.activeElement===Array.from(root.querySelectorAll('button,a[href]')).at(-1);
          }),name+' Shift+Tab wraps focus to last mobile nav link');
          await page.keyboard.press('Tab');
          check(await page.evaluate(()=>document.activeElement===document.querySelector('.mobile-nav-close')),
            name+' Tab wraps focus to modal close control');
        }
        if(!sheetOpened||expanded!=='true'){
          const diagnostic=await page.evaluate(()=>({
            menu:document.querySelector('.nav-menu-toggle')?.outerHTML,
            sheet:document.querySelector('#mobile-nav-sheet')?.outerHTML.slice(0,320),
            cssDisplay:getComputedStyle(document.querySelector('#mobile-nav-sheet')).display,
            bodyClass:document.body.className,
            onClick:typeof document.querySelector('.nav-menu-toggle')?.onclick,
            innerWidth:window.innerWidth,
            activeElement:document.activeElement?.outerHTML.slice(0,200)
          }));
          results.push('DIAGNOSTIC '+name+': '+JSON.stringify({diagnostic,runtimeErrors}).slice(0,2200));
        }
        await page.keyboard.press('Escape');
        check(!(await page.locator('#mobile-nav-sheet').isVisible()),name+' Escape closes menu');
        check(await menu.getAttribute('aria-expanded')==='false',name+' menu resets aria-expanded');
        check(await page.evaluate(()=>document.activeElement===document.querySelector('.nav-menu-toggle')),
          name+' Escape returns focus to original menu button');
        // A real keyboard Enter on a menu link should close the modal and
        // return focus even if another handler cancels navigation. Cancelling
        // the link is confined to this browser fixture; website code never
        // calls preventDefault or changes the link destination.
        if(['home-mobile','budapest-he-mobile','budapest-hu-narrow','marvao-pt-mobile'].includes(name)){
          await menu.click();
          const link=page.locator('#mobile-nav-sheet a[href]').first();
          const originalHref=await link.getAttribute('href');
          await link.evaluate(a=>{
            a.addEventListener('click',event=>{
              event.preventDefault();
              window.__voyNavQALinkActivated=true;
            },{once:true});
          });
          await link.focus();
          await page.keyboard.press('Enter');
          check(await page.evaluate(()=>window.__voyNavQALinkActivated===true),
            name+' keyboard Enter activates a real mobile navigation link');
          check(await page.locator('#mobile-nav-sheet').isHidden()&&
            await menu.getAttribute('aria-expanded')==='false',
            name+' keyboard link closes mobile dialog and resets ARIA');
          check(await page.evaluate(()=>!document.body.classList.contains('nav-open')),
            name+' keyboard link releases the body scroll lock');
          check(await page.evaluate(()=>document.activeElement===document.querySelector('.nav-menu-toggle')),
            name+' keyboard link restores visible menu-button focus');
          check(await link.getAttribute('href')===originalHref,
            name+' keyboard link does not rewrite its destination');
        }
      }
    }
    if(guide){
      check(await page.locator('.ez-context-toolbar [data-ez-context="back"]').count()===1,name+' has source-aware return link');
      check(await page.locator('.ez-destination-chooser').count()===1,name+' has destination chooser');
      const chooser=page.locator('section.ez-destination-chooser');
      check(await chooser.locator('.destination-card').count()===2 &&
        await chooser.locator('[data-ez-destination-card="budapest"]').count()===1 &&
        await chooser.locator('[data-ez-destination-card="marvao"]').count()===1,
        name+' only Budapest and Marvão use the network-home destination-card format');
      check(await page.locator('.ez-outro').count()===0 &&
        await page.locator('main [data-ez-context="booking"], main [data-ez-context="family"], main [data-ez-context="contact"]').count()===0,
        name+' removes the repeated destination calls above the final chooser');
      const guideRhythm=await page.evaluate(()=>{
        const section=document.querySelector('.ez-learning');
        const m=document.querySelector('.ez-manufacturer a');
        const seats=[...document.querySelectorAll('.ez-seat-model>a')];
        const columns=getComputedStyle(document.querySelector('.ez-destination-chooser .tour-choice-grid')).gridTemplateColumns.trim().split(' ').length;
        return {sectionPadding:parseFloat(getComputedStyle(section).paddingTop),
          manufacturer:parseFloat(getComputedStyle(m).fontSize),
          seats:seats.map(e=>parseFloat(getComputedStyle(e).fontSize)),
          columns};
      });
      check(guideRhythm.manufacturer<=13&&guideRhythm.seats.length===2&&guideRhythm.seats.every(x=>x<=13),
        name+' manufacturer and child-seat links are quieter editorial links');
      check(guideRhythm.sectionPadding<=(viewport.width<=620?30:45),
        name+' guide spacing compact at '+viewport.width+'px');
      check(guideRhythm.columns===(viewport.width<=800?1:2),
        name+' final destination cards reflow correctly');
    }
    if(tourGuide){
      const link=page.locator('a[data-ez-tour-guide]');
      check(await link.count()===1&&await link.isVisible(),
        name+' has one visible contextual EZRaider guide link');
      const sourcePath=new URL(page.url()).pathname;
      const lang=metrics.lang;
      const prefix=lang==='he'?'/he/':lang==='hu'?'/hu/':'/';
      const destination=prefix+'ezraider/?from=budapest&return_to='+encodeURIComponent(sourcePath);
      check(await link.getAttribute('href')===destination,
        name+' guide link preserves exact originating tour and Budapest branch');
      // Real navigation on representative EN, HE and HU pages, no live API.
      if(['heroes-he-mobile','citadella-hu-desktop','extended-en-mobile','budapest-en-private-mobile','budapest-he-groups-mobile','budapest-hu-corporate-desktop'].includes(name)){
        await link.click();
        await page.waitForURL(url=>url.pathname===prefix+'ezraider/',{timeout:8000});
        check(await page.locator('.ez-context-toolbar [data-ez-context="back"]').getAttribute('href')===sourcePath,
          name+' guide Back action returns exactly to tour');
        check(await page.locator('.ez-destination-chooser [data-ez-destination-card="budapest"] .tour-choice-actions a').getAttribute('href')===prefix+'budapest/',
          name+' only the final destination card routes Budapest visitors locally');
        const pt=await page.locator('[data-ez-language][hreflang="pt"]').first().getAttribute('href');
        check(pt?.includes('from=budapest')&&pt.includes('return_to='+encodeURIComponent(sourcePath)),
          name+' switching guide to Portuguese retains original tour context');
      }
    }
    // Silent JS failures can leave a page visually attractive but unusable.
    // All third-party requests are blocked, so only local page script errors
    // are counted; HTTP/network failures are intentionally not treated as JS errors.
    if(runtimeErrors.length){
      check(false,name+' has no uncaught JavaScript errors: '+runtimeErrors.join(' | ').slice(0,350));
      results.push('BROWSER ERRORS '+name+': '+runtimeErrors.join(' | ').slice(0,1200));
    }else check(true,name+' has no uncaught JavaScript errors');
    return page;
  }catch(e){
    failures++;results.push('FAIL: '+name+' browser error '+(e.stack||String(e)).slice(0,600));
    await page.close();
    return null;
  }
}
try{
  const desktop={width:1365,height:900},mobile={width:390,height:844},narrow={width:320,height:700};
  const budapest='36300993099',marvao='351935695004';
  // Sample the customer-facing funnel across source/destination, locale,
  // RTL, 320px narrow screens, classic booking, RTB and B2B enquiry.
  // These are smoke checks, not real payment/availability/API integrations.
  const scenarios=[
    ['budapest-firstscreen-en','/budapest/',{width:375,height:812},{}],
    ['budapest-firstscreen-he','/he/budapest/',{width:375,height:812},{}],
    ['budapest-firstscreen-hu','/hu/budapest/',{width:375,height:812},{}],
    ['dr02-en-375','/',{width:375,height:812},{}],
    ['dr02-he-375','/he/',{width:375,height:812},{}],
    ['dr02-hu-375','/hu/',{width:375,height:812},{}],
    ['dr02-es-375','/es/',{width:375,height:812},{}],
    ['dr02-en-390','/',{width:390,height:844},{}],
    ['dr02-he-390','/he/',{width:390,height:844},{}],
    ['dr02-hu-390','/hu/',{width:390,height:844},{}],
    ['dr02-es-390','/es/',{width:390,height:844},{}],
    ['dr06-en-320','/',{width:320,height:700},{}],
    ['dr06-en-375','/',{width:375,height:812},{}],
    ['dr06-en-390','/',{width:390,height:844},{}],
    ['dr06-en-768','/',{width:768,height:800},{}],
    ['dr06-en-1440','/',{width:1440,height:900},{}],
    ['dr06-he-320','/he/',{width:320,height:700},{}],
    ['dr06-he-375','/he/',{width:375,height:812},{}],
    ['dr06-he-390','/he/',{width:390,height:844},{}],
    ['dr06-he-768','/he/',{width:768,height:800},{}],
    ['dr06-he-1440','/he/',{width:1440,height:900},{}],
    ['dr06-hu-320','/hu/',{width:320,height:700},{}],
    ['dr06-hu-375','/hu/',{width:375,height:812},{}],
    ['dr06-hu-390','/hu/',{width:390,height:844},{}],
    ['dr06-hu-768','/hu/',{width:768,height:800},{}],
    ['dr06-hu-1440','/hu/',{width:1440,height:900},{}],
    ['dr06-es-320','/es/',{width:320,height:700},{}],
    ['dr06-es-375','/es/',{width:375,height:812},{}],
    ['dr06-es-390','/es/',{width:390,height:844},{}],
    ['dr06-es-768','/es/',{width:768,height:800},{}],
    ['dr06-es-1440','/es/',{width:1440,height:900},{}],
    ['home-desktop','/',desktop,{fullPage:true}],
    ['home-mobile','/',mobile,{fullPage:true}],
    ['home-narrow','/',narrow,{fullPage:true}],
    ['budapest-en-desktop','/budapest/',desktop,{booking:true,localWhatsApp:budapest}],
    ['budapest-hu-desktop-whatsapp-repro','/hu/budapest/',{width:1363,height:936},{booking:true,localWhatsApp:budapest}],
    ['budapest-en-mobile','/budapest/',mobile,{booking:true,localWhatsApp:budapest}],
    ['budapest-en-tablet','/budapest/',{width:1024,height:800},{booking:true,localWhatsApp:budapest}],
    ['budapest-he-mobile','/he/budapest/',mobile,{fullPage:true,booking:true,localWhatsApp:budapest}],
    ['budapest-hu-narrow','/hu/budapest/',narrow,{booking:true,localWhatsApp:budapest}],
    ['marvao-pt-mobile','/pt/portugal/',mobile,{fullPage:true,request:true,localWhatsApp:marvao}],
    ['marvao-pt-narrow','/pt/portugal/',narrow,{request:true,localWhatsApp:marvao}],
    ['marvao-he-mobile','/he/portugal/',mobile,{request:true,localWhatsApp:marvao}],
    ['marvao-en-desktop','/portugal/',desktop,{request:true,localWhatsApp:marvao}],
    ['budapest-he-family-mobile','/he/budapest/with-kids/',mobile,{booking:true,localWhatsApp:budapest}],
    ['budapest-hu-family-narrow','/hu/budapest/with-kids/',narrow,{booking:true,localWhatsApp:budapest}],
    ['budapest-buda-en-mobile','/budapest/tours/buda-castle-ezraider-tour/',mobile,{fullPage:true,booking:true,localWhatsApp:budapest}],
    ['budapest-buda-he-narrow','/he/budapest/tours/buda-castle-ezraider-tour/',narrow,{booking:true,localWhatsApp:budapest}],
    ['budapest-margaret-hu-mobile','/hu/budapest/tours/margaret-island-ezraider-tour/',mobile,{booking:true,localWhatsApp:budapest}],
    ['budapest-en-private-mobile','/budapest/private-tours/',mobile,{booking:true,tourGuide:true,localWhatsApp:budapest}],
    ['budapest-he-private-mobile','/he/budapest/private-tours/',mobile,{booking:true,tourGuide:true,localWhatsApp:budapest}],
    ['budapest-hu-private-narrow','/hu/budapest/private-tours/',narrow,{booking:true,tourGuide:true,localWhatsApp:budapest}],
    ['budapest-en-groups-mobile','/budapest/group-tours/',mobile,{booking:true,b2b:'group',tourGuide:true,localWhatsApp:budapest}],
    ['budapest-he-groups-mobile','/he/budapest/group-tours/',mobile,{booking:true,b2b:'group',tourGuide:true,localWhatsApp:budapest}],
    ['budapest-hu-groups-narrow','/hu/budapest/group-tours/',narrow,{booking:true,b2b:'group',tourGuide:true,localWhatsApp:budapest}],
    ['budapest-en-corporate-desktop','/budapest/corporate-events/',desktop,{booking:true,b2b:'corporate',tourGuide:true,localWhatsApp:budapest}],
    ['budapest-he-corporate-mobile','/he/budapest/corporate-events/',mobile,{booking:true,b2b:'corporate',tourGuide:true,localWhatsApp:budapest}],
    ['budapest-hu-corporate-desktop','/hu/budapest/corporate-events/',desktop,{booking:true,b2b:'corporate',tourGuide:true,localWhatsApp:budapest}],
    ['heroes-en-mobile','/budapest/tours/heroes-square-city-ezraider-tour/',mobile,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['heroes-hu-narrow','/hu/budapest/tours/heroes-square-city-ezraider-tour/',narrow,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['heroes-he-mobile','/he/budapest/tours/heroes-square-city-ezraider-tour/',mobile,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['citadella-en-mobile','/budapest/tours/citadella-advanced-ezraider-tour/',mobile,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['citadella-he-narrow','/he/budapest/tours/citadella-advanced-ezraider-tour/',narrow,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['citadella-hu-desktop','/hu/budapest/tours/citadella-advanced-ezraider-tour/',desktop,{rtb:true,tourGuide:true,localWhatsApp:budapest,tourFloat:true,heroImage:true}],
    ['extended-en-mobile','/budapest/tours/buda-margaret-extended-tour/',mobile,{rtb:true,tourGuide:true,localWhatsApp:budapest,heroImage:true}],
    ['extended-he-mobile','/he/budapest/tours/buda-margaret-extended-tour/',mobile,{rtb:true,tourGuide:true,localWhatsApp:budapest,heroImage:true}],
    ['extended-hu-desktop','/hu/budapest/tours/buda-margaret-extended-tour/',desktop,{rtb:true,tourGuide:true,localWhatsApp:budapest,heroImage:true}],
    ['guide-en-mobile','/ezraider/?from=home&return_to=%2F',mobile,{fullPage:true,guide:true}],
    ['guide-pt-mobile','/pt/ezraider/?from=marvao-pt&return_to=%2Fpt%2Fportugal%2F',mobile,{fullPage:true,guide:true}],
    ['guide-he-mobile','/he/ezraider/?from=budapest&return_to=%2Fhe%2Fbudapest%2Ftours%2Fbuda-castle-ezraider-tour%2F',mobile,{guide:true}],
    ['guide-hu-desktop','/hu/ezraider/?from=budapest',desktop,{guide:true}]
  ];
  for(const [name,path,viewport,opts] of scenarios){
    const page=await visit(name,path,viewport,opts);
    if(!page)continue;
    try{
      if(name.startsWith('dr06-')){
        const m=await page.evaluate(()=>{
          const area=document.querySelector('.network-value-section');
          const support=area?.querySelectorAll('article.content-card.network-support-card')||[];
          const other=area?.querySelectorAll('article.content-card')||[];
          const benefits=[...document.querySelectorAll('.network-ez-after-destinations .network-ez-feature-card')];
          const prague=document.querySelector('.destination-card--prague');
          const active=['budapest','marvao'].map(key=>document.querySelector('.destination-card--'+key));
          const actionCounts=active.map(card=>card?.querySelectorAll('.tour-choice-actions a[href]')?.length||0);
          return {support:support.length,other:other.length,benefits:benefits.length,
            pragueSlim:!!prague&&active.every(card=>card&&prague.getBoundingClientRect().height<card.getBoundingClientRect().height),
            actionCounts,overflow:document.documentElement.scrollWidth>innerWidth+1};
        });
        check(m.support===1&&m.other===1&&m.benefits===4&&m.pragueSlim&&
          m.actionCounts.every(v=>v===1)&&!m.overflow,
          name+' DR-06 actionable value, compact four-benefit row, Prague strip and one destination CTA: '+JSON.stringify(m));
      }
      if(name==='budapest-he-mobile'){
        const pills=await page.evaluate(()=>{
          const all=[...document.querySelectorAll('body *')].filter(el=>{
            const st=getComputedStyle(el),r=el.getBoundingClientRect();
            if(st.display==='none'||st.visibility==='hidden'||r.width===0||r.height===0)return false;
            const rad=parseFloat(st.borderTopLeftRadius);
            return rad>=20&&rad>=Math.min(r.width,r.height)*.44;
          });
          const decorative=all.filter(el=>el.matches('.hero .facts>span,.tour-highlights>span,.tour-tag,.popular-pill'));
          return {total:all.length,decorative:decorative.length};
        });
        check(pills.total<=40&&pills.decorative===0,
          name+' DR-06 rounded-element count <=40 and zero decorative pills ('+JSON.stringify(pills)+')');
      }
      if(name.startsWith('dr02-')){
        // Preserve the first-fold test's explicit reset after the generic root smoke.
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.waitForFunction(()=>window.scrollY===0,null,{timeout:2500});
        const measure=await page.evaluate(()=>{
          const action=document.querySelector('main .hero .hero-actions a[href="#destinations"]');
          const cards=document.querySelector('#destinations');
          const guide=document.querySelector('.network-ez-after-destinations');
          const r=action?.getBoundingClientRect();
          return {first:!!r&&r.width>0&&r.height>=24&&r.top>=0&&r.bottom<=innerHeight,
            order:!!cards&&!!guide&&Boolean(cards.compareDocumentPosition(guide)&Node.DOCUMENT_POSITION_FOLLOWING),
            overflow:document.documentElement.scrollWidth>innerWidth+1};
        });
        check(measure.first&&measure.order&&!measure.overflow,
          name+' destination action fully visible, guide follows destinations, no overflow');
      }
      if(name.startsWith('budapest-firstscreen-')){
        const banner=page.locator('.consent-banner');
        const bannerBox=await banner.boundingBox();
        check(Boolean(bannerBox)&&bannerBox.height<=viewport.height*.35,
          name+' mobile cookie consent occupies <=35% of viewport height');
        const essential=page.locator('[data-consent-essential]');
        if(await essential.isVisible())await essential.click();
        await page.evaluate(()=>window.scrollTo(0,0));
        const firstScreen=await page.evaluate(()=>{
          const primary=document.querySelector('.hero-actions [data-track="booking_cta"]');
          const preview=document.querySelector('.voy-preview-ribbon');
          const chips=[...document.querySelectorAll('.budapest-hero-facts>span')];
          const b=primary?.getBoundingClientRect();
          const rects=chips.map(node=>node.getBoundingClientRect());
          return {preview:!!preview&&getComputedStyle(preview).display!=='none'&&preview.getBoundingClientRect().height>0,
            count:chips.length,inline:rects.length===3&&rects.every(x=>Math.abs(x.top-rects[0].top)<3),
            cta:!!b&&b.top>=0&&b.bottom<=innerHeight,
            consentClosed:!document.querySelector('.consent-banner'),
            noOverflow:document.documentElement.scrollWidth<=innerWidth+2};
        });
        check(firstScreen.preview,name+' preview ribbon remains visible');
        check(firstScreen.count===3&&firstScreen.inline,
          name+' hero has exactly three facts on one line');
        check(firstScreen.consentClosed&&firstScreen.cta,
          name+' primary CTA is fully on first 375x812 screen after consent closes');
        check(firstScreen.noOverflow,name+' no mobile horizontal overflow');
      }
      // Marvão floating and mobile-menu WhatsApp links must reflect the most
      // recent PUBLIC request selections. The browser uses the locally built
      // artifact; external WhatsApp, FBM and tracking requests are blocked.

      // Work #692 / P2 #705 public repro: at 1363×936, a wide fixed
      // WhatsApp button masked part of the HU private-tour availability CTA.
      // Align the real CTA near the floating action to test actual geometry,
      // not just static CSS strings. All third-party requests remain blocked.
      if(name==='budapest-hu-desktop-whatsapp-repro'){
        await page.evaluate(()=>{
          document.querySelector('[data-consent-essential]')?.click();
          const cta=document.querySelector('a[href="/hu/budapest/private-tours/#booking"]');
          if(!cta)return;
          const targetBottom=window.innerHeight-25;
          window.scrollBy(0,cta.getBoundingClientRect().bottom-targetBottom);
        });
        const overlap=await page.evaluate(()=>{
          const cta=document.querySelector('a[href="/hu/budapest/private-tours/#booking"]');
          const wa=document.querySelector('a.whatsapp.compact-booking-whatsapp');
          if(!cta||!wa)return null;
          const a=cta.getBoundingClientRect(),b=wa.getBoundingClientRect();
          const horizontal=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left));
          const vertical=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
          const cx=(a.left+a.right)/2,cy=(a.top+a.bottom)/2;
          const hit=document.elementFromPoint(cx,cy);
          return {
            horizontal,vertical,width:b.width,height:b.height,
            targetClickable:Boolean(hit&&(hit===cta||cta.contains(hit))),
            accessible:(wa.getAttribute('aria-label')||'').includes('WhatsApp'),
            href:wa.getAttribute('href')||'',
            labelHidden:getComputedStyle(wa.querySelector('.compact-booking-whatsapp-label')).display==='none'
          };
        });
        check(Boolean(overlap),name+' HU private CTA and floating WhatsApp are present');
        check((overlap?.vertical||0)>0,name+' QA aligns both controls within the same vertical screen region');
        check(overlap?.horizontal===0,name+' no WhatsApp/private CTA overlap at 1363px');
        check(overlap?.targetClickable===true,name+' the private-tour CTA remains the actual hit target');
        check(overlap?.width>=44&&overlap?.width<=60&&overlap?.height>=44,
          name+' WhatsApp retains a usable icon hit target');
        check(overlap?.accessible&&overlap?.labelHidden&&
          overlap?.href.startsWith('https://wa.me/36300993099'),
          name+' accessible HU WhatsApp stays functional without its wide visual label');
      }

      if(name.startsWith('marvao-')){
        const form=page.locator('#request [data-portugal-request-form]');
        await form.locator('select[name="route"]').selectOption('explorer');
        // Never freeze a public request test to a calendar date that will
        // expire. The live picker itself sets min using Lisbon's local day;
        // use its bound as the source of truth, independent of runner zone.
        const dateInput=form.locator('input[name="date"]');
        const lisbonMinimum=await dateInput.getAttribute('min');
        check(/^\d{4}-\d{2}-\d{2}$/.test(lisbonMinimum||''),
          name+' Marvão test reads a valid Lisbon-local date minimum');
        const chosenDate=new Date(Date.parse(lisbonMinimum+'T12:00:00Z')+
          3*24*60*60*1000).toISOString().slice(0,10);
        check(chosenDate>=lisbonMinimum,
          name+' selected future request date is not earlier than Lisbon minimum');
        await dateInput.fill(chosenDate);
        await form.locator('select[name="people"]').selectOption('4');
        await form.locator('select[name="guide_language"]').selectOption('pt');
        await form.locator('input[name="full_name"]').fill('Private Browser Name');
        await form.locator('textarea[name="notes"]').fill('Private Browser Notes');
        const floating=page.locator('a.whatsapp[data-wa]');
        const floatingUrl=await floating.evaluate(link=>{
          link.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
          return link.href;
        });
        const floated=new URL(floatingUrl);
        const message=floated.searchParams.get('text')||'';
        const peopleLabel=name.includes('-he-')?'משתתפים: 4':
          name.includes('-pt-')?'Pessoas: 4':'People: 4';
        // The customer message is localized: never mistake a formatted date
        // or a translated guide-language name for dropped form values.
        const dateLocale=name.includes('-he-')?'he-IL':
          name.includes('-pt-')?'pt-PT':'en-GB';
        const formattedDate=new Intl.DateTimeFormat(dateLocale,{
          day:'numeric',month:'short',year:'numeric',timeZone:'UTC'
        }).format(new Date(chosenDate+'T12:00:00Z'));
        const languageLabel=name.includes('-he-')?'פורטוגזית':
          name.includes('-pt-')?'Português':'Portuguese';
        check(floated.hostname==='wa.me'&&floated.pathname==='/351935695004',
          name+' floating WhatsApp keeps the local Marvão number');
        check(message.includes('Marvão Explorer Tour')&&
          message.includes(formattedDate)&&message.includes(peopleLabel)&&
          message.includes(languageLabel),
          name+' floating WhatsApp carries current localized route, date, party and guide language');
        check(!message.includes('Private Browser Name')&&
          !message.includes('Private Browser Notes')&&
          !message.includes('2000-01-01'),
          name+' floating WhatsApp excludes private fields and outdated dates');
        if(name.includes('-pt-')){
          check(['Passeio:','Data preferida:','Pessoas:','Idioma do guia:'].every(x=>message.includes(x)),
            name+' floating WhatsApp keeps Portuguese field labels');
        }
        const toggle=page.locator('.nav-menu-toggle');
        if(await toggle.isVisible()){
          await toggle.click();
          const navUrl=await page.locator('#mobile-nav-sheet [data-mobile-nav-wa]').getAttribute('href');
          const mobileMessage=navUrl?new URL(navUrl).searchParams.get('text')||'':'';
          check(mobileMessage.includes('Marvão Explorer Tour')&&
            mobileMessage.includes(formattedDate)&&mobileMessage.includes(peopleLabel)&&
            mobileMessage.includes(languageLabel),
            name+' mobile menu WhatsApp recomputes localized Marvão tour choices');
          check(!mobileMessage.includes('Private Browser Name')&&
            !mobileMessage.includes('Private Browser Notes'),
            name+' mobile menu WhatsApp excludes personal details');
          await page.keyboard.press('Escape');
        }
      }
      // Browser regression: a WhatsApp link created on load must reflect the
      // latest tour and party selections when the customer opens the menu.
      // Values are changed in local DOM only; no availability/booking/API call.
      if(name==='budapest-en-mobile'){
        const oldUrl=await page.locator('#mobile-nav-sheet [data-mobile-nav-wa]').getAttribute('href');
        await page.evaluate(()=>{
          const form=document.querySelector('#availability-form');
          const experience=form.querySelector('[name="experience"]');
          const riders=form.querySelector('[name="adults"]');
          // The blocked external catalog can leave controls disabled or without
          // their remote options. Simulate an enabled, confirmed local selector,
          // without dispatching events or contacting the provider.
          if(![...experience.options].some(opt=>opt.value==='exp_bud_margaret'))
            experience.add(new Option('Margaret Island by EZRaider','exp_bud_margaret'));
          if(![...riders.options].some(opt=>opt.value==='4'))
            riders.add(new Option('4','4'));
          experience.disabled=false;
          riders.disabled=false;
          experience.value='exp_bud_margaret';
          riders.value='4';
        });
        await page.locator('.nav-menu-toggle').click();
        const freshUrl=await page.locator('#mobile-nav-sheet [data-mobile-nav-wa]').getAttribute('href');
        const message=freshUrl?new URL(freshUrl).searchParams.get('text')||'':'';
        check(freshUrl!==oldUrl&&freshUrl?.startsWith('https://wa.me/36300993099?text='),
          name+' WhatsApp menu URL refreshes after local tour/party change');
        check(message.includes('Margaret')&&message.includes('Independent riders: 4'),
          name+' WhatsApp message includes current selected tour and four riders (actual: '+message.slice(0,230)+')');
        await page.keyboard.press('Escape');
      }
      // Previously decided guests may leave the reopened privacy drawer
      // without converting "close" into analytics acceptance or refusal.
      // Check all supported destinations/locales with real keyboard behavior.
      const consentCopies={
        'home-mobile':'Close without changes',
        'marvao-pt-mobile':'Fechar sem alterações',
        'marvao-he-mobile':'סגירה ללא שינוי',
        'budapest-hu-narrow':'Bezárás módosítás nélkül'
      };
      if(consentCopies[name]){
        const prefix=name==='marvao-pt-mobile'?'/pt':name==='marvao-he-mobile'?'/he':name==='budapest-hu-narrow'?'/hu':'';
        const gtmScripts=page.locator('script[data-voy-gtm]');
        check(await gtmScripts.count()===0,
          name+' Google Tag Manager is not loaded without analytics opt-in');
        const essential=page.locator('[data-consent-essential]');
        if(await essential.isVisible()){
          check(await essential.getAttribute('aria-pressed')===null&&
            await page.locator('[data-consent-analytics]').getAttribute('aria-pressed')===null,
            name+' first-time cookie choice remains unselected');
          await essential.click();
        }
        const opener=page.locator('footer [data-cookie-settings]').first();
        await opener.click();
        const bar=page.locator('.consent-banner');
        const privacyLinks=bar.locator('.consent-policy-links a');
        check(!(await bar.innerText()).includes('Google Tag Manager'),
          name+' compact consent keeps technical GTM details on cookie policy page');
        check(await privacyLinks.count()===2 &&
          await privacyLinks.nth(0).getAttribute('href')===prefix+'/legal/privacy/' &&
          await privacyLinks.nth(1).getAttribute('href')===prefix+'/legal/cookies/',
          name+' privacy and cookie notices linked in the correct language');
        const close=bar.locator('[data-consent-dismiss]');
        check(await bar.isVisible()&&await close.isVisible()&&
          (await close.innerText()).trim()===consentCopies[name],
          name+' reopened cookie choices offer localized close without changes');
        const saved=await page.evaluate(()=>localStorage.getItem('voy_consent_v1'));
        check(Boolean(saved),name+' original explicit essential consent is recorded');
        check(await bar.locator('[data-consent-essential]').getAttribute('aria-pressed')==='true'&&
          await bar.locator('[data-consent-analytics]').getAttribute('aria-pressed')==='false',
          name+' reopened dialog marks the saved essential choice, not analytics');
        check(await bar.locator('[data-consent-essential]').evaluate(el=>
          getComputedStyle(el).boxShadow!=='none'),
          name+' saved privacy choice is visibly distinguished');
        await close.click();
        check(await bar.isHidden(),name+' close button hides reopened preferences');
        check(await page.evaluate(()=>localStorage.getItem('voy_consent_v1'))===saved,
          name+' closing does not change original analytics consent');
        check(await opener.evaluate(el=>document.activeElement===el),
          name+' close restores keyboard focus to preferences opener');
        await opener.click();
        check(await bar.isVisible(),name+' footer reopens preferences after close');
        await page.keyboard.press('Escape');
        check(await bar.isHidden(),name+' Escape closes reopened preferences');
        check(await opener.evaluate(el=>document.activeElement===el),
          name+' Escape restores focus to preferences opener');
        check(await page.evaluate(()=>localStorage.getItem('voy_consent_v1'))===saved,
          name+' Escape preserves existing consent without analytics writes');
        // In the isolated local build every third-party API is blocked. Test
        // both saved decisions without creating any real tracking requests.
        await opener.click();
        await bar.locator('[data-consent-analytics]').click();
        check(await gtmScripts.count()===1&&
          (await gtmScripts.first().getAttribute('src'))==='https://www.googletagmanager.com/gtm.js?id=GTM-WKL2JNNX',
          name+' analytics opt-in loads the correct GTM container exactly once');
        check(await page.evaluate(()=>window.dataLayer?.some(x=>x?.event==='gtm.js')),
          name+' GTM bootstrap registers standard gtm.js event');
        check(await page.evaluate(()=>window.dataLayer?.some(x=>
          x?.[0]==='consent'&&x?.[1]==='default'&&
          x?.[2]?.analytics_storage==='granted'&&x?.[2]?.ad_storage==='denied')),
          name+' analytics opt-in grants only analytics storage and denies ads');
        const analyticsRecord=await page.evaluate(()=>localStorage.getItem('voy_consent_v1'));
        check(Boolean(analyticsRecord)&&JSON.parse(analyticsRecord).analytics===true,
          name+' explicit local analytics preference is stored when chosen');
        await opener.click();
        check(await bar.locator('[data-consent-analytics]').getAttribute('aria-pressed')==='true'&&
          await bar.locator('[data-consent-essential]').getAttribute('aria-pressed')==='false',
          name+' reopened dialog correctly marks saved analytics choice');
        await bar.locator('[data-consent-dismiss]').click();
        check(await page.evaluate(()=>localStorage.getItem('voy_consent_v1'))===analyticsRecord,
          name+' close preserves explicitly saved analytics decision unchanged');
        await opener.click();
        await bar.locator('[data-consent-essential]').click();
        check(await page.evaluate(()=>JSON.parse(localStorage.getItem('voy_consent_v1')).analytics)===false,
          name+' guest can revoke analytics and return to essential only');
        check(await gtmScripts.count()===1&&await page.evaluate(()=>
          window.dataLayer?.some(x=>x?.[0]==='consent'&&x?.[1]==='update'&&
            x?.[2]?.analytics_storage==='denied')),
          name+' revocation denies Google analytics without loading a second GTM container');
        if(name==='home-mobile'){
          await page.reload({waitUntil:'domcontentloaded'});
          check(await page.locator('script[data-voy-gtm]').count()===0,
            name+' persisted essential-only choice prevents GTM on next page load');
        }
      }
      if(name==='guide-pt-mobile'){
        const expected='/pt/portugal/';
        check(await page.locator('.ez-context-toolbar [data-ez-context="back"]').getAttribute('href')===expected,'PT Marvão guide back returns to PT branch');
        check(await page.locator('.ez-destination-chooser [data-ez-destination-card="marvao"] .tour-choice-actions a').getAttribute('href')==='/pt/portugal/','PT Marvão destination card opens localized local route information');
        await page.locator('.nav-menu-toggle').click();
        const sheet=page.locator('#mobile-nav-sheet');
        check(await sheet.locator('[data-mobile-language-row] [data-ez-language]').count()===5,'PT guide mobile offers five language links including Spanish');
        check(await sheet.locator('[data-ez-context="back"]').getAttribute('href')===expected,'PT guide mobile back returns locally');
        check((await sheet.locator('[data-mobile-nav-wa]').getAttribute('href')||'').startsWith('https://wa.me/351935695004'),'PT guide mobile WhatsApp uses Portugal');
        const heHref=await sheet.locator('[data-ez-language][hreflang="he"]').getAttribute('href');
        check(heHref?.includes('from=marvao-pt')&&heHref?.includes('return_to=%2Fpt%2Fportugal%2F'),'PT mobile language switch retains source + exact return');
        await sheet.locator('[data-ez-language][hreflang="he"]').click();
        await page.waitForURL(url=>url.pathname==='/he/ezraider/',{timeout:10000});
        check(await page.locator('.ez-context-toolbar [data-ez-context="back"]').getAttribute('href')===expected,'Switching PT to HE retains original PT return page');
      }
      if(name==='guide-he-mobile'){
        const original='/he/budapest/tours/buda-castle-ezraider-tour/';
        check(await page.locator('.ez-context-toolbar [data-ez-context="back"]').getAttribute('href')===original,'HE tour guide desktop back retains exact tour page');
        await page.locator('.nav-menu-toggle').click();
        check(await page.locator('#mobile-nav-sheet [data-ez-context="back"]').getAttribute('href')===original,'HE tour guide mobile back retains exact tour page');
        check(await page.locator('#mobile-nav-sheet [data-ez-context="booking"]').getAttribute('href')==='/he/budapest/#booking','HE mobile booking stays in Budapest');
      }
      // Page-specific commercial enquiry briefs must survive JavaScript startup.
      const authoredB2B={
        'budapest-en-groups-mobile':'group EZRaider experience',
        'budapest-en-corporate-desktop':'corporate/team event',
        'budapest-en-private-mobile':'question about a private EZRaider tour'
      };
      const sourceLocale=name.startsWith('budapest-he-')?'עמוד':
        name.startsWith('budapest-hu-')?'Oldal':'Page';
      const isB2BPage=/^\/(?:he\/|hu\/)?budapest\/(?:group-tours|corporate-events|private-tours)\/$/.test(new URL(path,base).pathname);
      if(authoredB2B[name]||isB2BPage){
        // Earlier route-guide checks may have navigated away from the tour.
        // Inspect the original enquiry page rather than the guide's DOM.
        if(new URL(page.url()).pathname!==new URL(path,base).pathname)
          await page.goto(base+path,{waitUntil:'domcontentloaded'});
        // Initialization can finish after DOMContentLoaded when a blocked
        // optional external request resolves. Wait for the transformed link,
        // not just the original static HTML anchor.
        const sourcePath=new URL(path,base).pathname;
        try{
          await page.waitForFunction(({sourcePath,sourceLocale})=>{
            const href=document.querySelector('a[data-wa]')?.getAttribute('href');
            if(!href)return false;
            try{
              const msg=new URL(href).searchParams.get('text')||'';
              return msg.split('\n').includes(sourceLocale+': '+sourcePath);
            }catch{return false;}
          },{sourcePath,sourceLocale},{timeout:9000});
        }catch{/* Assert the exact failure below, with a concise diagnostic. */}
        const href=await page.locator('a[data-wa]').first().getAttribute('href');
        const url=new URL(href);
        const msg=url.searchParams.get('text')||'';
        check(url.hostname==='wa.me'&&url.pathname==='/36300993099'&&
          msg.length>80&&(!authoredB2B[name]||msg.includes(authoredB2B[name])),
          name+' page-authored B2B WhatsApp brief survives JS');
        const sourceLines=msg.split('\n').filter(line=>line===sourceLocale+': '+new URL(path,base).pathname);
        check(sourceLines.length===1,
          name+' WhatsApp includes exact public origin path once without query or booking identifiers (found '+sourceLines.length+'; tail: '+msg.slice(-170)+')');
        check(!msg.includes('I’d like to check a Budapest tour'),
          name+' does not degrade its detailed enquiry to a generic greeting');
      }
    }catch(e){failures++;results.push('FAIL: '+name+' interaction error '+(e.stack||String(e)).slice(0,900));}
    finally{await page.close();}
  }

  // Work #709 could inspect public 404 only at desktop width. Render the real
  // built 404 markup through a TEST-SERVER fallback at 1363/390/320px. The
  // simulated 404 status is NOT evidence of any Vercel edge HTTP behavior.
  const missingPath='/qa-not-found-visual-20261030/';
  const recoveries=[
    '/budapest/','/portugal/','/manage/','mailto:support@voy-pro.com'
  ];
  for(const [size,viewport] of [
    ['desktop',{width:1363,height:936}],
    ['mobile',{width:390,height:844}],
    ['narrow',{width:320,height:700}]
  ]){
    const name='404-recovery-'+size;
    const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce'});
    const pageErrors=[];
    page.on('pageerror',error=>pageErrors.push(error.message));
    // Keep the entire synthetic browser fixture offline and avoid suppliers,
    // analytics, WhatsApp and real website traffic.
    await page.route('**/*',route=>{
      try{return new URL(route.request().url()).origin===base
        ?route.continue():route.abort();}
      catch{return route.abort();}
    });
    try{
      const response=await page.goto(base+missingPath,{waitUntil:'domcontentloaded',timeout:20000});
      check(response?.status()===404,name+' local fixture responds HTTP 404 (NOT live edge proof)');
      await page.waitForTimeout(250);
      await page.evaluate(()=>document.querySelector('[data-consent-essential]')?.click());
      const info=await page.evaluate(()=>{
        const main=document.querySelector('main#main-content.error-page');
        return {
          hasHeading:Boolean(main?.querySelector('h1')?.textContent?.includes('That page')),
          robots:document.querySelector('meta[name="robots"]')?.getAttribute('content'),
          skip:Boolean(document.querySelector('a.skip-link[href="#main-content"]')),
          overflow:document.documentElement.scrollWidth-window.innerWidth
        };
      });
      check(info.hasHeading,name+' built 404 contains visible recovery heading and main landmark');
      check(info.robots==='noindex,nofollow',name+' built 404 remains noindex,nofollow');
      check(info.skip,name+' keyboard skip link points to recovery main');
      check(info.overflow<=2,name+' no horizontal overflow at '+viewport.width+'px ('+info.overflow+'px)');
      for(const href of recoveries){
        const link=page.locator('main.error-page a[href="'+href+'"]');
        check(await link.count()===1,name+' exactly one recovery link '+href);
        if(await link.count()!==1)continue;
        await link.scrollIntoViewIfNeeded();
        const value=await link.evaluate(a=>{
          // Inline mailto links can wrap into two text fragments at 320px.
          // A getBoundingClientRect() union midpoint can land on the empty
          // whitespace between lines, falsely reporting a blocked hit target.
          // Assert EVERY actual painted/clickable fragment instead.
          const fragments=[...a.getClientRects()].filter(r=>r.width>0&&r.height>0);
          const samples=fragments.map(rect=>{
            const x=(rect.left+rect.right)/2,y=(rect.top+rect.bottom)/2;
            const top=document.elementFromPoint(x,y);
            return {
              insideViewport:x>=0&&x<=window.innerWidth&&y>=0&&y<=window.innerHeight,
              hittable:Boolean(top&&(top===a||a.contains(top))),
              top:top?.tagName||'none'
            };
          });
          return {
            visible:samples.length>0,
            insideViewport:samples.length>0&&samples.every(s=>s.insideViewport),
            hittable:samples.length>0&&samples.every(s=>s.hittable),
            fragmentCount:samples.length,
            samples
          };
        });
        check(value.visible&&value.insideViewport&&value.hittable,
          name+' recovery '+href+' stays visible and hit-testable (fragments='+
          value.fragmentCount+', observations='+JSON.stringify(value.samples)+')');
      }
      check(pageErrors.length===0,name+' has no uncaught JavaScript errors');
      await page.screenshot({path:join(out,name+'.png'),fullPage:true});
      results.push('SCREENSHOT: '+name+'.png | '+viewport.width+'x'+viewport.height+' | local built 404 fixture');
    }catch(error){
      failures++;results.push('FAIL: '+name+' visual fixture '+String(error).slice(0,900));
    }finally{await page.close();}
  }


  // Owner-approved global pages: deterministic, local-only visual and policy QA.
  // Cover all five locales on mobile and desktop, rather than relying on the
  // historical 50-page sample that predates these 15 additional URLs.
  for(const lang of ['en','he','hu','es','pt']){
    for(const slug of ['about','accessibility-safety','contact']){
      const path='/'+(lang==='en'?'':lang+'/')+slug+'/';
      for(const width of [390,1365]){
        const page=await browser.newPage({viewport:{width,height:width===390?844:900},
          deviceScaleFactor:1});
        await page.route('**/*',route=>{
          try{return new URL(route.request().url()).origin===base
            ?route.continue():route.abort();}
          catch{return route.abort();}
        });
        try{
          const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:20000});
          check(response?.status()===200,'global '+lang+' '+slug+' '+width+' HTTP 200');
          const info=await page.evaluate(()=>({
            lang:document.documentElement.lang,
            dir:document.documentElement.dir,
            h1:document.querySelectorAll('main h1').length,
            width:document.documentElement.scrollWidth,
            viewport:window.innerWidth,
            nav:document.querySelector('.vp-info-nav')?.querySelectorAll('a').length,
            languages:document.querySelectorAll('header .language-picker a').length,
            main:!!document.querySelector('#main-content'),
            safety:document.body.textContent.toLowerCase().includes('12'),
            faq:document.querySelectorAll('#faq details').length,
            buy:!!document.querySelector('#buy-ezraider a[href^="mailto:"]')
          }));
          check(info.lang===lang&&info.h1===1&&info.main,
            'global '+lang+' '+slug+' semantic structure');
          check(info.width<=info.viewport+2,
            'global '+lang+' '+slug+' '+width+' no horizontal overflow');
          check(info.languages===5&&info.nav===3,
            'global '+lang+' '+slug+' locale and section navigation');
          if(lang==='he')check(info.dir==='rtl','global Hebrew RTL');
          if(slug==='accessibility-safety')
            check(info.safety,'global '+lang+' 12-rider safety rule visible');
          if(slug==='contact')
            check(info.faq===10&&info.buy,'global '+lang+' FAQ and inquiry only');
          if(lang==='en'&&width===390)
            await page.screenshot({path:join(out,'global-'+slug+'-mobile.png'),
              fullPage:true,animations:'disabled'});
        }catch(error){
          failures++;results.push('FAIL: global '+lang+' '+slug+' '+width+' '+
            String(error).slice(0,350));
        }finally{await page.close();}
      }
    }
  }

  // The same built 404 must retain established destination language on
  // locale-prefixed missing paths; the local fixture is not Vercel edge proof.
  for(const cfg of [
    {code:'he',heading:'העמוד לא נמצא.',budapest:'/he/budapest/',portugal:'/he/portugal/',manage:'/manage/?lang=he',dir:'rtl'},
    {code:'hu',heading:'Ez az oldal nem található.',budapest:'/hu/budapest/',portugal:'/portugal/',manage:'/manage/?lang=hu',dir:'ltr'},
    {code:'pt',heading:'Esta página não existe.',budapest:'/budapest/',portugal:'/pt/portugal/',manage:'/manage/?lang=pt',dir:'ltr'},
    {code:'es',heading:'Esta página no existe.',budapest:'/es/budapest/',portugal:'/portugal/',manage:'/manage/',dir:'ltr'}
  ]){
    const name='404-locale-'+cfg.code;
    const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1,reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      try{return new URL(route.request().url()).origin===base
        ?route.continue():route.abort();}
      catch{return route.abort();}
    });
    try{
      const response=await page.goto(base+'/'+cfg.code+'/qa-not-found-visual-20261030/',
        {waitUntil:'domcontentloaded',timeout:20000});
      check(response?.status()===404,name+' local fixture responds simulated HTTP 404');
      const state=await page.evaluate(()=>{
        const href=key=>document.querySelector('[data-404-'+key+']')?.getAttribute('href');
        return {
          lang:document.documentElement.lang,
          dir:document.documentElement.dir||'ltr',
          heading:document.querySelector('main.error-page h1')?.textContent,
          robots:document.querySelector('meta[name="robots"]')?.getAttribute('content'),
          links:{budapest:href('budapest'),portugal:href('portugal'),manage:href('manage'),
            support:href('support')},
          skip:document.querySelector('[data-404-skip]')?.getAttribute('href'),
          overflow:document.documentElement.scrollWidth-window.innerWidth
        };
      });
      check(state.lang===cfg.code,name+' locale recognized');
      check(state.dir===cfg.dir,name+' direction preserves Hebrew RTL');
      check(state.heading===cfg.heading,name+' localized visible recovery heading');
      check(state.robots==='noindex,nofollow',name+' recovery is not indexed');
      check(state.links.budapest===cfg.budapest,name+' Budapest locale destination');
      check(state.links.portugal===cfg.portugal,name+' Marvão locale destination');
      check(state.links.manage===cfg.manage,name+' secure Manage help locale');
      check(state.links.support==='mailto:support@voy-pro.com',name+' central support unchanged');
      check(state.skip==='#main-content',name+' main-content skip preserved');
      check(state.overflow<=2,name+' no horizontal overflow at 390px');
      for(const key of ['budapest','portugal','manage','support']){
        const element=page.locator('[data-404-'+key+']');
        await element.scrollIntoViewIfNeeded();
        const visible=await element.evaluate(el=>{
          const rects=[...el.getClientRects()].filter(rect=>rect.width>0&&rect.height>0);
          return rects.length>0&&rects.every(rect=>{
            const x=(rect.left+rect.right)/2,y=(rect.top+rect.bottom)/2;
            const top=document.elementFromPoint(x,y);
            return x>=0&&x<=innerWidth&&y>=0&&y<=innerHeight&&
              Boolean(top&&(top===el||el.contains(top)));
          });
        });
        check(visible,name+' '+key+' link remains hit-testable');
      }
      check(errors.length===0,name+' no uncaught browser errors');
      await page.screenshot({path:join(out,name+'.png'),fullPage:true});
      results.push('SCREENSHOT: '+name+'.png | 390x844 | local built localized 404 fixture');
    }catch(error){
      failures++;results.push('FAIL: '+name+' visual fixture '+String(error).slice(0,900));
    }finally{await page.close();}
  }

  // Budapest review-ribbon desktop regression: older builds could render
  // the complete approved reviews but appear motionless on large screens.
  // Verify actual animation frames and explicit Pause/Resume in normal motion,
  // plus the accessibility no-autoplay contract under reduced motion.
  // Each locale is rendered from its own built page: no public network or FBM.
  for(const [lang,path] of [
    ['en','/budapest/'],
    ['he','/he/budapest/'],
    ['hu','/hu/budapest/']
  ]){
    const name='budapest-desktop-review-motion-'+lang;
    const page=await browser.newPage({
      viewport:{width:1365,height:900},deviceScaleFactor:1,
      reducedMotion:'no-preference'
    });
    const errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.route('**/*',route=>{
      try{return new URL(route.request().url()).origin===base
        ?route.continue():route.abort();}
      catch{return route.abort();}
    });
    try{
      const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:20000});
      check(response?.status()===200,name+' local Budapest page available');
      const ribbon=page.locator('[data-vp-reviews-root]');
      await ribbon.waitFor({state:'visible',timeout:8000});
      check(await ribbon.locator('.vp-review-card').count()===60,
        name+' all 20 approved reviews in three continuous groups');
      const viewport=ribbon.locator('[data-vp-reviews-viewport]');
      const pause=ribbon.locator('[data-vp-reviews-pause]');
      const state=()=>viewport.evaluate(el=>({
        left:el.scrollLeft,paused:el.closest('[data-vp-reviews-root]')?.classList.contains('is-paused'),
        width:el.scrollWidth,client:el.clientWidth,visibility:document.visibilityState
      }));
      const initial=await state();
      check(initial.width>initial.client*2&&initial.visibility==='visible',
        name+' wide desktop track can scroll in visible tab');
      await page.waitForTimeout(800);
      const moving=await state();
      check(moving.left-initial.left>=12&&!moving.paused,
        name+' desktop ticker actually advances automatically without user input');
      // Exercise the rendered button rather than mutating the class directly.
      await pause.click();
      const halted=await state();
      await page.waitForTimeout(320);
      const afterPause=await state();
      check(halted.paused&&Math.abs(afterPause.left-halted.left)<=2,
        name+' Pause stops desktop ribbon without drifting');
      await pause.click();
      const resumed=await state();
      await page.waitForTimeout(640);
      const afterResume=await state();
      check(!afterResume.paused&&afterResume.left-resumed.left>=10,
        name+' Resume restarts visible motion without hover/focus deadlock');
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.waitForTimeout(100);
      const reduced=await state();
      await page.waitForTimeout(320);
      const reducedAfter=await state();
      check(reduced.paused&&Math.abs(reducedAfter.left-reduced.left)<=2,
        name+' OS reduced-motion preference stops automatic movement');
      check(await pause.isVisible(),name+' reduced-motion still offers a visible manual control');
      // Until the next curated media batch, keep only the six original photos.
      check(await page.locator('.photo-gallery-owned').count()===0,
        name+' temporary owner photo cards absent');
      check(await page.locator('.photo-gallery-grid .photo-tile').count()===6,
        name+' six original Budapest gallery photos preserved');
      const gallerySources=await page.locator('.photo-gallery-grid .photo-tile img')
        .evaluateAll(nodes=>nodes.map(node=>node.getAttribute('src')));
      check(gallerySources.length===6&&gallerySources.every(src=>
        /^\/assets\/images\/budapest\/img\d+\.jpg$/.test(src)),
        name+' original Budapest images remain same-origin');
      check(errors.length===0,name+' no browser script errors');
      await page.screenshot({path:join(out,name+'.png'),fullPage:false});
      results.push('SCREENSHOT: '+name+'.png | 1365x900 | normal motion then OS reduced motion');
    }catch(error){
      failures++;results.push('FAIL: '+name+' desktop motion '+String(error).slice(0,850));
    }finally{await page.close();}
  }

  // #712 — real local Chromium rendering of a tokenless Manage landing.
  // Booking data is never accessed. This checks the safe fallback rather
  // than adding a speculative public-booking lookup to the website.
  for(const [lang,path,expected] of [
    ['en','/manage/','Booking details cannot be opened from this link.'],
    ['he','/manage/?lang=he','לא ניתן לפתוח את פרטי ההזמנה מהקישור הזה.'],
    ['hu','/manage/?lang=hu','Ebből a linkből nem nyithatók meg a foglalási adatok.'],
    ['pt','/manage/?lang=pt','Não é possível abrir os detalhes da reserva a partir deste link.']
  ]){
    const name='manage-tokenless-'+lang;
    const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      try{
        if(new URL(route.request().url()).origin===base)return route.continue();
      }catch{}
      return route.abort();
    });
    try{
      const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:20000});
      check(response?.status()===200,name+' existing public landing HTTP 200');
      await page.waitForFunction(()=>document.getElementById('manage-box')?.textContent?.includes('support@voy-pro.com'),null,{timeout:5000});
      const state=await page.evaluate(()=>{
        const box=document.getElementById('manage-box');
        return {
          text:box?.textContent||'',
          support:box?.querySelector('a[href="mailto:support@voy-pro.com"]')?.getAttribute('href'),
          inputs:box?.querySelectorAll('input,form,button').length||0,
          lang:document.documentElement.lang,
          dir:document.documentElement.dir||'ltr',
          overflow:document.documentElement.scrollWidth-window.innerWidth
        };
      });
      check(state.lang===lang,name+' locale matches requested language');
      if(lang==='pt')check(await page.locator('[data-manage-home]').getAttribute('href')==='/',name+' global brand link remains network homepage');
      check(state.text.includes(expected),name+' explains private Manage link or support');
      check(state.support==='mailto:support@voy-pro.com',name+' support email is clickable');
      check(state.inputs===0,name+' does not offer an unauthenticated lookup form');
      if(lang==='pt'){check(await page.locator('footer a[href="/manage/?lang=pt"]').count()===1,name+' local service navigation points to Portuguese help');check(await page.locator('footer a[href="/pt/portugal/"]').count()>=1,name+' Marvão Portuguese link remains reachable in footer');}
      check(state.overflow<=2,name+' no horizontal overflow at 390px');
      check(state.dir===(lang==='he'?'rtl':'ltr'),name+' local direction is preserved');
      check(errors.length===0,name+' no uncaught browser JavaScript errors');
      await page.screenshot({path:join(out,name+'.png'),fullPage:true});
      results.push('SCREENSHOT: '+name+'.png | 390x844 | local built no-token Manage landing');
    }catch(error){
      failures++;results.push('FAIL: '+name+' browser recovery '+String(error).slice(0,900));
    }finally{await page.close();}
  }


  // Media rollback: original Marvão partner gallery and booking CTAs remain.
  for(const [lang,path,viewport] of [
    ['en','/portugal/',{width:1365,height:900}],
    ['pt','/pt/portugal/',{width:390,height:844}],
    ['he','/he/portugal/',{width:320,height:700}]
  ]){
    const name='marvao-media-rollback-'+lang;
    const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.route('**/*',route=>{
      try{return new URL(route.request().url()).origin===base
        ?route.continue():route.abort();}
      catch{return route.abort();}
    });
    try{
      const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:20000});
      check(response?.status()===200,name+' page HTTP 200');
      check(await page.locator('.portugal-gallery-grid figure').count()===4,
        name+' original four partner photos retained');
      check(await page.locator('.portugal-owner-photo').count()===0,
        name+' temporary owner-photo features removed');
      check(await page.locator('.portugal-owner-video').count()===0&&
        await page.locator('.portugal-hero-video-link').count()===0,
        name+' former video and video CTA removed');
      check(await page.locator('.portugal-hero .hero-actions a[href="#tours"]').count()===1&&
        await page.locator('.portugal-hero .hero-actions a[href="#request"]').count()===1,
        name+' tour and availability CTAs preserved');
      check(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)<=2,
        name+' no horizontal overflow');
      check(errors.length===0,name+' no page errors');
    }catch(error){
      failures++;results.push('FAIL: '+name+' '+String(error).slice(0,700));
    }finally{await page.close();}
  }


  // Spanish/English booking parity: one source-owned FBM client and matching
  // forms, no independent ES writer. No real checkout is ever exercised by QA.
  // The ES dual-feature flags remain disabled in the checked-in runtime.
  const spanishParityRoutes=[
    '','tours/buda-castle-ezraider-tour/','tours/margaret-island-ezraider-tour/',
    'tours/buda-margaret-extended-tour/','tours/heroes-square-city-ezraider-tour/',
    'tours/citadella-advanced-ezraider-tour/','private-tours/','with-kids/','group-tours/',
    'corporate-events/','first-day/','where-to-stay/','unique-things-to-do/',
    'buda-castle-without-walking/'
  ];
  const sameOrigin=async page=>page.route('**/*',r=>{
    try{return new URL(r.request().url()).origin===base?r.continue():r.abort();}
    catch{return r.abort();}
  });
  const pageFacts=page=>page.evaluate(()=>{
    const main=document.querySelector('main');
    const imgs=[...main.querySelectorAll('img')].map(i=>(i.getAttribute('src')||'').replace('https://voy-pro.com',''))
      .filter(src=>src.startsWith('/assets/images/'));
    const hero=document.querySelector('.hero .hero-photo-frame img, .hero img');
    const h1=document.querySelector('.hero h1')?.getBoundingClientRect();
    const box=hero?.getBoundingClientRect();
    return {lang:document.documentElement.lang,imgs,sections:main.querySelectorAll(':scope > section').length,
      h2:main.querySelectorAll('h2').length,faq:main.querySelectorAll('details[data-faq]').length,
      heroLoaded:!!hero?.complete&&hero.naturalWidth>0,heroVisible:!!box&&box.width>150&&box.height>100,
      heroBeside:!!box&&!!h1&&(box.left>=h1.right-2||h1.left>=box.right-2),
      overflow:document.documentElement.scrollWidth-innerWidth,
      runtime:!!document.querySelector('script[src="/assets/site.js"]'),
      canonicalRuntime:!!window.VOYBookingIntelligence,
      canonicalEnabled:!!window.VOYBookingIntelligence?.bookingEnabled,
      bookingFormCount:document.querySelectorAll('#availability-form').length,
      bookingInputCount:document.querySelectorAll('#availability-form select,#availability-form input').length,
      reviewTickerCount:document.querySelectorAll('script[src="/assets/budapest-review-ticker.js?v=20261029r1"]').length,
      preview:document.querySelector('.voy-preview-ribbon')?.textContent||'',
      policyRows:document.querySelectorAll('#cancellation-weather li').length};
  });
  for(const [label,viewport] of [['375',{width:375,height:812}],['1440',{width:1440,height:900}]]){
    for(const route of spanishParityRoutes){
      const slug=(route||'home').replace(/\/$/,'').replace(/\//g,'-');
      const en=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce'});
      const es=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion:'reduce'});
      const errors=[];
      es.on('pageerror',e=>errors.push(String(e)));
      await sameOrigin(en);await sameOrigin(es);
      try{
        await en.goto(base+'/budapest/'+route,{waitUntil:'load',timeout:20000});
        const response=await es.goto(base+'/es/budapest/'+route,{waitUntil:'load',timeout:20000});
        check(response?.status()===200,'es-parity '+label+' '+slug+' route 200');
        for(const p of [en,es])await p.evaluate(()=>Promise.all([...document.images].map(i=>{
          i.loading='eager';return i.complete?0:new Promise(r=>{i.onload=i.onerror=r;setTimeout(r,4000);});})));
        const e=await pageFacts(en), s=await pageFacts(es);
        const missing=e.imgs.filter(src=>!s.imgs.includes(src));
        check(s.lang==='es'&&s.preview.includes('No se aceptan reservas reales')&&s.policyRows===4,
          'es-parity '+label+' '+slug+' Spanish identity, preview notice and approved policy');
        check(missing.length===0,'es-parity '+label+' '+slug+' same photography as English'+
          (missing.length?' (missing '+missing.join(', ')+')':''));
        check(s.sections>=e.sections-2&&s.h2>=e.h2-2&&s.faq===e.faq,
          'es-parity '+label+' '+slug+' section/heading/FAQ structure matches English ('+
          s.sections+'/'+e.sections+' sections, '+s.h2+'/'+e.h2+' h2, '+s.faq+'/'+e.faq+' FAQ)');
        check(s.heroLoaded&&s.heroVisible,'es-parity '+label+' '+slug+' hero photo loaded and visible');
        if(label==='1440')check(s.heroBeside===e.heroBeside,'es-parity 1440 '+slug+' desktop hero layout matches English');
        check(s.overflow<=2&&s.runtime&&s.canonicalRuntime&&!s.canonicalEnabled&&
          s.bookingFormCount===e.bookingFormCount&&
          s.bookingInputCount===e.bookingInputCount&&s.reviewTickerCount===1&&errors.length===0,
          'es-parity '+label+' '+slug+' canonical UI, Spanish cutover disabled, no overflow/page errors');
        await en.evaluate(()=>window.scrollTo(0,0));await es.evaluate(()=>window.scrollTo(0,0));
        await en.screenshot({path:join(out,'es-pair-'+label+'-'+slug+'-en.png'),fullPage:false,animations:'disabled'});
        await es.screenshot({path:join(out,'es-pair-'+label+'-'+slug+'-es.png'),fullPage:false,animations:'disabled'});
        results.push('SCREENSHOT: es-pair-'+label+'-'+slug+'-{en,es}.png | '+viewport.width+'x'+viewport.height+' | EN/ES first screen');
      }catch(error){
        failures++;results.push('FAIL: es-parity '+label+' '+slug+' '+String(error).slice(0,500));
      }finally{await en.close();await es.close();}
    }
  }
  // Synthetic flag matrix: one ES flag is insufficient, and the normal
  // bookingEnabled switch alone must never reach the public FBM API.
  for(const [name,esFlags] of [
    ['es-flag-only',{esBookingEnabled:true,esBookingLocaleCertified:false}],
    ['es-certified-only',{esBookingEnabled:false,esBookingLocaleCertified:true}]
  ]){
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const attempted=[];
    page.on('request',request=>{
      if(request.url().includes('synthetic.invalid/api/v1'))attempted.push(request.url());
    });
    await sameOrigin(page);
    await page.route('**/assets/runtime-config.js',route=>route.fulfill({
      status:200,contentType:'application/javascript',
      body:'window.VOY_RUNTIME_CONFIG='+JSON.stringify({
        bookingEnabled:true,apiRoot:'https://synthetic.invalid/api/v1',clientKey:'test-only-no-writes',...esFlags
      })+';'
    }));
    try{
      const response=await page.goto(base+'/es/budapest/tours/buda-castle-ezraider-tour/',{waitUntil:'load',timeout:20000});
      const state=await page.evaluate(()=>({
        disabled:!!document.querySelector('#availability-form select[name="experience"]:disabled')&&
          !!document.querySelector('#availability-form button[type="submit"]:disabled'),
        siteJs:!!document.querySelector('script[src="/assets/site.js"]'),
        present:!!window.VOYBookingIntelligence,
        enabled:!!window.VOYBookingIntelligence?.bookingEnabled
      }));
      check(response?.status()===200&&state.siteJs&&state.present&&!state.enabled&&state.disabled&&attempted.length===0,
        'es-booking-guard '+name+' prevents canonical FBM API calls and checkout');
    }catch(error){failures++;results.push('FAIL: es-booking-guard '+name+' '+String(error).slice(0,500));}
    finally{await page.close();}
  }

  // Both flags on must enable the SAME site.js adapter. This uses a fake
  // isolated HTTPS API that returns 503, never real availability or payment.
  {
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const synthetic=[];
    await sameOrigin(page);
    await page.route('https://synthetic.invalid/**',route=>{
      const req=route.request();synthetic.push({method:req.method(),path:new URL(req.url()).pathname});
      return route.fulfill({status:503,contentType:'application/json',body:'{"error":"synthetic_unavailable"}'});
    });
    await page.route('**/assets/runtime-config.js',route=>route.fulfill({
      status:200,contentType:'application/javascript',
      body:'window.VOY_RUNTIME_CONFIG='+JSON.stringify({
        bookingEnabled:true,esBookingEnabled:true,esBookingLocaleCertified:true,
        apiRoot:'https://synthetic.invalid/api/v1',clientKey:'synthetic-test-only'
      })+';'
    }));
    try{
      const response=await page.goto(base+'/es/budapest/tours/buda-castle-ezraider-tour/',{waitUntil:'load',timeout:20000});
      await page.waitForTimeout(350);
      const state=await page.evaluate(()=>({
        enabled:window.VOYBookingIntelligence?.bookingEnabled===true,
        form:document.querySelectorAll('#availability-form').length,
        independentForm:!!document.querySelector('.es-booking-module,.es-booking-form')
      }));
      check(response?.status()===200&&state.enabled&&state.form===1&&!state.independentForm&&
        synthetic.some(req=>req.method==='GET'&&req.path.endsWith('/experiences'))&&
        synthetic.every(req=>req.method==='GET'),
        'es-full-gates-only shares canonical FBM GET bootstrap (synthetic 503, zero writers)');
    }catch(error){failures++;results.push('FAIL: es-full-gates-only '+String(error).slice(0,500));}
    finally{await page.close();}
  }

  // No-JS Spanish mobile menu: opens, lists all four languages and the inquiry CTA.
  for(const width of [320,390]){
    const page=await browser.newPage({viewport:{width,height:812},deviceScaleFactor:1,reducedMotion:'reduce'});
    await sameOrigin(page);
    try{
      await page.goto(base+'/es/budapest/tours/buda-castle-ezraider-tour/',{waitUntil:'load',timeout:20000});
      const toggle=page.locator('.es-mobile-menu > summary');
      check(await toggle.isVisible(),'es-menu '+width+' toggle visible');
      await toggle.click();
      const menu=await page.evaluate(()=>{
        const card=document.querySelector('.es-mobile-menu[open] .mobile-nav-card');
        const r=card?.getBoundingClientRect();
        const langs=[...(card?.querySelectorAll('.mobile-language-row .lang-switch')||[])].map(a=>a.getAttribute('hreflang'));
        return {open:!!card,inView:!!r&&r.left>=0&&r.right<=innerWidth+1,langs,
          active:card?.querySelector('[aria-current="page"]')?.getAttribute('hreflang'),
          cta:!!card?.querySelector('a[href="#booking"]'),overflow:document.documentElement.scrollWidth-innerWidth};
      });
      check(menu.open&&menu.inView&&menu.overflow<=2,'es-menu '+width+' opens inside the viewport');
      check(menu.langs.join(',')==='en,hu,he,es'&&menu.active==='es'&&menu.cta,'es-menu '+width+' four languages and inquiry CTA');
      await page.screenshot({path:join(out,'es-menu-'+width+'.png'),fullPage:false});
      results.push('SCREENSHOT: es-menu-'+width+'.png | '+width+'x812 | Spanish no-JS mobile menu open');
    }catch(error){
      failures++;results.push('FAIL: es-menu '+width+' '+String(error).slice(0,500));
    }finally{await page.close();}
  }

  // RC839-01: the 320px header must never show a half-clipped Hebrew label
  // or a misleading partial fourth language; all four must remain reachable
  // in the existing mobile navigation menu.
  for(const [name,route] of [
    ['en','/budapest/'],['he','/he/budapest/'],['hu','/hu/budapest/']
  ]){
    const page=await browser.newPage({viewport:{width:320,height:812},
      deviceScaleFactor:1,reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.route('**/*',request=>{
      try{return new URL(request.request().url()).origin===base
        ?request.continue():request.abort();}
      catch{return request.abort();}
    });
    try{
      const response=await page.goto(base+route,{waitUntil:'load',timeout:20000});
      check(response?.status()===200,'rc839-01 '+name+' route HTTP 200');
      const hdr=await page.evaluate(()=>{
        const picker=document.querySelector('header .language-picker');
        const links=[...(picker?.querySelectorAll('.lang-switch')||[])];
        const active=links.filter(a=>a.getAttribute('aria-current')==='page');
        const visible=links.filter(a=>getComputedStyle(a).display!=='none');
        const item=active[0]?.getBoundingClientRect();
        const holder=picker?.getBoundingClientRect();
        return {total:links.length,visible:visible.length,active:active.length,
          activeFullyVisible:!!(item&&holder&&item.left>=holder.left-1&&
            item.right<=holder.right+1&&item.width>0),
          overflow:document.documentElement.scrollWidth-innerWidth};
      });
      check(hdr.total===4&&hdr.active===1&&hdr.visible===1&&hdr.activeFullyVisible,
        'rc839-01 '+name+' one unclipped active header language at 320px');
      check(hdr.overflow<=2,'rc839-01 '+name+' no horizontal page overflow');
      const trigger=page.locator('.nav-menu-toggle').first();
      check(await trigger.isVisible(),'rc839-01 '+name+' mobile navigation toggle available');
      await trigger.click();
      const menuCount=await page.locator('[data-mobile-language-row] .lang-switch').count();
      check(menuCount===4,'rc839-01 '+name+' all four languages accessible in mobile menu');
      check(errors.length===0,'rc839-01 '+name+' no browser exceptions');
    }catch(error){
      failures++;results.push('FAIL: rc839-01 '+name+' '+String(error).slice(0,550));
    }finally{await page.close();}
  }

  // Issue #826: the official Thule seat photos are first-party assets. On the four
  // EZRaider locales and the four Budapest family pages both photos must load from
  // /assets/images/thule/, decode and display at 320/390/1440 with zero requests to
  // any Thule host, no remote-photo opt-in control left, and no horizontal overflow.
  // The EZRaider video player (its own consent flow) must stay in place.
  const thulePages=[
    ['ezraider-en','/ezraider/'],['ezraider-he','/he/ezraider/'],
    ['ezraider-hu','/hu/ezraider/'],['ezraider-pt','/pt/ezraider/'],
    ['with-kids-en','/budapest/with-kids/'],['with-kids-he','/he/budapest/with-kids/'],
    ['with-kids-hu','/hu/budapest/with-kids/'],['with-kids-es','/es/budapest/with-kids/']
  ];
  const thuleSize={'yepp-2-maxi.webp':500,'yepp-junior.webp':560};
  for(const width of [320,390,1440]){
    for(const [slug,route] of thulePages){
      const page=await browser.newPage({viewport:{width,height:width===1440?900:812},
        deviceScaleFactor:1,reducedMotion:'reduce'});
      const thuleRequests=[],assetStatus={},errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('response',response=>{
        const match=response.url().match(/\/assets\/images\/thule\/([a-z0-9-]+\.webp)$/);
        if(match)assetStatus[match[1]]=response.status();
      });
      await page.route('**/*',request=>{
        try{
          const url=new URL(request.request().url());
          if(/(^|\.)thule\.com$/i.test(url.hostname))thuleRequests.push(url.href);
          return url.origin===base?request.continue():request.abort();
        }catch{return request.abort();}
      });
      try{
        const response=await page.goto(base+route,{waitUntil:'load',timeout:20000});
        check(response?.status()===200,'thule '+width+' '+slug+' route 200');
        const facts=await page.evaluate(async()=>{
          const photos=[];
          for(const img of document.querySelectorAll('img[src^="/assets/images/thule/"]')){
            img.scrollIntoView({block:'center'});
            if(!img.complete)await new Promise(done=>{
              img.addEventListener('load',done,{once:true});
              img.addEventListener('error',done,{once:true});setTimeout(done,8000);});
            let decoded=false;try{await img.decode();decoded=true;}catch{}
            const box=img.getBoundingClientRect(),style=getComputedStyle(img);
            photos.push({file:img.getAttribute('src').split('/').pop(),natural:img.naturalWidth,decoded,
              w:Math.round(box.width),h:Math.round(box.height),
              shown:style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)>0,
              alt:(img.getAttribute('alt')||'').trim().length>0,lazy:img.getAttribute('loading')==='lazy'});
          }
          return {photos,
            leftovers:document.querySelectorAll('img[data-thule-src],[data-thule-load],.thule-image-opt-in').length,
            remoteImages:[...document.images].filter(img=>/thule\.com/i.test(img.currentSrc||img.src)).length,
            video:document.querySelectorAll('[data-ez-video-player]').length,
            overflow:document.documentElement.scrollWidth-innerWidth};
        });
        const files=facts.photos.map(photo=>photo.file).sort().join(',');
        check(files==='yepp-2-maxi.webp,yepp-junior.webp',
          'thule '+width+' '+slug+' both first-party seat photos present ('+files+')');
        for(const photo of facts.photos)
          check(photo.natural===thuleSize[photo.file]&&photo.decoded&&photo.shown&&photo.w>=100&&
            photo.h>=100&&photo.alt&&photo.lazy&&assetStatus[photo.file]===200,
            'thule '+width+' '+slug+' '+photo.file+' HTTP '+assetStatus[photo.file]+', decoded '+
            photo.natural+'px, displayed '+photo.w+'x'+photo.h);
        check(thuleRequests.length===0&&facts.remoteImages===0,'thule '+width+' '+slug+
          ' zero Thule network requests'+(thuleRequests.length?' ('+thuleRequests.join(', ')+')':''));
        check(facts.leftovers===0,'thule '+width+' '+slug+' no remote-photo opt-in control left');
        if(slug.startsWith('ezraider'))
          check(facts.video===1,'thule '+width+' '+slug+' EZRaider video player still present');
        check(facts.overflow<=2&&errors.length===0,
          'thule '+width+' '+slug+' no horizontal overflow, no page errors');
        const grid=page.locator(slug.startsWith('ezraider')?'.ez-seat-grid':'.family-seat-grid').first();
        await grid.scrollIntoViewIfNeeded();
        await grid.screenshot({path:join(out,'thule-'+width+'-'+slug+'.png'),animations:'disabled'});
        results.push('SCREENSHOT: thule-'+width+'-'+slug+'.png | '+width+'px | Thule seat cards');
      }catch(error){
        failures++;results.push('FAIL: thule '+width+' '+slug+' '+String(error).slice(0,500));
      }finally{await page.close();}
    }
  }


  // Local-only catalog simulation: prove both visible rates and age copy before
  // any guest selects a quantity. No provider or public-site requests allowed.
  const fakeOrigin='https://booking-visual-fixture.invalid';
  for(const [lang,route,labels] of [
    ['en','/budapest/',['Independent riders age 16+','Children ages 3–15','Babies ages 1–2']],
    ['he','/he/budapest/',['רוכבים עצמאיים מגיל 16+','ילדים בגיל 3–15','תינוקות בגיל 1–2']],
    ['hu','/hu/budapest/',['Önálló vezetők 16 éves kortól','Gyermekek 3–15 éves korig','Kisgyermekek 1–2 éves korig']]
  ]){
    const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    await page.route('**/*',async routeRequest=>{
      const req=routeRequest.request(),u=new URL(req.url());
      if(u.origin===base&&u.pathname==='/assets/runtime-config.js'){
        return routeRequest.fulfill({status:200,contentType:'text/javascript',
          body:'window.VOY_RUNTIME_CONFIG={bookingEnabled:true,apiRoot:"'+fakeOrigin+'/api/v1",clientKey:"visual_fixture_only"};'});
      }
      if(u.origin===base)return routeRequest.continue();
      if(u.origin!==fakeOrigin||!u.pathname.startsWith('/api/v1/')||
         !['GET','OPTIONS'].includes(req.method()))return routeRequest.abort();
      const cors={'access-control-allow-origin':base,
        'access-control-allow-methods':'GET,OPTIONS',
        'access-control-allow-headers':'content-type,x-voy-client-key,x-voy-client'};
      if(req.method()==='OPTIONS')
        return routeRequest.fulfill({status:204,headers:cors,body:''});
      const endpoint=u.pathname.slice('/api/v1'.length);
      let value={ok:true};
      if(endpoint==='/destinations/budapest'){
        value={id:'budapest',booking_horizon_days:21,
          rider_policy:{standard_min_age:16,assessment_min_age:15,
            child_passenger_min_age:3,child_passenger_max_age:15,
            baby_passenger_min_age:1,baby_passenger_max_age:2},
          meeting_point:{address:'Budapest',maps_url:'https://maps.example.invalid/'}};
      }else if(endpoint==='/experiences'){
        value=[{id:'exp_visual_buda',slug:'buda-highlights',title:'Buda Highlights',
          bookingEnabled:true,priceFrom:70,passengerPrice:30,currency:'EUR',
          durationMinutes:120,guideLanguages:['en','he','hu'],
          privateAllowed:true,privateMinRiders:2,maxIndependentRiders:12}];
      }else if(endpoint==='/payments/capabilities')value={online_card:false};
      else if(endpoint==='/marketing/experiments')value={experiments:[]};
      return routeRequest.fulfill({status:200,headers:{...cors,'content-type':'application/json'},
        body:JSON.stringify(value)});
    });
    try{
      await page.goto(base+route,{waitUntil:'domcontentloaded',timeout:20000});
      await page.waitForFunction(()=>[...document.querySelectorAll('#availability-form [data-passenger-price-info]')]
        .filter(e=>e.dataset.priceVerified==='true').length===2,null,{timeout:12000});
      const state=await page.evaluate(()=>{
        const form=document.querySelector('#availability-form');
        const controls=['adults','children','babies'].map(name=>form.querySelector('select[name="'+name+'"]'));
        const hints=['children','babies'].map(name=>
          form.querySelector('select[name="'+name+'"]').closest('.field').querySelector('[data-passenger-price-info]'));
        return {labels:controls.map(c=>c.closest('.field').querySelector('label').textContent.trim()),
          prices:hints.map(h=>h.textContent.trim()),verified:hints.every(h=>h.dataset.priceVerified==='true'),
          before:hints.every((h,i)=>h.nextElementSibling===controls[i+1]),
          aligned:Math.max(...controls.map(x=>x.getBoundingClientRect().top))-
            Math.min(...controls.map(x=>x.getBoundingClientRect().top))<=2,
          overflow:document.documentElement.scrollWidth-window.innerWidth};
      });
      check(JSON.stringify(state.labels)===JSON.stringify(labels),
        'price-fixture '+lang+' age-qualified labels');
      check(state.verified&&state.prices.length===2&&
        state.prices.every(x=>x.includes('30')&&/€|EUR/.test(x)),
        'price-fixture '+lang+' both canonical €30 passenger prices');
      check(state.before&&state.aligned&&state.overflow<=2&&errors.length===0,
        'price-fixture '+lang+' both hints above aligned controls, no overflow/errors');
      const grid=page.locator('#availability-form .party-fields');
      await grid.scrollIntoViewIfNeeded();
      await grid.screenshot({path:join(out,'participant-price-fixture-'+lang+'.png'),
        animations:'disabled'});
      results.push('SCREENSHOT: participant-price-fixture-'+lang+'.png | mocked canonical €30, local-only');
    }catch(err){
      failures++;results.push('FAIL: price-fixture '+lang+' '+String(err).slice(0,350));
    }finally{await page.close();}
  }

}finally{
  await browser.close();await new Promise(done=>server.close(done));
  const report=['# VOY PRO browser visual smoke report','','Local Chromium + built static dist. External API, WhatsApp, video and analytics calls intentionally blocked.','','','- Total failed checks: '+failures,'','',...results,''].join('\n');
  await writeFile(join(out,'report.md'),report);
  process.stdout.write(report+'\n');
}
if(failures>0)process.exitCode=1;
