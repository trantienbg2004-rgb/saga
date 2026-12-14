import test from 'node:test'
import assert from 'node:assert/strict'
import { isUnsafePhotoMetadata, verifyRealPhoto, VISION_FILTER_SCHEMA } from '../wiki/batch-media.mjs'

test('isUnsafePhotoMetadata blocks real gore, executions, and explicit sexual/nude photography', () => {
  assert.equal(isUnsafePhotoMetadata('War casualties and dead bodies on battlefield'), true)
  assert.equal(isUnsafePhotoMetadata('Public execution beheading historical photo'), true)
  assert.equal(isUnsafePhotoMetadata('Explicit sexual photography Category:Nudity'), true)
  assert.equal(isUnsafePhotoMetadata('Human genitalia clinical closeup'), true)
  assert.equal(isUnsafePhotoMetadata('Nude photography studio portrait'), true)
})

test('isUnsafePhotoMetadata does NOT false-positive on safe science/history/classical art', () => {
  assert.equal(isUnsafePhotoMetadata('Hanging Gardens of Babylon ancient architecture'), false)
  assert.equal(isUnsafePhotoMetadata('Red blood cells under microscope'), false)
  assert.equal(isUnsafePhotoMetadata('Naked-eye astronomy night sky Milky Way'), false)
  assert.equal(isUnsafePhotoMetadata('Robin redbreast bird on branch'), false)
  assert.equal(isUnsafePhotoMetadata('Michelangelo David marble sculpture museum Category:Nudity'), false)
  assert.equal(isUnsafePhotoMetadata('Renaissance oil on canvas painting in museum Category:Nudity'), false)
  assert.equal(isUnsafePhotoMetadata('World War II soldiers crossing bridge historical photograph'), false)
})

test('verifyRealPhoto rejects unsafe content metadata before editorial selection', () => {
  const res = verifyRealPhoto(
    { fileTitle: 'File:War_casualties_dead_bodies.jpg', caption: 'Dead bodies after battle' },
    {
      imageinfo: [{
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/War_casualties_dead_bodies.jpg',
        descriptionurl: 'https://commons.wikimedia.org/wiki/File:War_casualties_dead_bodies.jpg',
        mime: 'image/jpeg',
        width: 1200,
        height: 800,
        extmetadata: {
          LicenseShortName: { value: 'Public domain' },
          Artist: { value: 'Archive' },
          ImageDescription: { value: 'War casualties and dead bodies' },
          Categories: { value: 'War casualties' },
        },
      }],
    },
  )
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'blocked-unsafe-content')
})

test('VISION_FILTER_SCHEMA supports unsafe_content rejectType', () => {
  const rejectEnum = VISION_FILTER_SCHEMA.properties.decisions.items.properties.rejectType.enum
  assert.ok(rejectEnum.includes('unsafe_content'))
})
