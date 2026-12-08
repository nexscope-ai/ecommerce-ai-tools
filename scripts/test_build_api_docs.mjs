import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, readdir, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {project, validate, build, buildRoot, buildPages, renderStandalone, officialApiUrl} from './build_api_docs.mjs';
import {runInNewContext} from 'node:vm';
import {applyUsage, validateUsage} from './data-api-usage.mjs';
import {projectFeed} from './refresh-data-api-snapshot.mjs';
import {projectCreditStatistics, fetchPublicCreditStatistics, withPublicCreditStatistics} from './public-credit-statistics.mjs';
import {categoryCopyMap, operationCopyMap, researchWorkflows} from './data-api-copy.mjs';
import {projectDirectoryMembership} from './data-directory-membership.mjs';
import {categoryPath, categoryRouteSlugs, categoryRedirects} from './data-category-routes.mjs';
import {announcedProcurement,supplementAnnouncedData,procurementCategory} from './announced-data-apis.mjs';

const entry={slug:'test-api',collection:'ecommerce',name:'Test API',description:'Public <example>',group:'Data',categorySlug:'data-amazon-front-data',method:'POST',path:'/test',requestSchema:{type:'object',properties:{query:{type:'string',description:'Query'}},required:['query']},requestExample:{query:'example'}};
const snapshot={schemaVersion:1,scope:'data',generatedAt:'2026-10-29T00:00:00Z',entries:[entry]};
const membership=(...slugs)=>({collection:'ecommerce',slugs});

test('release-announced procurement links directly to every official API and adopts current official copy',()=>{
  const expanded=supplementAnnouncedData(snapshot);
  assert.equal(expanded.entries.length,snapshot.entries.length+14);
  assert.equal(new Set(expanded.entries.map(e=>e.slug)).size,expanded.entries.length);
  assert.equal(supplementAnnouncedData(expanded).entries.length,expanded.entries.length);
  const source=buildPages(expanded).get(`${procurementCategory}.md`);
  assert.ok(!source.includes('Docs pending'));
  assert.ok(!source.includes('awaiting official documentation'));
  assert.ok(source.includes('confirmation'));
  const html=renderStandalone(source,expanded);
  for(const e of announcedProcurement) assert.ok(html.includes(`href="${officialApiUrl(e.slug)}"`));
  assert.ok(html.includes('"numberOfItems":14'));
  const announced=announcedProcurement[0];
  const published={...announced,name:'Current official account authorization',description:'Current contract from the official feed.'};
  const upgraded=supplementAnnouncedData({...snapshot,entries:[...snapshot.entries,published]});
  const current=upgraded.entries.find(e=>e.slug===published.slug);
  assert.equal(current.name,published.name);
  assert.equal(current.documentationStatus,undefined);
  const liveHtml=renderStandalone(buildPages(upgraded).get(`${procurementCategory}.md`),upgraded);
  assert.ok(liveHtml.includes(officialApiUrl(published.slug)));
  assert.ok(!liveHtml.includes('api-docs-pending'));
  assert.ok(!supplementAnnouncedData(snapshot,[announced.slug]).entries.some(e=>e.slug===announced.slug));
});

test('opaque category routes have unique task paths and direct compatible aliases',()=>{
  assert.equal(categoryPath('data-ss'),'/data/amazon-market-research/');
  assert.equal(categoryPath('data-kp'),'/data/amazon-price-history/');
  assert.equal(categoryPath('data-amazon-front-data'),'/data/amazon-front-data/');
  assert.equal(categoryPath('data-future-market'),'/data/future-market/');
  const categories=Object.keys(categoryRouteSlugs);
  const aliases=categoryRedirects(categories);
  assert.equal(aliases.size,17);
  assert.equal(new Set(aliases.values()).size,17);
  for(const [previous,target] of aliases){assert.notEqual(previous,target);assert.ok(!aliases.has(target));}
  assert.throws(()=>categoryPath('../private'),/Invalid Data category/);
  assert.throws(()=>categoryRedirects(['data-ss','amazon-market-research']),/Duplicate category route/);
  assert.throws(()=>categoryRedirects(['data-ss','ss']),/alias conflicts/);
});

