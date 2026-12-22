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
 * The telephone numbers in a person's words, masked to their last three digits, for what a list shows (SLICE-002, Batch 8). **It fails closed**: any run of seven digits or more, however grouped, is masked (a number
 * of a shape the platform does not know is masked too), and a run joined by commas or semicolons is masked where it is a number's shape. The words are read as above (other scripts' digits, characters that do not
 * show). What stays is named, and none of it can hold a number whole: a date (with a time), a time, an amount, a Ghana Post digital address, a record's code.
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

/** What a list keeps although its digits are many. Each is bounded so that it cannot be a number whole, and none may run on into further digits. */
const KEPT_IN_WORDS: readonly RegExp[] = [
  /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?(?![-\d])/g,
  /\b(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])[./](?:19|20)\d{2}(?![./]?\d)/g,
  /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])/g,
  /(?:GH[S₵C]|₵)\s?(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,5}|0)(?:\.\d{1,2})?(?![,.]?\d)/g,
  /\b[1-9]\d{0,2}(?:,\d{3})+\.\d{2}(?![,.]?\d)/g,
  /\b[A-Z]{2}-\d{3,4}-\d{3,4}(?!-?\d)/g,
  /\b[A-Z]{3}-(?:PR|MF|IN|OR|DR)-[2-9A-HJ-NP-Z]{6}\b/g,
];

/**
 * The words with other scripts' digits and dashes made plain, and for each character of them the place in the text it came from. **A run of white space, of any width, is one space**: a reader takes
 * pasted columns, tabs and no-break spaces between the groups of a number as one gap, and the separators a number may have (below) are counted after that. The place of that space is the whole run.
 */
function foldedWithPlaces(text: string, shownAsNothing: '' | ' ') {
  let folded = '';
  const places: { from: number; to: number }[] = [];
  let at = 0;
  let inGap = false;
  for (const char of text) {
    const to = at + char.length;
    const read = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}]/u.test(char)
      ? shownAsNothing
      : asciiDigits(char.normalize('NFKC')).replaceAll(/[\p{Pd}\u2212]/gu, '-');
    if (/^\s+$/u.test(read)) {
      const last = places.at(-1);
      if (inGap && last !== undefined) {
        last.to = to;
      } else {
        places.push({ from: at, to });
        folded += ' ';
        inGap = true;
      }
    } else if (read !== '') {
      places.push(...Array.from({ length: read.length }, () => ({ from: at, to })));
      folded += read;
      inGap = false;
    }
    at = to;
  }
  return { folded, places };
}

/** The places in the text of every run of digits to mask. */
function numberSpans(words: ReturnType<typeof foldedWithPlaces>): { from: number; to: number }[] {
  const readable = KEPT_IN_WORDS.reduce(
    (folded, kept) => folded.replaceAll(kept, (found) => 'x'.repeat(found.length)),
    words.folded,
  );
  const spans: { from: number; to: number }[] = [];
  const mask = (start: number, end: number): void => {
    const from = words.places[start]?.from;
    const to = words.places[end - 1]?.to;
    if (from !== undefined && to !== undefined) spans.push({ from, to });
  };
  // Seven digits or more, grouped as anyone groups a number.
  for (const run of readable.matchAll(/\+?\d(?:[\s().\-/_·:|#\\]{0,5}\d)*/g)) {
    if (run[0].replaceAll(/\D/g, '').length >= 7) mask(run.index, run.index + run[0].length);
  }
  // Groups joined by commas or semicolons as well, where they are a number's shape (a list of house numbers is not).
  for (const run of readable.matchAll(/\+?\d(?:[\s().\-/_·,:;|#\\]{0,5}\d)*/g)) {
    const groups = [...run[0].matchAll(/\d+/g)].map((group) => ({
      digits: group[0],
      start: run.index + group.index,
      end: run.index + group.index + group[0].length,
    }));
    for (const [first, opening] of groups.entries()) {
      let digits = '';
      for (const group of groups.slice(first)) {
        digits += group.digits;
        if (digits.length > 15) break;
        const plus = first === 0 && run[0].startsWith('+');
        const number =
          (plus && /^[1-9]\d{7,14}$/.test(digits)) ||
          /^(?:00)?233\d{9}$/.test(digits) ||
          /^00[1-9]\d{7,12}$/.test(digits) ||
          /^0[2358]\d{8}$/.test(digits) ||
          // A Ghanaian mobile written without its leading zero.
          /^[25]\d{8}$/.test(digits);
        if (number) mask(plus ? run.index : opening.start, group.end);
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
