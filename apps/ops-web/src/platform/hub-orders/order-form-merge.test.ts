import { describe, expect, it } from 'vitest';

import { orderOf } from '../../test-support/orders-fixture';
import { amendPatchOf, mergeLatest, valuesOf, type OrderFormValues } from './order-form-model';
import { parseOrder, type OrderView } from './orders-shape';

/**
 * Run H, item 2 (the external review of Stage 7): an early order is saved with **exactly what the officer edited**. A name-only edit used to rebuild the recipient from the typed text and drop the saved map
 * link and coordinates; a reread that took a colleague's newer version left the form sending the older phone or address under it. Each break named below is one these tests catch.
 */
const PIN = {
  map_link: 'https://maps.example/?q=5.6037,-0.1870',
  latitude: 5.6037,
  longitude: -0.187,
};

function orderWith(
  location: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): OrderView {
  const base = orderOf('early') as { recipient: { location: Record<string, unknown> } };
  const parsed = parseOrder({
    ...base,
    recipient: { ...base.recipient, location: { ...base.recipient.location, ...location } },
    ...extra,
  });
  if (parsed === undefined) throw new Error('the order is not one the judge accepts');
  return parsed;
}

const pinned = () => orderWith(PIN);

describe('what an amendment sends of the recipient', () => {
  // Break caught: a name-only edit that sends `{ address, landmark }` and so drops the saved map link and both coordinates (the server replaces the recipient whole).
  it('keeps the saved map link and both coordinates when only the name changed', () => {
    const order = pinned();
    const initial = valuesOf(order);
    const patch = amendPatchOf(initial, { ...initial, name: 'Ama B. Mensah' }, order.recipient);
    expect(patch.recipient?.name).toBe('Ama B. Mensah');
    expect(patch.recipient?.location).toMatchObject({
      address: initial.address,
      ...PIN,
    });
  });

  it('keeps the pin when only the phone or only the landmark changed', () => {
    const order = pinned();
    const initial = valuesOf(order);
    for (const edit of [{ phone: '055 765 4321' }, { landmark: 'Behind the chapel' }]) {
      const patch = amendPatchOf(initial, { ...initial, ...edit }, order.recipient);
      expect(patch.recipient?.location).toMatchObject(PIN);
    }
  });

  // Break caught: a deliberately changed address that keeps the old pin, so the order holds an address in one place and a pin in another.
  it('drops the pin when the address was deliberately changed, so that the server places the new address itself', () => {
    const order = pinned();
    const initial = valuesOf(order);
    const patch = amendPatchOf(
      initial,
      { ...initial, address: '14 Madina Estate' },
      order.recipient,
    );
    expect(patch.recipient?.location).toEqual({
      address: '14 Madina Estate',
      ...(initial.landmark === '' ? {} : { landmark: initial.landmark }),
    });
  });

  // Break caught: a deliberate clear that is read as an omission (the landmark comes back) or an omission read as a clear.
  it('clears a landmark the officer emptied, and keeps one the officer did not touch', () => {
    const order = orderWith({ landmark: 'Near the market', ...PIN });
    const initial = valuesOf(order);
    const cleared = amendPatchOf(initial, { ...initial, landmark: '' }, order.recipient);
    expect(cleared.recipient?.location).toEqual({ address: initial.address, ...PIN });
    const untouched = amendPatchOf(initial, { ...initial, name: 'Ama B.' }, order.recipient);
    expect(untouched.recipient?.location).toMatchObject({ landmark: 'Near the market' });
  });

  it('says nothing of the recipient when none of its parts changed', () => {
    const order = pinned();
    const initial = valuesOf(order);
    expect(amendPatchOf(initial, { ...initial, sizeClass: 'MEDIUM' }, order.recipient)).toEqual({
      size_class: 'MEDIUM',
    });
  });
});

describe('what a colleague changed while the form was open', () => {
  const original = (): OrderFormValues => valuesOf(pinned());
  const colleague = (changes: Partial<OrderFormValues>): OrderFormValues => ({
    ...original(),
    ...changes,
  });

  // Break caught: the form that adopts the newer version and goes on sending the older phone under it, undoing the colleague's change.
  it('takes a colleague’s change to a field the officer did not touch, and keeps the officer’s change to another', () => {
    const typed = { ...original(), name: 'Ama B. Mensah' };
    const merged = mergeLatest(original(), typed, colleague({ phone: '055 765 4321' }));
    expect(merged.values.name).toBe('Ama B. Mensah');
    expect(merged.values.phone).toBe('055 765 4321');
    expect(merged.conflicts).toEqual({});
  });

  it('takes a colleague’s address when the officer changed only the name, and the patch then carries the colleague’s pin', () => {
    const moved = orderWith({
      address: '9 Spintex Road',
      map_link: 'https://maps.example/?q=spintex',
    });
    const typed = { ...original(), name: 'Ama B. Mensah' };
    const merged = mergeLatest(original(), typed, valuesOf(moved));
    expect(merged.values.address).toBe('9 Spintex Road');
    const patch = amendPatchOf(valuesOf(moved), merged.values, moved.recipient);
    expect(patch.recipient?.location).toMatchObject({
      address: '9 Spintex Road',
      map_link: 'https://maps.example/?q=spintex',
    });
    expect(patch.recipient?.name).toBe('Ama B. Mensah');
  });

  // Break caught: two officers changing the same field differently, the later save silently winning.
  it('does not choose between two different changes to the same field: it names both values', () => {
    const typed = { ...original(), phone: '020 111 2222' };
    const merged = mergeLatest(original(), typed, colleague({ phone: '055 765 4321' }));
    expect(merged.conflicts).toEqual({ phone: { saved: '055 765 4321', typed: '020 111 2222' } });
    // What was typed is kept until the officer chooses.
    expect(merged.values.phone).toBe('020 111 2222');
  });

  it('is no conflict when both officers wrote the same thing', () => {
    const typed = { ...original(), phone: '055 765 4321' };
    expect(mergeLatest(original(), typed, colleague({ phone: '055 765 4321' })).conflicts).toEqual(
      {},
    );
  });

  it('asks the officer to choose again for a field the colleague changed once more', () => {
    const typed = { ...original(), phone: '020 111 2222' };
    const first = mergeLatest(original(), typed, colleague({ phone: '055 765 4321' }));
    // The officer has not chosen; the colleague changes it again, and the rebased original is the first change.
    const second = mergeLatest(
      colleague({ phone: '055 765 4321' }),
      first.values,
      colleague({ phone: '026 000 0000' }),
      first.conflicts,
    );
    expect(second.conflicts).toEqual({ phone: { saved: '026 000 0000', typed: '020 111 2222' } });
  });

  it('keeps a conflict that is still standing when the colleague changed nothing more', () => {
    const typed = { ...original(), phone: '020 111 2222' };
    const first = mergeLatest(original(), typed, colleague({ phone: '055 765 4321' }));
    const again = mergeLatest(
      colleague({ phone: '055 765 4321' }),
      first.values,
      colleague({ phone: '055 765 4321' }),
      first.conflicts,
    );
    expect(again.conflicts).toEqual(first.conflicts);
  });

  it('forgets the officer’s choice of a zone when the address it was chosen for was changed by the colleague', () => {
    const typed = { ...original(), zoneId: 'zone-1', zoneNote: 'Checked on the map' };
    const merged = mergeLatest(original(), typed, colleague({ address: '9 Spintex Road' }));
    expect(merged.values.address).toBe('9 Spintex Road');
    expect(merged.values.zoneId).toBeNull();
  });
});
