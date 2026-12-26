import test from 'node:test'
import assert from 'node:assert/strict'
import {parseWikipediaHtmlSections} from '../wiki/source.mjs'

const link=n=>`<a href="/wiki/File:${n}.jpg"><img alt="${n}" width="200" height="150"></a>`
const text='Builders raised the long stone hall beside the river while other workers cut heavy blocks and carried them slowly up the steep hill every day.'

test('gallery and multiple-image photos keep their own caption and section, and one gallery cannot fill the pool',()=>{
 const html=`<div class="mw-parser-output"><p>${text}</p><div class="mw-heading2"><h2>Halls</h2></div><p>${text}</p>
 <ul class="gallery">${Array.from({length:20},(_,i)=>`<li class="gallerybox"><div class="thumb">${link('Hall_'+i)}</div><div class="gallerytext">Hall number ${i}</div></li>`).join('')}</ul>
 <div class="thumb tmulti"><div class="tsingle">${link('North')}<div class="thumbcaption">North door</div></div><div class="tsingle">${link('South')}<div class="thumbcaption">South door</div></div></div></div>`
 const parsed=parseWikipediaHtmlSections(html,{sourceTitle:'Hall'})
 const figures=parsed.sections.flatMap(s=>s.embeddedImages)
 assert.deepEqual(figures.map(f=>f.caption),['Hall number 0','Hall number 1','Hall number 2','Hall number 3','Hall number 4','Hall number 5','North door','South door'])
 assert.ok(figures.every(f=>f.sectionHeading==='Halls'))
})
