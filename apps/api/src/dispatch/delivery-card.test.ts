import { describe, expect, it } from 'vitest';

import { deliveryCardOf, type DeliveryCardRow } from './delivery-card.js';
import { DELIVERY_CARD_SCHEMA } from './recipient-confirmation-schemas.js';

const row = (overrides: Partial<DeliveryCardRow> = {}): DeliveryCardRow => ({
  order_id: '5d6f1a1e-2f7b-4c43-9a51-1f2e3d4c5b6a',
  order_code: 'ACC-OR-ABCDEF',
  sender_name: 'Kofi Ventures',
  recipient_name: 'Ama Mensah',
  recipient_phone: '+233200000001',
  destination: { address: '12 Madina Estate', landmark: 'Blue gate' },
  refined_location_note: null,
  zone_name: 'Madina',
  committed_date: '2026-12-10',
  payer_intent: 'RECIPIENT_PAYS',
  recipient_minor: '3500',
  size_class: 'SMALL',
  is_high_value: false,
  is_serialized_goods: false,
  parcel_photo_evidence_id: null,
  ...overrides,
});

describe('the call card (openapi.yaml DeliveryCard; the Product Owner, 6 December 2026)', () => {
  // Break caught: a card that shows the fee instead of what the rider collects, or that says a sender-paid parcel has money due.
  it('says who pays, what the rider collects at the door and whether anything is due', () => {
    expect(deliveryCardOf(row())).toMatchObject({
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
    });
    expect(
      deliveryCardOf(row({ payer_intent: 'SENDER_PAYS_FULL', recipient_minor: '0' })),
    ).toMatchObject({ payer: 'SENDER', amount_due_minor: 0, payment_state: 'NOTHING_DUE' });
    expect(deliveryCardOf(row({ payer_intent: 'SPLIT', recipient_minor: '1200' }))).toMatchObject({
      payer: 'SPLIT',
      amount_due_minor: 1200,
      payment_state: 'DUE_AT_DOOR',
    });
    // A split whose recipient's portion came to nothing still says who the arrangement names, and that nothing is due.
    expect(deliveryCardOf(row({ payer_intent: 'SPLIT', recipient_minor: '0' }))).toMatchObject({
      payer: 'SPLIT',
      amount_due_minor: 0,
      payment_state: 'NOTHING_DUE',
    });
  });

  // Break caught: a flag dropped (a high-value parcel handled as an ordinary one) or invented.
  it('names the handling the parcel needs, and none where nothing special applies', () => {
    expect(deliveryCardOf(row()).handling_flags).toEqual([]);
    expect(
      deliveryCardOf(row({ is_high_value: true, is_serialized_goods: true })).handling_flags,
    ).toEqual(['HIGH_VALUE', 'SERIALIZED_GOODS']);
    expect(deliveryCardOf(row({ is_serialized_goods: true })).handling_flags).toEqual([
      'SERIALIZED_GOODS',
    ]);
  });

  // Break caught: a member of the stored place the contract does not name reaching the rider.
  it('shows the place as the contract names it, and nothing else of what the order stores', () => {
    const card = deliveryCardOf(
      row({
        destination: {
          address: '12 Madina Estate',
          landmark: 'Blue gate',
          map_link: 'https://maps.example/x',
          latitude: 5.67,
          longitude: -0.17,
          internal_note: 'never shown',
        },
      }),
    );
    expect(card.destination).toEqual({
      address: '12 Madina Estate',
      landmark: 'Blue gate',
      map_link: 'https://maps.example/x',
      latitude: 5.67,
      longitude: -0.17,
    });
  });

  // Break caught: a member that is not the contract's (the price, its components, the declared value) added to the card.
  it('carries exactly the members of the contract, and never a price', () => {
    const card = deliveryCardOf(
      row({ refined_location_note: 'Behind the church', parcel_photo_evidence_id: null }),
    );
    const named = Object.keys(DELIVERY_CARD_SCHEMA.properties ?? {});
    for (const key of Object.keys(card)) expect(named).toContain(key);
    expect(Object.keys(card).toSorted()).toEqual(named.toSorted());
    expect(JSON.stringify(card)).not.toMatch(/price|component|declared|carrier/i);
    expect(card.refined_location_note).toBe('Behind the church');
  });

  // Break caught: a card made up where the order says nothing sensible, instead of a server error that is seen.
  it('refuses to make up what the order does not say', () => {
    expect(() => deliveryCardOf(row({ payer_intent: 'SOMEONE_ELSE' }))).toThrow();
    expect(() => deliveryCardOf(row({ recipient_minor: '-5' }))).toThrow();
    expect(() => deliveryCardOf(row({ zone_name: null }))).toThrow();
    expect(() => deliveryCardOf(row({ destination: { landmark: 'no address' } }))).toThrow();
  });
});
