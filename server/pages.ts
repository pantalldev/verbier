/** What a person would notice about a page that changed. */

export const isPage = (v: unknown): v is string => typeof v === 'string' && /<(!doctype|html|body|title)/i.test(v);
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** The words a person would see on a page, one piece per line. */
export const words = (html: string) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Names a page difference after the first thing that visibly changed. */
export function pageTitle({ before, after }: { before: string; after: string }): string {
  const first = (t: string) => t.split('\n')[0];
  const [a, b] = [first(before), first(after)];
  if (a.length > 60 || b.length > 60 || a === 'Same words')
    return after.includes('different order')
      ? 'The page is in a different order'
      : after.includes('when used')
        ? 'The page does something different when used'
        : 'The page looks different';
  if (a === '(nothing)') return `“${b}” was added to the page`;
  if (b === '(nothing)') return `“${a}” is gone from the page`;
  return `“${a}” is now “${b}”`;
}

/** For a page, only the words that changed. */
export function changedWords(a: string, b: string): [string, string] {
  const x = words(a),
    y = words(b);
  const only = (p: string[], q: string[]) => p.filter((l) => !q.includes(l)).join('\n');
  const [before, after] = [only(x, y), only(y, x)];
  const SCRIPT = /<script[\s\S]*?<\/script>/gi,
    still = (html: string) => html.replace(SCRIPT, '');
  const shared = (p: string[], q: string[]) => p.filter((l) => q.includes(l)).join('\n');
  const moved =
    x.length === y.length || before || after
      ? shared(x, y) !== shared(y, x) &&
        [...shared(x, y).split('\n')].sort().join() === [...shared(y, x).split('\n')].sort().join()
      : false;
  const acts = JSON.stringify(a.match(SCRIPT)) !== JSON.stringify(b.match(SCRIPT));
  if (before || after)
    return [
      before || '(nothing)',
      `${after || '(nothing)'}${moved ? '\n(The rest is in a different order)' : ''}${acts ? '\n(What the page does when used changed too)' : ''}`,
    ];
  if (moved) return ['Same words', 'Same words, in a different order'];
  return [
    'Same words',
    acts && still(a) === still(b)
      ? 'Same words, but what the page does when used changed'
      : 'Same words, but the layout or styling changed',
  ];
}