test('task routes update HTML and schema, keep operations and tracking IDs, and exclude aliases from canonical paths',async()=>{
  const current=JSON.parse(await readFile(new URL('./data/api-docs.public.json',import.meta.url),'utf8'));
  const directory=await mkdtemp(join(tmpdir(),'data-category-routes-'));
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T00:00:00Z',apis:{},categories:{}};
  const paths=await buildRoot(current,directory,usage);
  const categories=[...new Set(current.entries.map(e=>e.categorySlug))];
  assert.equal(paths.length,categories.length+1);
  const root=await readFile(join(directory,'index.html'),'utf8');
  const rootSchema=JSON.parse(root.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  const rootItems=rootSchema['@graph'].find(node=>node['@type']==='ItemList').itemListElement;
  for(const category of categories){
    const canonical=categoryPath(category);
    assert.ok(paths.includes(canonical));
    assert.ok(root.includes(`href="${canonical}"`));
    assert.ok(root.includes(`data-data-category="${category}"`));
    assert.ok(rootItems.some(item=>item.url==='https://learn.nexscope.ai'+canonical));
    const html=await readFile(join(directory,canonical.slice('/data/'.length),'index.html'),'utf8');
    assert.ok(html.includes(`<link rel="canonical" href="https://learn.nexscope.ai${canonical}">`));
    assert.ok(html.includes(`<meta property="og:url" content="https://learn.nexscope.ai${canonical}">`));
    assert.ok(!html.includes('http-equiv="refresh"'));
    for(const e of current.entries.filter(e=>e.categorySlug===category)) assert.ok(html.includes(officialApiUrl(e.slug)),`official documentation link: ${e.slug}`);
  }
  for(const [previous,target] of categoryRedirects(categories)){
    assert.ok(!paths.includes(previous));
    assert.ok(!root.includes('https://learn.nexscope.ai'+previous));
    assert.ok(!root.includes(`href="${previous}"`));
    const alias=await readFile(join(directory,previous.slice('/data/'.length),'index.html'),'utf8');
    assert.match(alias,/data-legacy-redirect/);
    assert.match(alias,/name="robots" content="noindex,follow"/);
    assert.ok(alias.includes(`http-equiv="refresh" content="0;url=${target}"`));
    const context={location:{search:'?co-from=learn&test=1',hash:'#apis',replace:value=>{context.result=value;}}};
    runInNewContext(alias.match(/<script>(.*?)<\/script>/s)[1],context);
    assert.equal(context.result,target+'?co-from=learn&test=1#apis');
    assert.ok(!alias.includes('analytics.js'));
  }
});

test('platform filters have icons and old platform and category badges are removed',()=>{
  const categories=['woocommerce','patent-research','detection','jev','web-search','unknown-platform'];
  const index=buildPages({...snapshot,entries:categories.map((categorySlug,i)=>({...entry,slug:`icon-test-${i}`,categorySlug}))}).get('index.md');
  const buttons=[...index.matchAll(/<button[^>]*data-platform-filter="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length,categories.length);
  for(const [,,content] of buttons){
    assert.match(content,/<(?:img|svg)\b/);
  }
  assert.match(index,/src="\/data\/logos\/woocommerce.svg"/);
  assert.equal((index.match(/class="api-new-badge"/g)||[]).length,0);
});

test('new operations receive a badge on the directory and category pages',()=>{
  const entries = [
    {...entry, slug:'tiktok-brand-search', name:'New brand lookup', categorySlug:'data-st-tiktok'},
    {...entry, slug:'tiktok-product-detail', name:'Existing product detail', categorySlug:'data-st-tiktok'},
  ];
  const pages = buildPages({...snapshot, entries});
  for(const file of ['index.md','data-st-tiktok.md']) {
    const html = pages.get(file);
    assert.equal((html.match(/class="api-new-badge"/g)||[]).length,1);
    const cards = [...html.matchAll(/<article class="api-card api-operation-card"[^]*?<\/article>/g)];
    assert.equal(cards.find(([card])=>card.includes('api-new-badge'))?.[0].includes('data-api-slug="tiktok-brand-search"'),true);
  }
});

test('official tab membership includes new platforms and excludes marketing by actual partition',()=>{
  const page={catalogAvailable:true,directoryCounts:{data:2},catalog:{skills:[],categories:[]},
    marketingGroups:[{skills:[{slug:'data-looking-seo'}]}],
    _publicDirectoryFallback:{apis:[{slug:'woocommerce-products',platformSlug:'woocommerce'},
      {slug:'future-store-products',platformSlug:'future-store',categorySlug:'future-category',categoryName:{en:'Future Store'}},
      {slug:'account-credits',platformSlug:'account'},
      {slug:'account-usage',platformSlug:'account'},
      {slug:'data-looking-seo',platformSlug:'cross-platform'},
      {slug:'account-credits',platformSlug:'account'},
      {slug:'seo-keyword-metrics',platformSlug:'marketing'}]}};
  const html=value=>`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({props:{pageProps:value}})}</script>`;
  assert.deepEqual(projectDirectoryMembership(html(page)).slugs,['future-store-products','woocommerce-products']);
  assert.deepEqual(projectDirectoryMembership(html(page)).categories,[{slug:'future-category',name:'Future Store',description:''}]);
  assert.throws(()=>projectDirectoryMembership(html({...page,directoryCounts:{data:3}})),/count/);
  assert.throws(()=>projectDirectoryMembership(html({...page,catalogAvailable:false})),/publication/);
  assert.throws(()=>projectDirectoryMembership('<html>Unavailable</html>'),/publication/);
});

test('feed selection accepts unprefixed categories and supplements published-only public contracts',()=>{
  const woo={slug:'woocommerce-products',categorySlug:'woocommerce',apiReady:true,name:'WooCommerce Products',description:'Read one public store.',endpoint:'/woocommerce/products'};
  const evaluation={slug:'evaluate-content',categorySlug:'evaluation',apiReady:true,name:'Evaluate content',summary:'Review supplied content.',endpoint:'/evaluate'};
  const payload={source:'server',categories:[{slug:'woocommerce',name:'WooCommerce'}],skills:[woo,{...woo,slug:'data-looking-seo',categorySlug:'data-seo'}]};
  const selected={...membership(woo.slug,evaluation.slug),skills:[evaluation],categories:[{slug:'evaluation',name:'Evaluation'}]};
  const sitemap='<urlset>'+[woo.slug,evaluation.slug,'data-looking-seo'].map(slug=>`<url><loc>https://www.nexscope.ai/api-docs/${slug}</loc></url>`).join('')+'</urlset>';
  const result=projectFeed(payload,sitemap,snapshot,undefined,selected);
  assert.deepEqual(result.entries.map(item=>item.slug),['evaluate-content','woocommerce-products']);
  assert.equal(result.entries.every(item=>item.collection==='ecommerce'),true);
  assert.throws(()=>projectFeed(payload,sitemap,snapshot,undefined,{...selected,skills:[{...evaluation,endpoint:''}]}),/Missing public API contract/);
});

test('public credit projection accepts decimal history and strips non-statistical fields',()=>{
  const projected=projectCreditStatistics({code:0,data:{available:true,statistics:{'test-api':{minimum:'22',average:'41.46',maximum:'44',apiKey:'private'},bad:{minimum:'44',average:'20',maximum:'22'},zero:{minimum:'0',average:'1',maximum:'2'}}}},'2026-10-30T00:00:00Z');
  assert.deepEqual(projected.statistics,{'test-api':{minimum:22,average:41.46,maximum:44}});
  assert.equal(JSON.stringify(projected).includes('private'),false);
  assert.throws(()=>projectCreditStatistics({code:0,data:{available:false,statistics:{}}}),/unavailable/);
});

test('credit refresh failure clears old ranges without changing approved usage counts',async()=>{
  let attempts=0;
  const failed=await fetchPublicCreditStatistics(async()=>{attempts++;throw new Error('offline');});
  assert.equal(attempts,2);assert.equal(failed.available,false);
  const old={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T00:00:00Z',creditUpdatedAt:'2026-10-29T00:00:00Z',creditBasis:'successful-positive-actual-charge',apis:{'test-api':{callCount:10,userCount:3,creditMin:20,creditMax:30}},categories:{}};
  const merged=withPublicCreditStatistics(old,failed);
  assert.deepEqual(merged.apis['test-api'],{callCount:10,userCount:3});
  const dir=await mkdtemp(join(tmpdir(),'credit-unavailable-'));
  await buildRoot(snapshot,dir,old,failed);
  const html=await readFile(join(dir,'index.html'),'utf8');
  assert.match(html,/Historical credit estimates are currently unavailable/);
  assert.match(html,/api-credit-range[\s\S]*?<strong>-<\/strong>/);
});

test('live credit ranges replace CSV values and aggregate category extrema with the minimum floor',async()=>{
  const old={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T00:00:00Z',apis:{'test-api':{callCount:10,userCount:3}},categories:{}};
  const stats=projectCreditStatistics({code:0,data:{available:true,statistics:{'test-api':{minimum:'1',average:'15.5',maximum:'44'}}}});
  const dir=await mkdtemp(join(tmpdir(),'credit-live-'));
  await buildRoot(snapshot,dir,old,stats);
  const html=await readFile(join(dir,'index.html'),'utf8');
  assert.match(html,/<strong>10～44<\/strong>/);
  assert.match(html,/Historical credit statistics/);
  assert.equal(old.apis['test-api'].creditMin,undefined);
});

test('Data directory and category pages share the Learn navigation, footer and responsive shell assets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'data-shell-'));
  const libraryHeader=await readFile(new URL('../docs/_includes/site-header.html',import.meta.url),'utf8');
  const navLabels=html=>[...html.matchAll(/<li><a\b[^>]*>([^<]*)<\/a><\/li>/g)].map(match=>match[1].replaceAll('&amp;','&').trim());
  assert.match(libraryHeader,/href="\/video\/"/);
  assert.doesNotMatch(libraryHeader,/href="https:\/\/learn\.nexscope\.ai\/tools\/"/);
  assert.match(await readFile(new URL('../docs/_includes/site-footer.html',import.meta.url),'utf8'),/href="\/video\/"/);
  await buildRoot(snapshot,dir,{schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T00:00:00Z',apis:{},categories:{}});
  for(const path of ['index.html','amazon-front-data/index.html']) {
    const html=await readFile(join(dir,path),'utf8');
    const header=html.match(/<header[\s\S]*?<\/header>/)[0];
    for(const href of ['/data/','/video/','/ecommerce-ai-tools/','/pricing/','https://www.nexscope.ai/?co-from=learn']) assert.ok(header.includes(`href="${href}"`));
    assert.deepEqual(navLabels(header),navLabels(libraryHeader));
    assert.ok(!header.includes('href="/tools/"'));
    assert.match(html.match(/<footer[\s\S]*?<\/footer>/)[0], /href="\/tools\/"/);
    assert.match(header,/aria-controls="primary-navigation"/);
    assert.match(header,/aria-current="(?:page|location)"/);
    assert.match(html,/learn-shell\.css\?v=[a-f0-9]{12}/);
    assert.match(html,/learn-shell\.js\?v=[a-f0-9]{12}/);
    assert.doesNotMatch(html,/href="[^"]*(?:product-showcase|product-growth-report)/);
    assert.match(html,/privacy\?co-from=learn/);
    assert.match(html,/API access and credits/);
  }
  const shellCss=await readFile(join(dir,'learn-shell.css'),'utf8');
  const shellJs=await readFile(join(dir,'learn-shell.js'),'utf8');
  const compactWidth=shellCss.match(/max-width: (\d+)px/)[1];
  assert.ok(shellJs.includes(`(max-width: ${compactWidth}px)`));
  assert.match(shellJs,/Escape/);
});

test('live refresh publishes only current canonical Data APIs and excludes withdrawn or non-Data entries',()=>{
  const skills=[{...entry,apiReady:true,endpoint:'/public/test'},
    {...entry,slug:'retired-api',apiReady:true,endpoint:'/retired'},
    {...entry,slug:'creative-api',categorySlug:'video-generation-models',endpoint:'/video'},
    {...entry,slug:'unpublished-api',endpoint:'/private'},
    {...entry,slug:'disabled-api',apiReady:false,endpoint:'/disabled'}];
  const payload={source:'server',categories:[{slug:entry.categorySlug,name:'Amazon'}],skills,withdrawnSlugs:['retired-api']};
  const sitemap='<urlset>'+['test-api','retired-api','creative-api','disabled-api'].map(slug=>`<url><loc>https://www.nexscope.ai/api-docs/${slug}</loc></url>`).join('')+'</urlset>';
  const selected=membership('test-api','retired-api','disabled-api','unpublished-api');
  const result=projectFeed(payload,sitemap,snapshot,'2026-10-29T10:00:00Z',selected);
  assert.deepEqual(result.entries.map(item=>item.slug),['test-api']);
  assert.equal(result.entries[0].path,'/public/test');
  assert.equal(result.entries[0].name,entry.name);
  assert.equal(projectFeed(payload,sitemap,result,'2026-10-30T10:00:00Z',selected).generatedAt,result.generatedAt);
  assert.throws(()=>projectFeed({...payload,source:'snapshot'},sitemap,snapshot,undefined,selected),/current server/);
  assert.throws(()=>projectFeed(payload,'<urlset/>',snapshot,undefined,selected),/sitemap/);
  assert.throws(()=>projectFeed({...payload,skills:[{...skills[0],endpoint:'https://example.com/steal'}]},sitemap,snapshot,undefined,selected),/endpoint/);
  assert.throws(()=>projectFeed(payload,sitemap,snapshot),/membership/);
});

test('refresh updates official copy for an existing slug and retains cached text only when omitted',()=>{
  const old={...snapshot,entries:[{...entry,name:'Old account lookup',description:'Old account summary'}]};
  const skill={...entry,name:'Advertiser Accounts',description:'List available advertising accounts.',endpoint:'/public/accounts'};
  const payload={source:'server',categories:[{slug:entry.categorySlug,name:'Amazon Ads'}],skills:[skill]};
  const sitemap='<urlset><url><loc>https://www.nexscope.ai/api-docs/test-api</loc></url></urlset>';
  const selected=membership('test-api');
  const now='2026-11-06T12:00:00Z';
  const fresh=projectFeed(payload,sitemap,old,now,selected);
  assert.equal(fresh.entries[0].name,'Advertiser Accounts');
  assert.equal(fresh.entries[0].description,'List available advertising accounts.');
  assert.equal(fresh.entries[0].slug,entry.slug);
  assert.equal(officialApiUrl(fresh.entries[0].slug),officialApiUrl(entry.slug));
  assert.equal(fresh.generatedAt,now);
  assert.equal(old.entries[0].name,'Old account lookup');
  const fallback=projectFeed({...payload,skills:[{...skill,name:' ',description:' ',summary:'Current short summary.'}]},sitemap,old,now,selected);
  assert.equal(fallback.entries[0].name,'Old account lookup');
  assert.equal(fallback.entries[0].description,'Current short summary.');
  const unchanged=projectFeed(payload,sitemap,fresh,'2026-11-07T12:00:00Z',selected);
  assert.equal(unchanged.generatedAt,now);
});

test('refresh verifies TEST-host catalog records against the exact published production contract',()=>{
  const slug='data-amazon-suggestions';
  const skill={...entry,slug,apiReady:true,endpoint:'https://api-test.nexscope.ai/amazon/suggestions'};
  const payload={source:'server',categories:[{slug:entry.categorySlug,name:'Amazon'}],skills:[skill]};
  const sitemap=`<urlset><url><loc>https://www.nexscope.ai/api-docs/${slug}</loc></url></urlset>`;
  const production={slug,apiReady:true,endpoint:'https://api.nexscope.ai/amazon/suggestions'};
  const project=(source,definitions)=>projectFeed(source,sitemap,snapshot,undefined,membership(slug),definitions);
  const definitions={code:0,data:{skills:[production]}};
  assert.equal(project(payload,definitions).entries[0].path,'/amazon/suggestions');
  assert.throws(()=>project(payload),/Invalid official API endpoint/);
  for(const candidate of [
    {...production,apiReady:false},
    {...production,endpoint:'https://api.nexscope.ai/amazon/other'},
    {...production,endpoint:'https://api.nexscope.ai/amazon/suggestions?source=other'},
    {...production,endpoint:skill.endpoint},
  ]) {
    assert.throws(()=>project(payload,{code:0,data:{skills:[candidate]}}),/Invalid official API endpoint/);
  }
  assert.throws(()=>project({...payload,skills:[{...skill,endpoint:skill.endpoint+'?source=test'}]},definitions),/Invalid official API endpoint/);
  assert.throws(()=>project({...payload,skills:[{...skill,endpoint:'https://example.com/amazon/suggestions'}]},definitions),/Invalid official API endpoint/);
});

test('generated SEO metadata and structured data describe visible category content and official API links',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'data-seo-'));
  await buildRoot(snapshot,dir,{schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T00:00:00Z',apis:{},categories:{}});
  const root=await readFile(join(dir,'index.html'),'utf8');
  const category=await readFile(join(dir,'amazon-front-data/index.html'),'utf8');
  for (const html of [root,category]) {
    assert.match(html,/<meta name="robots" content="index,follow,max-image-preview:large">/);
    const head=html.slice(0,html.indexOf('</head>'));
    assert.match(head,/<meta name="twitter:card" content="summary_large_image">/);
    assert.match(head,/<meta property="og:image" content="https:\/\/learn\.nexscope\.ai\/og-data\.png">/);
    assert.match(head,/<meta property="og:image:type" content="image\/png">/);
    assert.match(head,/<meta property="og:image:width" content="1672">/);
    assert.match(head,/<meta property="og:image:height" content="941">/);
    assert.match(head,/<meta property="og:image:alt" content="[^"]+">/);
    assert.match(head,/<meta name="twitter:image" content="https:\/\/learn\.nexscope\.ai\/og-data\.png">/);
    assert.match(head,/<meta name="twitter:image:alt" content="[^"]+">/);
    assert.equal((head.match(/property="og:image"/g)||[]).length,1);
    assert.equal((head.match(/name="twitter:image"/g)||[]).length,1);
    const schema=JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
    const graph=schema['@graph'];
    assert.ok(graph.some(node=>node['@type']==='CollectionPage'));
    assert.ok(graph.some(node=>node['@type']==='BreadcrumbList'));
    const faq=graph.find(node=>node['@type']==='FAQPage');
    assert.equal(faq.mainEntity.length,4);
    for (const question of faq.mainEntity) assert.ok(html.includes(question.name));
    assert.match(html,/From API discovery to a first request/);
  }
  const schema=JSON.parse(category.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  assert.equal(schema['@graph'].find(node=>node['@type']==='ItemList').itemListElement[0].url,officialApiUrl(entry.slug));
  assert.doesNotMatch(category,/AggregateRating|ratingValue|PRIVATE KEY/);
});

test('aggregate counts sort cards and show clearly labelled category user sums',()=>{
  const entries=[entry,{...entry,slug:'popular-api',name:'Popular API'},
    {...entry,slug:'other-api',name:'Other API',categorySlug:'data-1688-sourcing'}];
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T08:34:41.999Z',
    apis:{'test-api':{callCount:10,userCount:3},'popular-api':{callCount:50,userCount:8},'other-api':{callCount:40,userCount:6}},categories:{}};
  const result=applyUsage({...snapshot,entries},usage);
  assert.deepEqual(result.categoryUsage['data-amazon-front-data'],{callCount:60,userCount:11,userCountBasis:'sum'});
  const pages=buildPages(result);
  const root=pages.get('index.md');
  assert.ok(root.indexOf('href="/data/amazon-front-data/"')<root.indexOf('href="/data/1688-sourcing/"'));
  const all=root.slice(root.indexOf('<section data-results-kind="apis"'));
  assert.ok(all.indexOf('Popular API')<all.indexOf('Other API'));
  assert.ok(all.indexOf('Other API')<all.indexOf('Test API'));
  assert.match(root,/aria-label="60 recorded calls"/);
  assert.match(root,/<div class="api-card-actions"><span class="api-card-cta">Explore category/);
  assert.match(root,/aria-label="8 distinct API users"/);
  assert.match(root,/title="11 summed API users; users of multiple APIs count more than once"/);
  assert.match(root,/class="api-card-cta">View API docs/);
  assert.doesNotMatch(root,/<\/strong> calls|<\/strong> users/);
  assert.match(root,/Includes test accounts and all request statuses/);
  assert.doesNotMatch(root,/api-io|api-preview|Preview input/);
});

test('platform filters sort by API count across categories, keeping All platforms first',()=>{
  const entries=[{...entry,slug:'amazon-one'},
    {...entry,slug:'amazon-two',categorySlug:'amazon-advertising'},
    {...entry,slug:'sourcing-api',categorySlug:'data-1688-sourcing'}];
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T08:34:41Z',
    apis:{'amazon-one':{callCount:40,userCount:2},'amazon-two':{callCount:40,userCount:2},'sourcing-api':{callCount:70,userCount:2}},categories:{}};
  const root=buildPages(applyUsage({...snapshot,entries},usage)).get('index.md');
  const chips=root.split('data-platform-filters hidden>')[1].split('</div>')[0];
  assert.ok(chips.indexOf('data-platform-filter=""')<chips.indexOf('data-platform-filter="amazon"'));
  assert.ok(chips.indexOf('data-platform-filter="amazon"')<chips.indexOf('data-platform-filter="1688"'));
  // Sourcing has more calls, but Amazon has more APIs across its categories.
  const categoryCards=root.split('<section data-results-kind="categories"')[1].split('</section>')[0];
  assert.ok(categoryCards.indexOf('href="/data/1688-sourcing/"')<categoryCards.indexOf('href="/data/amazon-front-data/"'));
});

test('editorial mappings cover published categories without changing contracts or official destinations',async()=>{
  const current=JSON.parse(await readFile(new URL('./data/api-docs.public.json',import.meta.url),'utf8'));
  const before=JSON.stringify(current);
  const pages=buildPages(current);
  for(const key of new Set(current.entries.map(e=>e.categorySlug))) {
    assert.ok(categoryCopyMap[key],`missing editorial category: ${key}`);
    const html=pages.get(key+'.md');
    assert.ok(html.includes(categoryCopyMap[key].name.replaceAll('&','&amp;')));
    assert.match(html,/Is this the right category for your task/);
    for(const entry of current.entries.filter(e=>e.categorySlug===key)) assert.ok(html.includes(officialApiUrl(entry.slug)),`official documentation link: ${entry.slug}`);
  }
  for(const slug of Object.keys(operationCopyMap)) assert.ok(current.entries.some(e=>e.slug===slug),`stale operation mapping: ${slug}`);
  assert.equal(JSON.stringify(current),before,'rendering must not mutate the refreshed contracts');
  const future={...entry,categorySlug:'data-new-market',group:'Future Market',categoryDescription:'Research a new marketplace.'};
  const fallback=buildPages({...snapshot,entries:[future]}).get('data-new-market.md');
  assert.match(fallback,/Future Market/); assert.match(fallback,/Research a new marketplace/);
  assert.ok(fallback.includes(officialApiUrl(entry.slug)));
});

test('workflow recommendations link only present categories and existing guides in server-rendered HTML',async()=>{
  const current=JSON.parse(await readFile(new URL('./data/api-docs.public.json',import.meta.url),'utf8'));
  const root=buildPages(current).get('index.md');
  assert.match(root,/What do you need to find out/);
  const workflow=root.split('<section class="api-task-section"')[1].split('</section>')[0];
  assert.doesNotMatch(workflow,/hidden|onclick=/);
  const guideFiles=await readdir(new URL('../docs/guides/',import.meta.url));
  const guides=await Promise.all(guideFiles.filter(f=>f.endsWith('.md')).map(f=>readFile(new URL('../docs/guides/'+f,import.meta.url),'utf8')));
  for(const task of researchWorkflows) {
    assert.ok(workflow.includes(`href="${task.guide}"`));
    assert.ok(guides.some(text=>text.includes('permalink: '+task.guide.replace('/ecommerce-ai-tools',''))),task.guide);
  }
  const fixtureRoot=buildPages(snapshot).get('index.md');
  assert.ok(!fixtureRoot.includes('href="/data/1688-sourcing/"'),'do not recommend absent categories');
});

test('task starting points link only published operations and retain channel and placement context',async()=>{
  const current=JSON.parse(await readFile(new URL('./data/api-docs.public.json',import.meta.url),'utf8'));
  const pages=buildPages(current);
  for(const category of ['data-amazon-front-data','data-amazon-ads','data-1688-sourcing','data-zy-patent']) {
    const html=pages.get(category+'.md');
    const start=html.split('<section class="api-start"')[1].split('</section>')[0];
    assert.match(start,/You bring/);assert.match(start,/You get/);
    const links=[...start.matchAll(/href="([^"]+)"[^>]*data-api-slug="([^"]+)"/g)];
    assert.ok(links.length>0);
    for(const [,url,slug] of links){assert.ok(current.entries.some(e=>e.slug===slug&&e.categorySlug===category));const target=new URL(url.replaceAll('&amp;','&'));assert.equal(target.searchParams.get('view'),'playground');assert.equal(target.searchParams.get('co-from'),'learn');}
  }
  const absent=buildPages(snapshot).get(entry.categorySlug+'.md');
  assert.ok(!absent.includes('class="api-start"'),'a missing API must not create a dead starting point');
});

test('historical positive credit ranges aggregate category extrema without adding API costs',()=>{
  const entries=[entry,{...entry,slug:'other-api'},{...entry,slug:'missing-api'},{...entry,slug:'fixed-api',categorySlug:'data-1688-sourcing'}];
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T08:00:00Z',creditUpdatedAt:'2026-10-29T10:36:38Z',creditBasis:'successful-positive-actual-charge',
    apis:{'test-api':{callCount:5,userCount:2,creditMin:1,creditMax:10},'other-api':{callCount:5,userCount:2,creditMin:2,creditMax:19},'fixed-api':{creditMin:10,creditMax:10}},categories:{}};
  const result=applyUsage({...snapshot,entries},usage);
  assert.equal(result.categoryUsage[entry.categorySlug].creditMin,1);
  assert.equal(result.categoryUsage[entry.categorySlug].creditMax,19);
  assert.equal(result.categoryUsage[entry.categorySlug].creditKnownApis,2);
  assert.equal(result.categoryUsage[entry.categorySlug].creditTotalApis,3);
  const root=buildPages(result).get('index.md');
  assert.match(root,/10～19 historical credits\/call/);
  assert.match(root,/2\/3 APIs with charge records/);
  assert.match(root,/10 historical credits\/call/);
  assert.doesNotMatch(root,/<strong>(?:10～10|1～10|0～)/);
  assert.match(root,/api-credit-range[^]*?<strong>-<\/strong>/);
  assert.match(root,/Historical credit range unavailable/);
  assert.match(root,/not a current price quote/);
  assert.throws(()=>validateUsage({...usage,apis:{'test-api':{creditMin:0,creditMax:3}}}),/positive credit range/);
  assert.throws(()=>validateUsage({...usage,apis:{'test-api':{creditMin:9,creditMax:3}}}),/positive credit range/);
  assert.throws(()=>validateUsage({...usage,apis:{'test-api':{creditMin:1}}}),/positive credit range/);
  assert.throws(()=>validateUsage({...usage,creditUpdatedAt:undefined}),/timestamp and basis/);
});

test('usage icons cap display values while retaining exact counts and sorting',()=>{
  const entries=[entry,{...entry,slug:'larger-api',name:'Larger API'}];
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T08:34:41Z',
    apis:{'test-api':{callCount:10000,userCount:100},'larger-api':{callCount:10001,userCount:101}},categories:{}};
  const category=buildPages(applyUsage({...snapshot,entries},usage)).get(entry.categorySlug+'.md');
  assert.match(category,/title="10,001 recorded calls"[^>]*>[\s\S]*?<strong>9999\+<\/strong>/);
  assert.match(category,/title="101 distinct API users"[^>]*>[\s\S]*?<strong>99\+<\/strong>/);
  assert.match(category,/title="10,000 recorded calls"[^>]*>[\s\S]*?<strong>10,000<\/strong>/);
  assert.match(category,/title="100 distinct API users"[^>]*>[\s\S]*?<strong>99\+<\/strong>/);
  assert.ok(category.indexOf('Larger API')<category.indexOf('Test API'));
});

test('unknown counts remain unknown, and public metrics reject private identifiers',()=>{
  const usage={schemaVersion:1,period:'all-time',updatedAt:'2026-10-29T08:34:41Z',apis:{},categories:{}};
  assert.equal(applyUsage(snapshot,usage).categoryUsage[entry.categorySlug].callCount,null);
  assert.equal(applyUsage(snapshot,usage).categoryUsage[entry.categorySlug].userCount,null);
  assert.throws(()=>validateUsage({...usage,apis:{'test-api':{callCount:1,userId:'private'}}}),/aggregate/);
  assert.throws(()=>validateUsage({...usage,apis:{'test-api':{callCount:1,userCount:2}}}),/exceeds/);
});

test('published statistics match the approved retained-record snapshot',async()=>{
  const usage=JSON.parse(await readFile(new URL('./data/api-usage.public.json',import.meta.url),'utf8'));
  validateUsage(usage);
  assert.equal(Object.keys(usage.apis).length,478);
  assert.equal(usage.updatedAt,'2026-11-23T01:40:53.000Z');
  assert.deepEqual(usage.apis['1688-product-detail'],{callCount:21751,userCount:128,creditMin:1,creditMax:10});
  assert.equal(Object.values(usage.apis).filter(item=>item.creditMin != null).length,162);
  assert.equal(usage.creditUpdatedAt,'2026-10-29T10:36:38.737Z');
  assert.equal(Object.values(usage.apis).reduce((sum,item)=>sum+item.callCount,0),125313);
});
test('projection preserves public endpoints and excludes internal fields',()=>{
  const result=project({generatedAt:snapshot.generatedAt,apiSlugs:[entry.slug],apiDetailsBySlug:{[entry.slug]:{route:{kind:'upstream-skill',record:{...entry,mcpToolName:'private_tool',primaryProxy:'internal'}},catalog:{skills:[{...entry,endpoint:'/public/test'}],categories:[]}}}},membership(entry.slug));
  assert.equal(result.entries[0].path,'/public/test');
  assert.equal(result.entries[0].mcpToolName,undefined);
  assert.equal(result.entries[0].primaryProxy,undefined);
});
test('projection follows E-commerce Data membership regardless of category spelling',()=>{
  const categories=['data-tiktok','woocommerce','video-generation-models','image-generation-models','multimodal-ai','ai-content-generation','jev','marketing','account-apis','data-marketing'];
  const models=Object.fromEntries(categories.map((categorySlug,index)=>{
    const slug=`sample-${index}`;
    return [slug,{route:{kind:categorySlug==='marketing'?'marketing-contract':categorySlug==='account-apis'?'account-doc':'upstream-skill',record:entry},catalog:{skills:[{...entry,slug,categorySlug,endpoint:'/test'}],categories:[]}}];
  }));
  const result=project({generatedAt:snapshot.generatedAt,apiSlugs:Object.keys(models),apiDetailsBySlug:models},membership('sample-0','sample-1','sample-5','sample-6'));
  assert.deepEqual(result.entries.map(e=>e.slug),['sample-0','sample-1','sample-5','sample-6']);
  assert.throws(()=>validate({...snapshot,entries:[{...entry,collection:'marketing'}]}),/Non-data/);
});
test('validation rejects traversal, duplicate contracts and literal keys',()=>{
  for(const e of [{...entry,slug:'../escape'},{...entry,slug:'quickstart'},{...entry,path:'//other.example'},{...entry,path:"/test'bad"},{...entry,description:'nk-abcdefghijklmnopqrstuv'}]) assert.throws(()=>validate({...snapshot,entries:[e]}));
  assert.throws(()=>validate({...snapshot,entries:[entry,entry]}));
});
test('category square links to category pages and category cards link to official API details',()=>{
  const pages=buildPages(snapshot);
  assert.deepEqual([...pages.keys()],['index.md','data-amazon-front-data.md']);
  const index=pages.get('index.md');
  const category=pages.get('data-amazon-front-data.md');
  assert.ok(index.includes('href="/data/amazon-front-data/"'));
  assert.ok(index.includes('data-results-kind="apis"'));
  assert.ok(index.includes('data-platform-filter="amazon"'));
  assert.ok(index.includes(officialApiUrl('test-api')));
  assert.ok(category.includes('&lt;example&gt;'));
  assert.ok(category.includes(officialApiUrl('test-api')));
  assert.ok(category.includes('data-track="start_using"'));
  assert.ok(category.includes('src="/data/logos/amazon.webp"'));
  assert.ok(!category.includes('api-icon--word'));
  assert.ok(!category.includes('#online-test'));
  assert.ok(!category.includes('href="/data/test-api/"'));
});
test('build clears all old output before regeneration and leaves sibling files alone',async()=>{
  const parent=await mkdtemp(join(tmpdir(),'nexscope-api-docs-'));
  const dir=join(parent,'generated');
  await writeFile(join(parent,'keep.txt'),'outside generated output');
  assert.equal(await build(snapshot,dir),1);
  const first=await readFile(join(dir,'index.md'),'utf8');
  await build(snapshot,dir);
  assert.equal(await readFile(join(dir,'index.md'),'utf8'),first);
  const index = await readFile(join(dir,'index.md'),'utf8');
  assert.ok(index.includes('https://learn.nexscope.ai/data/'));
  assert.ok(index.includes('http-equiv="refresh"'));
  await writeFile(join(dir,'orphan.md'),'stale page missing from old manifest');
  await mkdir(join(dir,'old-api'));
  await writeFile(join(dir,'old-api','index.html'),'stale rendered page');
  await build({...snapshot,entries:[{...entry,slug:'new-api'}]},dir);
  assert.ok(!(await readdir(dir)).includes('test-api.md'));
  assert.ok(!(await readdir(dir)).includes('orphan.md'));
  assert.ok(!(await readdir(dir)).includes('old-api'));
  assert.equal(await readFile(join(parent,'keep.txt'),'utf8'),'outside generated output');
  assert.deepEqual((await readdir(dir)).sort(),['.api-docs-generated','index.md']);
});
test('root export generates category pages, no local API details, and removes stale output',async()=>{
  const output=await mkdtemp(join(tmpdir(),'nexscope-root-data-'));
  await buildRoot(snapshot,output);
  await mkdir(join(output,'test-api'));
  await writeFile(join(output,'test-api/index.html'),'old detail page');
  assert.deepEqual(await buildRoot(snapshot,output),['/data/','/data/amazon-front-data/']);
  const page=await readFile(join(output,'amazon-front-data/index.html'),'utf8');
  assert.ok(page.includes('href="https://learn.nexscope.ai/data/amazon-front-data/"'));
  assert.match(page,/href="\/data\/api-reference\.css\?v=[a-f0-9]{12}"/);
  assert.ok(page.includes(officialApiUrl('test-api')));
  assert.match(page,/src="\/data\/api-directory\.js\?v=[a-f0-9]{12}"/);
  assert.match(page,/href="\/data\/api-reference\.css\?v=[a-f0-9]{12}"/);
  assert.ok((await readFile(join(output,'logos','amazon.webp'))).length > 0);
  assert.ok((await readFile(join(output,'logos','woocommerce.svg'),'utf8')).includes('<svg'));
  assert.ok(!page.includes('href="/data/test-api/"'));
  assert.ok(!(await readdir(output)).includes('test-api'));
});
test('invalid input never clears previously generated documentation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'nexscope-api-docs-invalid-'));
  await build(snapshot,dir);
  const previous=await readFile(join(dir,'index.md'),'utf8');
  await assert.rejects(build({...snapshot,entries:[]},dir));
  assert.equal(await readFile(join(dir,'index.md'),'utf8'),previous);
});
test('platform filters and global search switch between categories and direct API results',async()=>{
  const source=await readFile(new URL('../docs/assets/api-directory.js',import.meta.url),'utf8');
  const control=(attrs={})=>({hidden:true,value:'',attrs,events:{},dataset:{},focus(){},addEventListener(t,h){this.events[t]=h;},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];}});
  const search=control(),count=control(),empty=control(),reset=control(),filters=control();
  const platforms=['','amazon','tiktok'].map(value=>control({'data-platform-filter':value}));
  const views=['categories','apis'].map(value=>control({'data-directory-view':value}));
  for (const button of views) {
    button.badge = {textContent:''};
    button.querySelector = selector => selector === 'span' ? button.badge : null;
  }
  const card=(platform,text)=>({dataset:{platform,apiSearch:text},hidden:false});
  const categories=[card('amazon','amazon data'),card('tiktok','tiktok data')];
  const apis=[card('amazon','amazon reviews list'),card('amazon','amazon product detail'),card('tiktok','tiktok creators')];
  const sections=[{dataset:{resultsKind:'categories'},querySelectorAll:()=>categories},{dataset:{resultsKind:'apis'},querySelectorAll:()=>apis}];
  const directory={dataset:{directoryKind:'root'},querySelector:s=>({'[data-api-count]':count,'[data-api-empty]':empty,'[data-reset-filters]':reset}[s]),querySelectorAll:s=>s==='[data-platform-filter]'?platforms:s==='[data-directory-view]'?views:s==='[data-results-kind]'?sections:[filters]};
  const document={addEventListener(){},querySelector:()=>directory,getElementById:()=>search};
  const searchEvents=[];
  const window={location:{pathname:'/data/'},gtag:(...args)=>searchEvents.push(args)};
  runInNewContext(source,{document,window,URL});
  assert.equal(filters.hidden,false);assert.equal(sections[0].hidden,false);assert.equal(sections[1].hidden,true);
  assert.deepEqual(views.map(button=>button.badge.textContent),['2','3']);
  platforms[1].events.click();
  assert.equal(categories[0].hidden,false);assert.equal(categories[1].hidden,true);
  assert.equal(platforms[1].attrs['aria-pressed'],'true');
  assert.deepEqual(views.map(button=>button.badge.textContent),['1','2']);
  search.value='reviews';search.events.input();
  assert.equal(sections[0].hidden,true);assert.equal(sections[1].hidden,false);
  assert.equal(apis[0].hidden,false);assert.equal(apis[1].hidden,true);assert.equal(apis[2].hidden,true);
  assert.equal(count.textContent,'1 API found');
  assert.equal(reset.hidden,false);
  search.events.change();
  const searchEvent=searchEvents.find(args=>args[1]==='data_api_search');
  assert.equal(searchEvent[2].query_length,7);
  assert.equal(searchEvent[2].result_count,1);
  assert.equal('search_term' in searchEvent[2],false);
  assert.equal('query' in searchEvent[2],false);
  assert.deepEqual(views.map(button=>button.badge.textContent),['0','1']);
  search.value='creators';search.events.input();assert.equal(empty.hidden,false);
  assert.deepEqual(views.map(button=>button.badge.textContent),['0','0']);
  platforms[2].events.click();assert.equal(empty.hidden,true);assert.equal(apis[2].hidden,false);
  reset.events.click();assert.equal(platforms[0].attrs['aria-pressed'],'true');
  assert.equal(search.value,'');assert.equal(sections[0].hidden,false);assert.equal(reset.hidden,true);
  assert.ok(categories.every(c=>!c.hidden));
  assert.deepEqual(views.map(button=>button.badge.textContent),['2','3']);
  views[1].events.click();assert.equal(sections[1].hidden,false);assert.ok(apis.every(c=>!c.hidden));
  views[0].events.click();assert.equal(sections[0].hidden,false);
});

