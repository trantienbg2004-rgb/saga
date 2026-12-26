import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {photoLabel} from '../../src/lib/photoPresentation.js'

test('toolbar keeps the section label while every news page shows its complete headline',()=>{
 const css=fs.readFileSync('src/App.css','utf8')
 const app=fs.readFileSync('src/App.jsx','utf8')
 assert.match(css,/\.lore-editorial-v5 \.reader-gesture \.article-heading-continued \{\s*display:block;\s*min-height:/)
 assert.match(css,/\.lore-editorial-v5 \.reader-gesture \.article-heading\.article-heading-continued \.deck \{display:none\}/)
 assert.match(app,/const topicLabel = shortCategoryLabel\(readerSection\(item\)\)/)
 assert.match(app,/className="saga-toolbar-story" title=\{topicLabel\}>\{topicLabel\}/)
 assert.match(app,/pageNumber > 0 && item\.contentType !== 'news' \? 'article-heading-continued' : ''/)
 assert.ok(!app.includes('<div className="eyebrow">{readerSection(item)}</div>'))
})

test('visible photo descriptions are concise while full source captions remain intact',()=>{
 const page={image:'https://upload.wikimedia.org/wikipedia/commons/a/a.jpg',caption:'Illustrative image: Secretary of State Andrew Mitchell speaking to Bangladeshi migrant workers in Tunisia while visiting a refugee support center in the southern region of the country 5499005871',imageProvenance:{credit:'Original photographer',license:'CC BY 4.0'}}
 assert.ok(photoLabel(page).startsWith('Secretary of State'))
 assert.ok(photoLabel(page).length<=72)
 assert.ok(photoLabel(page).endsWith('…'))
 assert.ok(!/illustrat/i.test(photoLabel(page)))
 assert.ok(!photoLabel(page).includes('5499005871'))
 assert.match(page.caption,/Bangladeshi migrant workers/)
 assert.equal(page.imageProvenance.credit,'Original photographer')
 assert.equal(photoLabel({image:page.image,caption:'Illustrative image: Damage in Gaza Strip during the October 2023 - 29'}),'Damage in Gaza Strip, October 2023')
 assert.equal(photoLabel({image:page.image,caption:'Location of Cambodia and Bangladesh. Image via Wikipedia by TUBS.'}),
  'Location of Cambodia and Bangladesh')
 assert.equal(photoLabel({image:page.image,caption:'Illustrative image: From the documentary Public Affairs Today. Secretary of State Andrew Mitchell speaks to workers in Tunisia.'}),
  'Secretary of State Andrew Mitchell speaks to workers in Tunisia')
 assert.equal(photoLabel({image:page.image,caption:'National parks often allow protected species to flourish. Pictured are alpine ibexes (Capra ibex) in the Gran Paradiso National Park, Piedmont, Italy. The ibex population increased tenfold since the area was declared a national park in 1922.'}),
  'Alpine ibexes in the Gran Paradiso National Park, Piedmont, Italy')
 assert.equal(photoLabel({image:page.image,caption:'Hypothetical reconstruction of the mechanism of Antikythera at the Kotsanas Museum of Ancient Greek Technology.'}),
  'Antikythera mechanism at the Kotsanas Museum of Ancient Greek Technology')
 const css=fs.readFileSync('src/App.css','utf8')
 const app=fs.readFileSync('src/App.jsx','utf8')
 assert.match(css,/font:700 clamp\(23px,3\.4dvh,30px\)\/1\.08 Georgia,'Times New Roman',serif/)
 assert.match(css,/\.lore-editorial-v5 \.reader-gesture \.article-media \.lore-photo-caption \{\s*display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2;/)
 assert.match(css,/max-width:min\(100%,420px\); max-height:2\.9em; overflow:hidden;/)
 assert.match(css,/@media\(max-width:600px\) \{\s*\.lore-editorial-v5 \.reader-gesture \.article-heading h1,[\s\S]*?font-size:clamp\(22px,6\.2vw,26px\)/)
 assert.match(css,/\.lore-lightbox-close\s*\{[^}]*border:0; border-radius:0;[^}]*background:transparent/s)
 assert.match(app,/mediaBounds\.bottom <= safeBottom/)
 assert.match(app,/const safeBottom = Math\.min\(pagerBounds\.top, fixture\.getBoundingClientRect\(\)\.bottom\) - 12/)
})
