import { Option, Schema } from 'effect';
import { describe, expect, it } from 'vitest';
import { BrandID, VisibleString } from '../test/fixtures.ts';
import { FormSchema } from './schema/index.ts';
import { PickOrNew } from './pickOrNew.ts';

const Item = Schema.Struct({
  name: VisibleString,
  brand: Schema.optional(PickOrNew(BrandID, VisibleString)),
});
const ItemForm = Item.pipe(
  FormSchema.fromStruct((f) => ({ ...f, brand: f.brand.pipe(FormSchema.whole()) }))
);

const name = Schema.decodeSync(VisibleString)('Ketchup');
const id = Schema.decodeSync(BrandID)('44444444-4444-4444-8444-444444444444');

describe('PickOrNew as one form value', () => {
  it('is one Option in the Input, empty until picked', () => {
    expect(FormSchema.empty(ItemForm).brand).toStrictEqual(Option.none());
  });

  it.each([
    ['a picked id', { _tag: 'Picked', id } as const],
    [
      'a name to create',
      { _tag: 'New', name: Schema.decodeSync(VisibleString)('Milica') } as const,
    ],
  ])('round trips %s', (_, brand) => {
    const input = Schema.encodeSync(ItemForm)({ name, brand });
    expect(input.brand).toStrictEqual(Option.some(brand));
    expect(Schema.decodeSync(ItemForm)(input)).toStrictEqual({ name, brand });
  });

  it('decodes an unpicked brand to an absent key', () => {
    const input = { ...FormSchema.empty(ItemForm), name: Option.some(name) };
    expect(Schema.decodeSync(ItemForm)(input)).toStrictEqual({ name });
  });

  it('uses a default non-empty name schema when none is passed', () => {
    const Simple = PickOrNew(BrandID);
    expect(Schema.decodeSync(Simple)({ _tag: 'New', name: 'Milica' })).toStrictEqual({
      _tag: 'New',
      name: 'Milica',
    });
    expect(() => Schema.decodeSync(Simple)({ _tag: 'New', name: '   ' })).toThrow();
  });
});
