import type { Secret } from '../config/secret.js';

/**
 * What the e-mail channel is built from when it is real: Resend's key (a secret, never printed) and what a message shows as its sender (the Product
 * Owner's choice of 5 December 2026: Resend). Pure values and pure judgements: nothing here reads the environment, the clock or a file.
 */
export interface ResendSettings {
  readonly apiKey: Secret;
  /** An address on a domain Resend has verified, alone or as `Name <address>`. */
  readonly from: string;
}

/** What a key of Resend's looks like to the settings: printable characters with no space. The provider alone judges whether it is a key. */
export const RESEND_API_KEY_PATTERN = /^[\x21-\x7e]{1,200}$/;

/** An address as the platform writes it: a plain local part, a dotted domain, no space, no angle bracket, no quote, at most 254 characters. */
export const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
export const ADDRESS_MAX_LENGTH = 254;

/** The name of a sender written as `Name <address>`: printable ASCII that begins with a letter or a digit, with no quote, bracket or line break. */
const SENDER_NAMED = /^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,63} <([^<>]+)>$/;

/** Whether an address is one the platform will send to: within the bounds of an address and of the characters it allows. */
export function isAddress(text: string): boolean {
  return text.length <= ADDRESS_MAX_LENGTH && ADDRESS.test(text);
}

/** Whether a sender is an address, alone or as `Name <address>`, within the bounds of an address. */
export function isSender(text: string): boolean {
  if (text.length > ADDRESS_MAX_LENGTH + 70) return false;
  const address = SENDER_NAMED.exec(text)?.[1] ?? text;
  return isAddress(address);
}
