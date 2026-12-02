import { describe, expect, it } from 'vitest'
import { checkResidualPhotoMarkup } from './media-privacy'

const uri = 'https://photos.invalid/cabin(1)?id=private&size=full'
const known = new Set([uri, 'cabin.png'])
const check = (input: string) => checkResidualPhotoMarkup(input, known)

describe('known private photo addresses in leftover markup', () => {
  it.each([
    `before <IMG title="a > b" Src="${uri.replace('&', '&amp;')}"> after`,
    '<img\n alt="one"\n src=cabin.png>',
    '<picture><source srcset="public.png 1x, cabin.png 2x"></picture>',
    '<picture><source src="cabin.png"></picture>',
    '[guide]: public.png unexpected text ![nested [label]](cabin.png)',
    `look ![a [nested] label](<${uri}> "a [nested] title")`,
    `look ![alt](${uri} "unfinished title`,
    'picture ![alt][cABin]\n\n[Cabin]: <cabin.png> "Sky"',
    '[Cabin]:\n  cabin.png\n\n![cabin][]',
    '![the cabin]\n\n[THE   CABIN]: cabin.png',
    'An unmatched backtick: ` <img src="cabin.png">',
  ])('requires review for image markup in %s', text => {
    expect(() => check(text)).toThrow(/ambiguous.*photo|photo.*ambiguous/i)
  })

  it.each([
    `A URL I typed: ${uri}`,
    `[view my photo](<${uri}> "an example: ![pic](cabin.png)")`,
    `\\![escaped](${uri}) and \\<img src="cabin.png">`,
    'Examples `<img src=cabin.png>` and ``![nested [label]](cabin.png)``',
    'Example below:\n\n- ~~~markdown\n  ![nested [label]](cabin.png)\n  ~~~',
    'Example below:\n\n    <img src=cabin.png>',
    '[view the cabin][pic]\n\n[pic]: cabin.png',
    '[guide]: public.png "quoted ![nested [label]](cabin.png)"',
    '![not this photo][out]\n\n[out]: public.png\n[other]: cabin.png',
    '<em title="![example](cabin.png)">Here</em> cabin.png',
    '<!-- <img src="cabin.png"> -->',
    '<img src="public.png" alt="cabin.png">',
  ])('preserves authored text and unrelated references in %s', text => {
    expect(() => check(text)).not.toThrow()
  })

  it('rejects an oversized outgoing message before parsing markup', () => {
    expect(() => check('!['.repeat(1000000))).toThrow(/16,?000/)
  })
})