test('never overwrites an existing unmanaged directory',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'nexscope-api-docs-unmanaged-'));
  await writeFile(join(dir,'index.md'),'manual');
  await assert.rejects(build(snapshot,dir),/unmanaged/);
});

test('category and API clicks retain source context without resetting acquisition',async()=>{
  const source=await readFile(new URL('../docs/assets/api-directory.js',import.meta.url),'utf8');
  let click;
  const calls=[];
  const document={addEventListener(type,handler){if(type==='click') click=handler;},querySelector:()=>null};
  const window={location:{pathname:'/data/amazon-front-data/',href:'https://learn.nexscope.ai/data/amazon-front-data/'},nexscopeTrafficAttribution:{trafficSource:'google',trafficMedium:'organic',trafficLandingPath:'/data/'},gtag:(...args)=>calls.push(args)};
  runInNewContext(source,{document,window,URL});
  const attrs={'data-api-slug':'test-api','data-data-category':'data-amazon-front-data'};
  const link={href:officialApiUrl('test-api'),getAttribute:name=>attrs[name]};
  click({target:{closest:selector=>selector==='a[data-data-category]'?link:null}});
  assert.equal(calls[0][1],'data_api_open');
  assert.equal(calls[0][2].co_from,'learn');
  assert.equal(calls[0][2].source_page,'/data/amazon-front-data/');
  assert.equal(calls[0][2].traffic_source,'google');
  delete attrs['data-api-slug'];link.href='/data/amazon-front-data/';
  click({target:{closest:selector=>selector==='a[data-data-category]'?link:null}});
  assert.equal(calls[1][1],'data_api_category_click');
  const guide={href:'/ecommerce-ai-tools/guides/tiktok-shop-api-guide/',getAttribute:()=> 'data-tiktok-shop-product-detail'};
  click({target:{closest:selector=>selector==='a[data-data-workflow]'?guide:null}});
  assert.equal(calls.length,3,'a guide click must emit one event');
  assert.equal(calls[2][1],'data_api_workflow_guide_open');
  assert.equal(calls[2][2].traffic_source,'google');
  assert.equal(calls[2][2].link_path,guide.href);
});

