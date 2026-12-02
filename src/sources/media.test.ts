import { describe, expect, it } from 'vitest'
import { mediaRefs } from './media'

describe('inline image references', () => {
  it('recognizes images following inline emphasis, keeping quoted attributes opaque', () => {
    const text = 'Hi <em title="![example](attr.png)">friend</em> ![pic](private-photo-url)'
    const [ref] = mediaRefs(text, undefined, 'a')
    expect(ref.locator).toBe('private-photo-url')
    expect(text.slice(ref.start, ref.end)).toBe('![pic](private-photo-url)')
  })
  it('keeps exact UTF-16 offsets and separate instances for repeated images', () => {
    const text = '🌄 Start ![First](same.png) and ![Second](same.png "Sky")'
    const refs = mediaRefs(text, {}, 'turn4', 1)
    expect(refs.map(ref => [ref.label, ref.locator, ref.start, text.slice(ref.start, ref.end), ref.variant])).toEqual([
      ['First', 'same.png', 9, '![First](same.png)', 1],
      ['Second', 'same.png', 32, '![Second](same.png "Sky")', 1],
    ])
    expect(refs[0].id).not.toBe(refs[1].id)
    expect(mediaRefs(text, {}, 'turn4', 1)).toEqual(refs)
    expect(mediaRefs(text, {}, 'turn4', 2)[0].id).not.toBe(refs[0].id)
  })

  it('leaves examples, escaped tokens, ordinary links and plain words untouched', () => {
    const text = [
      'Can you send a photograph? [Image](one.png)',
      '\\![escape](a.png) and `![code](b.png)`',
      '~~~md','![fence](c.png)','~~~',
      '', '    ![indent](d.png)', '',
      '![real](folder/a(b).png)',
    ].join('\n')
    expect(mediaRefs(text, null, 'a').map(ref => ref.locator)).toEqual(['folder/a(b).png'])
  })

  it('does not invent references from partial or empty image destinations', () => {
    expect(mediaRefs('![wrong](unterminated\n![also wrong]()', {}, 'a')).toEqual([])
  })

  it('leaves image-like strings inside link titles and list code blocks as authored', () => {
    const text = [
      '[read](path "An example: ![test](private)")',
      '[guide]: /guide "![demo](private)"',
      '- ~~~md', '  ![code](private)', '  ~~~',
      '![real](public)',
    ].join('\n')
    expect(mediaRefs(text, {}, 'a').map(ref => ref.locator)).toEqual(['public'])
  })
})

describe('SillyTavern media metadata', () => {
  it('preserves repeated explicit placements, typed attachments, and files in source order', () => {
    const extra = {
      media: [
        { type: 'image', url: 's.png', title: 'Star' },
        { type: 'image', url: 's.png', title: 'Again' },
        { type: 'audio', url: 'voice.ogg' },
        { type: 'video', url: 'v.webm' },
      ],
      image: 's.png',
      files: [{ name: 'notes.txt', url: 'item/9' }],
      file: { name: 'notes.txt', url: 'item/9' },
    }
    const refs = mediaRefs('![Inline](s.png)', extra, '1')
    expect(refs.map(ref => [ref.kind, ref.placement, ref.locator])).toEqual([
      ['image', 'inline', 's.png'],
      ['image', 'attachment', 's.png'],
      ['image', 'attachment', 's.png'],
      ['audio', 'attachment', 'voice.ogg'],
      ['video', 'attachment', 'v.webm'],
      ['file', 'attachment', 'item/9'],
    ])
    expect(refs.map(ref => ref.id)).toEqual([...new Set(refs.map(ref => ref.id))])
  })

  it('marks gallery choices without discarding repeated choices or duplicating the active image', () => {
    const extra = { image_swipes: ['a.png', 'b.png', 'a.png'], image: 'b.png' }
    expect(mediaRefs('', extra, '1').map(ref => [ref.placement, ref.galleryIndex, ref.selected, ref.locator])).toEqual([
      ['gallery', 0, false, 'a.png'],
      ['gallery', 1, true, 'b.png'],
      ['gallery', 2, false, 'a.png'],
    ])
  })

  it('uses the saved gallery index without guessing when an index is invalid', () => {
    const extra = { media_display: 'gallery', media_index: 1, media: [
      { type: 'image', url: 'x' }, { type: 'image', url: 'y' },
    ] }
    expect(mediaRefs('', extra, '1').map(ref => [ref.galleryIndex, ref.selected])).toEqual([[0, false], [1, true]])
    expect(mediaRefs('', { ...extra, media_index: 8 }, '1').map(ref => ref.selected)).toEqual([undefined, undefined])
  })

  it('keeps optional legacy media inert, omitting unrecognized fields or empty locations', () => {
    const extra = { video: 'somewhere/cabin.mp4', file: { name: 'Schedule' }, image: '  ', profile: 'a.png', media: [null] }
    expect(mediaRefs('', extra, '1').map(ref => [ref.kind, ref.label, ref.locator])).toEqual([
      ['video', 'cabin.mp4', 'somewhere/cabin.mp4'],
      ['file', 'Schedule', undefined],
    ])
  })

  it('keeps separate modern file and media placements even when both have the same location', () => {
    const item = { url: 'shared', title: 'Same attachment', type: 'audio' }
    const refs = mediaRefs('', { media: [item], files: [item], file: item }, 'turn')
    expect(refs.map(ref => ref.locator)).toEqual(['shared', 'shared'])
  })
})
