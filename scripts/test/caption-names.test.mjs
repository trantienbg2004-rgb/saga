import test from 'node:test'
import assert from 'node:assert/strict'
import {formatCompleteCaption,unsupportedCaptionNames} from '../wiki/batch-media.mjs'

test('a caption names only what the photo record names and keeps the subject after an opening date',()=>{
 const record='Every year on March 17, Thailand celebrates Nai Khanom Tom day.'
 assert.deepEqual(unsupportedCaptionNames('Statue of Sukatanata in Lopburi',record),['Sukatanata','Lopburi'])
 assert.deepEqual(unsupportedCaptionNames("Thailand's Nai Khanom Tom day",record),[])
 assert.deepEqual(unsupportedCaptionNames('Fortress of Brac',"A fortress on Brač island"),[])
 assert.equal(formatCompleteCaption(record),'Thailand celebrates Nai Khanom Tom day')
})
