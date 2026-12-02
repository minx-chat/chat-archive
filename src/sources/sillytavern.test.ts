import { describe, expect, it } from 'vitest';
import { parseSillyTavern } from './sillytavern';

const header = { user_name: 'unused', character_name: 'unused', chat_metadata: {} };
const user = { name: 'Jules', is_user: true, mes: 'The map is ready.' };
const bot = { name: 'Ash', is_user: false, mes: 'I marked the bridge.' };
const file = new File([], 'Bridge walk.jsonl');

function read(values: unknown[]) {
  return parseSillyTavern(values.map((value, index) => ({ value, line: index + 1 })), file, 'digest');
}

describe('synthetic SillyTavern exports', () => {
  it('keeps physical order, dates, duplicate records and the role of a hidden user', () => {
    const row = { ...user, id: 8, send_date: '2032-07-03', is_system: true };
    const input = [header, row, row, { ...bot, send_date: '2032-07-01', gen_id: 5 }];
    const chat = read(input);
    expect(chat.solo).toBe(true);
    expect(chat.title).toBe('Bridge walk');
    expect(chat.turns.map(t => [t.name, t.time, t.role, t.hidden === true])).toEqual([
      ['Jules', '2032-07-03', 'user', true],
      ['Jules', '2032-07-03', 'user', true],
      ['Ash', '2032-07-01', 'assistant', false],
    ]);
    expect(chat.turns[0].id).not.toBe(chat.turns[1].id);
    expect(chat.turns[1].sourceRecordId).toBe('8');
    expect(read(input).turns.map(t => t.id)).toEqual(chat.turns.map(t => t.id));
    expect(chat.experimental).toBe(true);
  });

  it('reads real-name legacy headers and flags a differing display override', () => {
    const chat = read([{ user_name: 'Jules', character_name: 'Ash' }, user,
      { ...bot, extra: { display_text: 'A painted bridge.', extension_example: 9 } }]);
    expect(chat.solo).toBe(true);
    expect(chat.turns[1].displayText).toBe('A painted bridge.');
    expect(chat.turns[1].text).toBe(bot.mes);
    expect(chat.warnings.join(' ')).toMatch(/line 3.+display/i);
    expect(chat.warnings.join(' ')).not.toContain('painted bridge');
  });

  it('does not silently merge multiturn persona names, multiple characters or group data', () => {
    expect(read([header, user, { ...user, name: 'Mira' }, bot]).turns[1].role).toBe('user');
    expect(read([header, user, { ...user, name: 'Mira' }, bot]).solo).toBe(false);
    expect(read([header, user, bot, { ...bot, name: 'Reed' }]).solo).toBe(false);
    expect(read([{ ...header, chat_metadata: { group_id: '42' } }, user, bot]).solo).toBe(false);
    expect(read([header]).solo).toBe(false);
    expect(read([header, bot]).solo).toBe(false);
    expect(read([header, { ...user, name: '' }, bot]).solo).toBe(false);
    expect(read([header, { ...user, name: '' }, bot]).turns[0].name).not.toBe('unused');
  });

  it('keeps explicitly identified non-dialogue records separate from hidden speakers', () => {
    const other = (type: string) => ({ ...bot, name: 'Voice', is_system: true, extra: { type } });
    const chat = read([header, user, bot, other('narrator'), other('comment'), other('system')]);
    expect(chat.turns.map(t => t.role)).toEqual(['user', 'assistant', 'other', 'other', 'other']);
    expect(chat.solo).toBe(true);
  });

  it('preserves checkpoint labels as unresolved relationships distinct from swipes', () => {
    const chat = read([{ ...header, chat_metadata: { main_chat: 'Companion' } }, user,
      { ...bot, extra: { bookmark_link: 'New path' } }]);
    expect(chat.links).toEqual([
      { kind: 'parent', label: 'Companion' },
      { kind: 'checkpoint', label: 'New path', turnId: chat.turns[1].id },
    ]);
  });

  it('keeps swipe photos owned by their variant and reconciles repeated active metadata by occurrence', () => {
    const active = { media: [{ type: 'image', url: 'bridge.png' }, { type: 'image', url: 'bridge.png' }] };
    const chat = read([header, user, {
      ...bot, mes: 'Two angles.', swipes: ['One angle.', 'Two angles.'], swipe_id: 1, extra: active,
      swipe_info: [
        { send_date: 'Monday', extra: { image: 'other.png' } },
        { send_date: 'Tuesday', extra: active },
      ],
    }]);
    expect(chat.turns).toHaveLength(2);
    const reply = chat.turns[1];
    expect(reply.variant).toBe(1);
    expect(reply.variants).toEqual(['One angle.', 'Two angles.']);
    expect(reply.variantTimes).toEqual(['Monday', 'Tuesday']);
    expect(reply.time).toBe('Tuesday');
    expect(reply.photos.filter(p => p.variant === 0)).toHaveLength(1);
    expect(reply.photos.filter(p => p.variant === 1)).toHaveLength(2);
    expect(new Set(reply.photos.map(p => p.id)).size).toBe(3);
    expect(chat.warnings.join(' ')).not.toMatch(/different attachments/i);
  });

  it('keeps the saved date when the selected swipe has a different date', () => {
    const chat = read([header, user, { ...bot, send_date: 'Monday', swipe_id: 0, swipes: [bot.mes],
      swipe_info: [{ send_date: 'Tuesday' }] }]);
    expect(chat.turns[1].time).toBe('Monday');
    expect(chat.turns[1].variantTimes).toEqual(['Tuesday']);
    expect(chat.warnings.join(' ')).toMatch(/line 3.+date/i);
  });

  it('keeps a snapshot-only attachment even when another swipe references the same file', () => {
    const extra = { image: 'view.png' };
    const chat = read([header, user, { ...bot, swipes: ['Earlier', bot.mes], swipe_id: 1,
      swipe_info: [{ extra }, { extra }] }]);
    expect(chat.turns[1].photos.map(p => p.variant).sort()).toEqual([0, 1]);
  });

  it('keeps the saved message separate when the declared swipe disagrees or its index is invalid', () => {
    const row = { ...bot, swipes: ['Another path.'], extra: { image: 'saved.png' },
      swipe_info: [{ extra: { image: 'alternative.png' } }] };
    for (const swipe_id of [0, 7, -1]) {
      const chat = read([header, user, { ...row, swipe_id }]);
      const reply = chat.turns[1];
      expect(reply.text).toBe(bot.mes);
      expect(reply.variant).toBeUndefined();
      expect(reply.sourceSwipeId).toBe(swipe_id);
      expect(reply.variants).toEqual(['Another path.']);
      expect(reply.photos.map(p => [p.locator, p.variant])).toEqual([
        ['saved.png', undefined], ['alternative.png', 0],
      ]);
      expect(chat.warnings.join(' ')).toMatch(/line 3.+swipe/i);
    }
  });

  it('retains mixed media and photo-only turns, leaving prose without inferred slots', () => {
    const chat = read([header, { ...user, mes: 'Could I see a photograph?' },
      { ...bot, mes: '', extra: { image: 'map.png', video: 'map.mp4' } }]);
    expect(chat.turns[0].photos).toHaveLength(0);
    expect(chat.turns[1].text).toBe('');
    expect(chat.turns[1].photos.map(p => p.locator)).toEqual(['map.png']);
    expect(chat.turns[1].attachments?.map(p => p.kind)).toEqual(['video']);
  });

  it('rejects invalid headers and middle rows with the physical line and no dialogue in diagnostics', () => {
    expect(() => read([{ random: 2 }, user])).toThrow(/header/i);
    expect(() => read([header, { ...user, is_user: 'false', mes: 'PRIVATE' }, bot])).toThrow(/line 2/i);
    expect(() => read([header, { ...user, is_user: 'false', mes: 'PRIVATE' }, bot])).not.toThrow(/PRIVATE/);
    expect(() => parseSillyTavern([{ line: 1, value: header }, { line: 9, value: null }], file, 'digest'))
      .toThrow(/line 9/i);
  });
});
