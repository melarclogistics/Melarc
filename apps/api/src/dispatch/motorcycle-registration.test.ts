import { describe, expect, it } from 'vitest';

import { normalRegistration } from './motorcycle-registration.js';

describe('a motorcycle registration', () => {
  // Break caught: one bike kept as two because of spacing or case, or free text accepted as a bike.
  it('is one bike however it is typed', () => {
    for (const typed of ['GR-1234-20', 'gr 1234 20', 'Gr.1234/20']) {
      expect(normalRegistration(typed), typed).toBe('GR123420');
    }
  });

  it('is nothing when too short or too long', () => {
    for (const typed of ['', ' - ', 'A', 'ABCDEFGHIJKLMNOPQ']) {
      expect(normalRegistration(typed), typed).toBeUndefined();
    }
  });
});
