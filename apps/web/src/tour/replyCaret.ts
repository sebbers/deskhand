/**
 * Where to put the cursor in a drafted reply so that a sentence typed there lands in the body and
 * not on the signature line. A draft ends "...last paragraph.\n\nFieldmark Type": the cursor goes
 * to the end of the last paragraph before that closing line. The text itself is never changed.
 *
 * The closing line counts as a signature when it is the last paragraph, a single short line with
 * no sentence punctuation. Anything else (one paragraph, a long or punctuated last line): the end.
 */
export function replyCaret(text: string): number {
  const end = text.trimEnd().length;
  const gap = text.lastIndexOf("\n\n", end - 1);
  if (gap < 0) return end;
  const closing = text.slice(gap, end).trim();
  const isSignature = closing.length > 0 && closing.length <= 60 && !closing.includes("\n") && !/[.!?:,]/.test(closing);
  if (!isSignature) return end;
  // Before the blank line(s) that separate the body from the signature.
  let at = gap;
  while (at > 0 && /\s/.test(text[at - 1]!)) at--;
  return at;
}
