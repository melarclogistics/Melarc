/**
 * Whether the free text of a note holds a **telephone number**, in any form a person in Ghana writes one (Run G1, Part 1, item 5; the Product Owner's decision of 24 November 2026).
 *
 * The audit log is append-only, so a number that reaches it cannot be taken out, and the screening it had recognised only international numbers with a plus. An officer naturally types "the right number is
 * 0244123456". The forms recognised, each possibly written in groups (`024 412 3456`, `024-412-3456`, `024.412.3456`, `(024) 412 3456`, `024/412/3456`, `024 - 412 - 3456`, with any dash), with full-width or
 * other scripts' digits and with characters that do not show between them:
 *
 * - the local number: ten digits that begin with `0`;
 * - the international number of Ghana: `233` and nine digits, with `+`, with `00` or with neither;
 * - any international number with a plus: `+` and eight to fifteen digits, the form the audit has always refused.
 *
 * **It looks at the digits a person wrote and nothing else**: a run of digits joined by at most five separators (space, dot, hyphen of any kind, slash, underscore, middle dot, bracket) is read as groups, and every stretch of whole groups is tried, so that two numbers
 * written one after the other with a single space (`0244123456 0201234567`) are found as well as one. A time (`10.30`), a date (`2026-11-24`), an amount (`1,000,000`, a comma ends a run), a count, the code of an order and
 * a number of any other length are not telephone numbers. Numbers written in words are not found: no text screening can say that, and the page tells the officer to leave the number out.
 *
 * It is for **notes**, the free text of a person. The facts of an event (identifiers, states, codes) keep the narrower screening: a hexadecimal identifier whose last segment happens to be all digits must never make the
 * ledger refuse an event.
 */
export function holdsPhoneNumber(text: string): boolean {
  // What does not show (zero-width spaces and joiners, the soft hyphen, variation selectors, fillers, the marks that combine with a digit) is no part of what a reader reads: it is read both ways, removed (so that digits it
  // separated run together) and as a space (so that a digit it keeps apart from a number does not join it), and the text holds a number if it does either way. Every dash is the hyphen.
  const invisible = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}]/gu;
  const folded = asciiDigits(text.normalize('NFKC')).replaceAll(/[\p{Pd}\u2212]/gu, '-');
  return (
    holdsNumber(folded.replaceAll(invisible, '')) || holdsNumber(folded.replaceAll(invisible, ' '))
  );
}

/** Whether the digits of text, already folded, make a telephone number. */
function holdsNumber(normalised: string): boolean {
  // Digits joined by up to five separators: a space, a dot, a hyphen, a slash, an underscore, a middle dot or a bracket (" - " and " / " are three, ") - (" five).
  for (const match of normalised.matchAll(/\+?\d(?:[\s().\-/_·]{0,5}\d)*/g)) {
    const run = match[0];
    const groups = run.match(/\d+/g) ?? [];
    for (let start = 0; start < groups.length; start += 1) {
      let digits = '';
      for (let end = start; end < groups.length; end += 1) {
        digits += groups[end] ?? '';
        if (digits.length > 15) break;
        // A number of another country is told by its plus, in front of the whole run.
        if (start === 0 && run.startsWith('+') && /^[1-9]\d{7,14}$/.test(digits)) return true;
        if (/^(?:00)?233\d{9}$/.test(digits) || /^0\d{9}$/.test(digits)) return true;
      }
    }
  }
  return false;
}

/**
 * The telephone numbers in a person's words, masked to their last three digits, for what a list shows (SLICE-002, Batch 8). The words are read as above (other scripts' digits, characters that do not show), with a
 * few more separators (comma, colon, semicolon, bar, hash, backslash). A number is what `holdsPhoneNumber` finds (a Ghanaian prefix for the local form), with `00` for a plus, and, conservatively, a Ghanaian mobile
 * written without its leading zero and an unbroken figure of nine digits or more. Dates, times, codes, amounts, digital addresses and masked hints stay.
 */
export function maskPhoneNumbers(text: string): string {
  const found = [
    ...numberSpans(foldedWithPlaces(text, '')),
    ...numberSpans(foldedWithPlaces(text, ' ')),
  ].toSorted((a, b) => a.from - b.from);
  const spans: { from: number; to: number }[] = [];
  for (const span of found) {
    const last = spans.at(-1);
    if (last !== undefined && span.from < last.to) last.to = Math.max(last.to, span.to);
    else spans.push({ ...span });
  }
  let masked = '';
  let at = 0;
  for (const span of spans) {
    const digits = asciiDigits(text.slice(span.from, span.to).normalize('NFKC')).replaceAll(
      /\D/g,
      '',
    );
    masked +=
      text.slice(at, span.from) + '*'.repeat(Math.max(digits.length - 3, 1)) + digits.slice(-3);
    at = span.to;
  }
  return masked + text.slice(at);
}

/** The words with other scripts' digits and dashes made plain, and for each character of them the place in the text it came from. */
function foldedWithPlaces(text: string, shownAsNothing: '' | ' ') {
  let folded = '';
  const places: { from: number; to: number }[] = [];
  let at = 0;
  for (const char of text) {
    const to = at + char.length;
    const read = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}]/u.test(char)
      ? shownAsNothing
      : asciiDigits(char.normalize('NFKC')).replaceAll(/[\p{Pd}\u2212]/gu, '-');
    places.push(...Array.from({ length: read.length }, () => ({ from: at, to })));
    folded += read;
    at = to;
  }
  return { folded, places };
}

/** The places in the text of every stretch of whole groups of digits that is a telephone number. */
function numberSpans(words: ReturnType<typeof foldedWithPlaces>): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  for (const run of words.folded.matchAll(/\+?\d(?:[\s().\-/_·,:;|#\\]{0,5}\d)*/g)) {
    const groups = [...run[0].matchAll(/\d+/g)].map((group) => ({
      digits: group[0],
      start: run.index + group.index,
      end: run.index + group.index + group[0].length,
    }));
    for (const [first, opening] of groups.entries()) {
      let digits = '';
      let comma = false;
      let previousEnd = opening.start;
      for (const [last, group] of groups.slice(first).entries()) {
        comma ||= words.folded.slice(previousEnd, group.start).includes(',');
        previousEnd = group.end;
        digits += group.digits;
        if (digits.length > 15) break;
        const plus = first === 0 && run[0].startsWith('+');
        const number =
          (plus && /^[1-9]\d{7,14}$/.test(digits)) ||
          /^(?:00)?233\d{9}$/.test(digits) ||
          /^00[1-9]\d{7,12}$/.test(digits) ||
          /^0[2358]\d{8}$/.test(digits) ||
          (!comma && last <= 2 && /^[25]\d{8}$/.test(digits)) ||
          (last === 0 && digits.length >= 9);
        const from = words.places[plus ? run.index : opening.start]?.from;
        const to = words.places[group.end - 1]?.to;
        if (number && from !== undefined && to !== undefined) spans.push({ from, to });
      }
    }
  }
  return spans;
}

/** The decimal digits of any script as the digits 0 to 9: each script's ten digits are consecutive in Unicode, so a digit's value is its place in its run. */
function asciiDigits(text: string): string {
  return text.replaceAll(/\p{Nd}/gu, (digit) => {
    const point = digit.codePointAt(0) ?? 0;
    let first = point;
    while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first -= 1;
    return String((point - first) % 10);
  });
}
