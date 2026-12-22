/**
 * The telephone numbers in the free text of a staff display, masked to their last three digits (SLICE-002, Batch 10, B9-07). **This is the API's rule, kept equal to it**: `maskPhoneNumbers` of
 * `apps/api/src/platform/audit/phone-in-text.ts` is what the queue and the held list of the API already apply to a name and a note, and the judges of the planning and run screens apply the same rule to the
 * names, addresses, landmarks and notes they draw, so that a number typed into a name or an address of a parcel is never read off a list, a run's page, a dialog or the label of a control. Nothing is stored
 * masked and no comparison is made on a masked value: the server's own differences are used as it gave them, and the authorised record of a call (the one place a number is dialled from) does not use this.
 * `test/mask-numbers-mirror.test.ts` fails when this block and the API's differ by a character, so that the two rules cannot drift apart.
 */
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
