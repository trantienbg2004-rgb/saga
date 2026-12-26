import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const app=fs.readFileSync('src/App.jsx','utf8'),css=fs.readFileSync('src/App.css','utf8')

test('reading level and read-aloud buttons share a non-overlapping semantic header',()=>{
 assert.match(app,/<header className="topbar lore-reader-topbar">/)
 assert.match(app,/saga-toolbar-story/)
 assert.match(app,/saga-toolbar-audio/)
 assert.match(css,/\.saga-toolbar-story\s*\{[^}]*min-width:0;[^}]*white-space:normal;[^}]*overflow-wrap:break-word;/s)
 assert.match(css,/\.saga-news-level\s*\{[\s\S]*?position:static!important/)
 assert.equal((app.match(/aria-label=(?:"Read aloud"|\{[^}]*'Read aloud'[^}]*\})/g)||[]).length,1)
 assert.ok(app.includes('Image license ↗'))
 assert.ok(app.includes('dailyLoreWords'))
})