test('preview projection exposes only bounded published input examples and declared output fields',()=>{
  const record={...entry,requestExample:{query:'example',apiKey:'sensitive-value'},responseSchema:{fields:[{name:'code',description:'Status'},{name:'rating',description:'Product rating'}]}};
  const model={route:{kind:'upstream-skill',record},catalog:{skills:[{...record,endpoint:'/public/test'}],categories:[]}};
  const result=project({generatedAt:snapshot.generatedAt,apiSlugs:[entry.slug],apiDetailsBySlug:{[entry.slug]:model}},membership(entry.slug));
  const preview=result.entries[0].preview;
  assert.equal(preview.inputs[0].name,'query');assert.equal(preview.inputs[0].required,true);
  assert.equal(preview.outputs[0].name,'rating');
  assert.equal(preview.requestExample.apiKey,'[YOUR_CREDENTIAL]');
  assert.ok(!JSON.stringify(result).includes('sensitive-value'));
  const category=buildPages(result).get('data-amazon-front-data.md');
  assert.ok(!category.includes('api-io'));
  assert.ok(!category.includes('data-api-preview'));
  assert.ok(category.includes('class="api-main-link"'));
  assert.ok(category.includes('co-from=learn'));
  assert.ok(category.includes('class="api-card-actions"'));
  assert.ok(!category.includes('<details><a'));
});


test('compact directory keeps full-description search terms and defines reusable statistics icons once', () => {
  const long = {...entry, description: 'Repeated detail '.repeat(100) + 'specialpaginationflag'};
  const source = buildPages({...snapshot,entries:[long]}).get('index.md');
  assert.match(source, /data-api-search="[^"]*specialpaginationflag/);
  assert.ok(!source.includes('<p>' + long.description + '</p>'));
  const html = renderStandalone(source,snapshot);
  assert.equal((html.match(/id="api-stat-coins"/g)||[]).length,1);
  assert.match(html, /<use href="#api-stat-coins"/);
});
