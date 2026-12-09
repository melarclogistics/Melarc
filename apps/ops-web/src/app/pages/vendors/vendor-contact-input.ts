/**
 * What a person types as a vendor's business contact, and what the server takes of it (SLICE-008): shared by the form that adds a vendor and by the dialog that corrects the contact, so that the two judge a phone and an
 * address alike. They refuse only what the server would refuse for certain; the server judges the rest and is shown at the field.
 */

/** The longest an email address can be (RFC 5321), and the longest a phone number can be written with the spaces people put in it. */
export const EMAIL_LIMIT = 320;
export const PHONE_LIMIT = 32;

/** An international number as a person writes it: spaces, hyphens, dots and brackets are allowed on the way in and not on the wire (the contract's shape: `+`, then 8 to 15 digits). */
const INTERNATIONAL = /^\+[1-9]\d{7,14}$/;
export const phoneOf = (typed: string): string => typed.replace(/[\s\-().]/g, '');
export const isPhone = (typed: string): boolean => INTERNATIONAL.test(phoneOf(typed));

/** An address as an address: something before its `@`, no blank in it, at most 320 characters. The server judges the rest and is shown at the field. */
export function isEmail(typed: string): boolean {
  const text = typed.trim();
  return (
    text.length >= 3 && text.length <= EMAIL_LIMIT && text.indexOf('@') > 0 && !/\s/.test(text)
  );
}
