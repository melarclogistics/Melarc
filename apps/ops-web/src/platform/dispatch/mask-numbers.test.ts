import { describe, expect, it } from 'vitest';

import { maskPhoneNumbers } from './mask-numbers';

/**
 * The rule the judges of the planning and run screens apply to the free text of a parcel (B9-07). It is the API's own (`test/mask-numbers-mirror.test.ts` holds the two equal), so these are the
 * cases of a name or an address of a restricted staff display: a number typed in any way is masked to its last three digits and nothing of a normal place is.
 */
describe('a number typed into the words of a parcel', () => {
  // Break caught: a number typed into a recipient's name, a landmark or an address read off a list, a run's page, a dialog or the label of a control because only the dedicated number was taken out.
  it.each([
    ['a local number', 'Ama Mensah 0244123456', 'Ama Mensah *******456'],
    ['slashes between the groups', 'Ama Mensah 024/412/3456', 'Ama Mensah *******456'],
    [
      'repeated spaces between the groups',
      'Call 024    412     3456 first',
      'Call *******456 first',
    ],
    ['a wide gap of tabs and spaces', 'Call 024\t \t412 \t 3456 first', 'Call *******456 first'],
    [
      'the international number',
      'Opposite the mosque, +233 24 412 3456',
      'Opposite the mosque, *********456',
    ],
    ['hyphens and brackets', 'Kofi (024) 412-3456', 'Kofi (*******456'],
    ['full-width digits', 'Efua ０２４４１２３４５６', 'Efua *******456'],
    ['two numbers', 'Ama 0244123456 / Kofi 0201234567', 'Ama *******456 / Kofi *******567'],
  ])('is masked in %s', (_label, text, masked) => {
    expect(maskPhoneNumbers(text)).toBe(masked);
  });

  // Break caught: a mask so wide that a place cannot be read: a house number, a plot, a floor, a time, a date, an amount, the code of an order.
  it.each([
    ['a house and a street', 'House 12, Oxford Street, Osu'],
    ['a plot and a block', 'Plot 4 Block 7, Spintex Road'],
    ['a floor and a room', 'Office Tower, fourth floor, room 12 - 14'],
    ['a time and a date', 'Deliver on 2026-12-20 at 10:30'],
    ['an amount', 'Pay GHS 35.00 at the door'],
    ['the code of an order', 'Order ACC-OR-E5VMPB'],
    ['a digital address', 'GA-123-4567 near the market'],
    ['words only', 'The shop at the corner'],
    ['nothing', ''],
  ])('keeps %s', (_label, text) => {
    expect(maskPhoneNumbers(text)).toBe(text);
  });

  // Break caught: a text masked twice (the API's list masks it, then the judge does) turned into something else.
  it('is the same when it is applied again', () => {
    const once = maskPhoneNumbers('Ama 024/412/3456, GA-123-4567');
    expect(maskPhoneNumbers(once)).toBe(once);
  });
});
