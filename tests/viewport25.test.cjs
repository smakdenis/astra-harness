const test=require('node:test'),assert=require('node:assert/strict')
const {siteWidthIssues,siteContrastIssues,siteSvgIssues}=require('../package/project/.opencode/plugins/astra-auto/viewport.ts')
const page=(css,content='<div class="visual"></div>')=>'<style>'+css+'</style><body>'+content+'</body>'
test('only a surplus SVG closing tag gets a hint, with the original line number',()=>{
 const good='<svg>\r\n<svg viewBox="0 0 1 1"/><SVG><path/></SVG>\r\n</svg>\r\n<nav>Links</nav>'
 assert.deepEqual(siteSvgIssues(good),[])
 const hints=siteSvgIssues(good+'\r\n  </svg>\r\n</svg>')
 assert.equal(hints.length,1)
 assert.match(hints[0],/Строка 5.*лишний <\/svg>/)
})
test('ignore SVG in raw text, quoted attributes, CDATA and comments without shifting lines',()=>{
 const page=['<script type="module">throw Error("</svg>")</script>','<style>b{content:"</svg>"}</style>','<textarea></svg></textarea>','<!-- <svg> -->','<div data-text="> </svg>"></div>',"<svg><![CDATA[</svg>]]></svg>"].join('\n')
 assert.deepEqual(siteSvgIssues(page),[])
 assert.match(siteSvgIssues(page+'\n</SVG >')[0],/Строка 7/)
 for(const partial of ['<svg>','<script>','<style>','<textarea>','<!--','<a title="',' '.repeat(500000)]){
  assert.deepEqual(siteSvgIssues(partial+'</svg>'),[])
 }
})
test('minimum block size transfers through the preferred ratio on small screens',()=>{
 const css='.visual{display:grid;aspect-ratio:640/290;min-height:146px}'
 const errors=siteWidthIssues(page(css))
 assert.equal(errors.length,1)
 assert.match(errors[0],/320px.*\.visual.*322px/)
 for(const fix of ['width:100%','max-width:100%','aspect-ratio:auto','min-height:0']){
  assert.deepEqual(siteWidthIssues(page(css+'@media(max-width:375px){.visual{'+fix+'}}')),[])
 }
})
test('only present selectors at the appropriate breakpoint yield width warnings',()=>{
 const css='.gone{width:4096px}.visual{width:90%}/* .visual{width:999px} */'
 assert.deepEqual(siteWidthIssues(page(css)),[])
 for(const width of [320,390,768,1440]){
  const m='@media screen and (min-width: '+width+'px) and (max-width:'+width+'px)'
  const narrow=m+'{.unused,.visual{min-width:'+(width+20)+'px}}'
  assert.match(siteWidthIssues(page(css+narrow))[0],new RegExp('^При '+width+'px'))
 }
 assert.deepEqual(siteWidthIssues(page(css+'@media print{.visual{min-width:2000px}}')),[])
 assert.deepEqual(siteWidthIssues(page('.visual{width:1600px;max-width:100%}')),[])
 assert.deepEqual(siteWidthIssues(page('.visual{width:1600px;position:absolute}')),[])
})
test('do not interpret templates, script contents, unused CSS or HTML comments as page layout',()=>{
 const css='.visual{width:640px}'
 const decoy=page(css)
 assert.deepEqual(siteWidthIssues(page(css,'<template>'+decoy+'</template><!--'+decoy+'--><script>throw Error("'+decoy+'")</script>')),[])
 assert.deepEqual(siteWidthIssues(page(css,'<svg class="visual"></svg>')),[])
 assert.match(siteWidthIssues(page(css))[0],/width:640px/)
})
test('readback and writer receive the same non-blocking CSS counterexample',()=>{
 const {siteMessages,siteReviewText,localSiteChecks}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 const text='<html><style>.visual{aspect-ratio:640/290;min-height:146px}</style><body><main id="hero" class="visual"></main><script>void 0</script></body></html>'
 const proof={observedFiles:[{path:'demo.html',text,sha256:'sha'}]}
 const checks=localSiteChecks(proof,()=>{})
 assert.equal(checks.inline,true)
 assert.deepEqual(checks.errors,[])
 assert.match(checks.hints[0],/320px.*322px/)
 assert(siteReviewText([], 'done',proof,[],checks).includes(checks.hints[0]))
 const receipt={role:'tool',content:[{type:'tool-result',name:'patch',id:'w',result:{type:'text',value:'saved'}}]}
 const wrap=m=>siteMessages(m,new Set(),undefined,new Map([['w',checks.hints[0]]]))
 const once=wrap([receipt])
 assert(once[0].content[0].result.value.includes(checks.hints[0]))
 assert.deepEqual(wrap(once),once)
})
test('the early stop follows confirmed progress and keeps the final safety margin',()=>{
 const {siteCloseAt}=require('../package/project/.opencode/plugins/astra-auto/core.ts')
 assert.equal(siteCloseAt(480,450,600,1800),930)
 assert.equal(siteCloseAt(930,350,600,1800),930)
 assert.equal(siteCloseAt(930,1600,600,1800),1680)
})
test('a gradient hint uses the weakest explicit stop and disappears after darkening it',()=>{
 const controls='<a class="action" href="#">Подготовить заявку <span></span></a><button class="action">Скопировать</button>'
 const check=stops=>siteContrastIssues(page('button{background:none}.action{color:white;background:linear-gradient(110deg, '+stops+')}',controls))
 const hints=check('#fa4020, #dd3019')
 assert.equal(hints.length,1)
 assert.match(hints[0],/Проверь контраст.*\.action.*3\.61:1.*4\.5:1/)
 assert.deepEqual(check('#da2e14, #ca240e'),[])
 assert.equal(check('black, #fff 50%, #000').length,1)
})
test('opaque text and control backgrounds use relative luminance and explicit overrides',()=>{
 const button='<button id="submit" class="cta">Save</button>'
 const css='button{background-color:#fff;color:#777}'
 assert.match(siteContrastIssues(page(css,button))[0],/4\.48:1/)
 assert.deepEqual(siteContrastIssues(page(css+'.cta{color:#767676}',button)),[])
 assert.deepEqual(siteContrastIssues(page('#submit{color:black}'+css,button)),[])
 assert.equal(siteContrastIssues('<a href="#" style="color:black;background:#333">Go</a>').length,1)
})
test('unknown paint, non-text controls, unused and non-page styles give no contrast hint',()=>{
 const control='<button class="cta">Save</button>',css='.cta{color:white;background:white}'
 for(const bg of ['transparent','#ffff','#ffffffaa','var(--bg)','url(pic.png) white','linear-gradient(white, var(--bg))','linear-gradient(white,#fff0)']){
  assert.deepEqual(siteContrastIssues(page('.cta{color:white;background:'+bg+'}',control)),[])
 }
 for(const content of ['<div class="cta">Save</div>','<button class="cta"></button><button>Other</button>','<button class="cta"><img alt="Save"></button>','<svg><a class="cta">Label</a></svg>','<!--'+control+'--><template>'+control+'</template><script>throw Error("'+control+'")</script>']){
  assert.deepEqual(siteContrastIssues(page(css,content)),[])
 }
 for(const extra of ['background-image:url(bg.png)','opacity:.6','display:none','color:inherit']){
  assert.deepEqual(siteContrastIssues(page(css+'.cta{'+extra+'}',control)),[])
 }
 assert.deepEqual(siteContrastIssues(''),[])
 assert.deepEqual(siteContrastIssues(page(css,control)+' '.repeat(500000)),[])
})
