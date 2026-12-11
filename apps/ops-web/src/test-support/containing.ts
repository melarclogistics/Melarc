/**
 * The text a matcher of jest-dom takes to say "contains this": `toHaveAccessibleDescription` and its kin accept a string (the whole text) or a
 * `RegExp`, and since 8.0 their types no longer take `expect.stringContaining(...)`, which is `any`. A pattern that matches the text anywhere,
 * with every character of it taken literally.
 */
export function containing(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}
