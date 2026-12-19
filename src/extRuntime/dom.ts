// HTML for scripts written for other apps: each app gave its scripts its own small set of page functions, all of
// them answered here by cheerio. Nothing throws on a missing element: those apps hand back an empty one.
import { load, type CheerioAPI } from 'cheerio/slim';

type Node = any;

/** The element's text as the Dart and Java parsers give it (a <script>'s code included). */
function textOf($: CheerioAPI, n: Node): string {
  return n ? $(n).text() : '';
}

// ── A small XPath: what these scripts use (//a/b[@class="x"]/@href, text(), contains(), positions).
function xpath($: CheerioAPI, from: Node, path: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  for (const one of path.split(/\s*\|\s*(?=\/|\.)/)) out.push(...xpathOne($, from, one.trim()));
  return out;
}
function xpathOne($: CheerioAPI, from: Node, path: string): (Node | string)[] {
  const steps: { deep: boolean; test: string; preds: string[] }[] = [];
  const re = /(\/{0,2})((?:@|\.\.?|text\(\)|[\w*:-]+)+(?:\(\))?)((?:\[(?:[^\]"']|"[^"]*"|'[^']*')*\])*)/y;
  let p = path.replace(/^\.(?=\/)/, '');
  let m: RegExpExecArray | null;
  while (re.lastIndex < p.length && (m = re.exec(p))) {
    steps.push({ deep: m[1] === '//' || (!steps.length && !m[1]), test: m[2], preds: [...m[3].matchAll(/\[((?:[^\]"']|"[^"]*"|'[^']*')*)\]/g)].map((x) => x[1].trim()) });
  }
  let cur: Node[] = [from];
  for (const [i, s] of steps.entries()) {
    if (s.test === '.') continue;
    if (s.test === '..') {
      cur = cur.map((n) => n.parent).filter(Boolean);
      continue;
    }
    const all = (n: Node): Node[] => (s.deep ? [n, ...$(n).find('*').toArray()] : [n]);
    if (s.test.startsWith('@')) {
      const name = s.test.slice(1);
      return cur.flatMap(all).map((n) => $(n).attr(name)).filter((v): v is string => v != null);
    }
    if (s.test === 'text()')
      return cur.flatMap(all).flatMap((n) => $(n).contents().toArray().filter((c: Node) => c.type === 'text').map((c: Node) => String(c.data)));
    const next = new Set<Node>();
    for (const n of cur) {
      const found: Node[] = s.deep ? $(n).find(s.test).toArray() : $(n).children(s.test === '*' ? undefined : s.test).toArray();
      // The page itself: html is its child, not a descendant of itself.
      let list = !i && !s.deep && !found.length && n.name === s.test ? [n] : found;
      for (const pr of s.preds) list = list.filter((e, at) => holds($, e, pr, list, at));
      list.forEach((e) => next.add(e));
    }
    cur = [...next];
  }
  return cur;
}
function holds($: CheerioAPI, e: Node, pred: string, list: Node[], at: number): boolean {
  const and = pred.split(/\s+and\s+/);
  if (and.length > 1) return and.every((x) => holds($, e, x, list, at));
  const or = pred.split(/\s+or\s+/);
  if (or.length > 1) return or.some((x) => holds($, e, x, list, at));
  // A position counts among the siblings of one parent, as in XPath.
  const place = () => list.filter((x) => x.parent === e.parent).indexOf(e) + 1;
  if (/^\d+$/.test(pred)) return place() === Number(pred);
  if (pred === 'last()') return place() === list.filter((x) => x.parent === e.parent).length;
  const pos = /^position\(\)\s*([<>]=?|=)\s*(\d+)$/.exec(pred);
  if (pos) {
    const [a, b] = [place(), Number(pos[2])];
    return pos[1] === '=' ? a === b : pos[1] === '>' ? a > b : pos[1] === '<' ? a < b : pos[1] === '>=' ? a >= b : a <= b;
  }
  const value = (w: string) => (w.startsWith('@') ? $(e).attr(w.slice(1)) : w === 'text()' || w === '.' ? textOf($, e) : undefined);
  const eq = /^(@[\w:-]+|text\(\)|\.)\s*(!?=)\s*["'](.*)["']$/.exec(pred);
  if (eq) return (value(eq[1])?.trim() === eq[3].trim()) === (eq[2] === '=');
  const fn = /^(contains|starts-with)\(\s*(@[\w:-]+|text\(\)|\.)\s*,\s*["'](.*)["']\s*\)$/.exec(pred);
  if (fn) return fn[1] === 'contains' ? !!value(fn[2])?.includes(fn[3]) : !!value(fn[2])?.startsWith(fn[3]);
  if (/^@[\w:-]+$/.test(pred)) return value(pred) != null;
  return /^[\w-]+$/.test(pred) ? $(e).children(pred).length > 0 : false;
}

const safe = <T>(run: () => T, or: T): T => {
  try {
    return run();
  } catch {
    return or; // a selector this parser doesn't know
  }
};

/** One element, with the names every one of these apps uses for the same things. */
export class El {
  constructor(
    protected $: CheerioAPI,
    /** null: not found. Asking it anything gives nothing, as those apps do. */
    readonly node: Node,
  ) {}
  protected wrap(n: Node) {
    return new El(this.$, n ?? null);
  }
  get text(): any {
    return textOf(this.$, this.node);
  }
  get innerHtml(): string {
    return this.node ? (this.$(this.node).html() ?? '') : '';
  }
  get outerHtml(): string {
    return this.node ? this.$.html(this.$(this.node)) : '';
  }
  get innerHTML() {
    return this.innerHtml;
  }
  get outerHTML() {
    return this.outerHtml;
  }
  get content() {
    return this.outerHtml;
  }
  get className() {
    return this.attr('class');
  }
  get localName(): string {
    return this.node?.name ?? '';
  }
  get getHref() {
    return this.attr('href');
  }
  get getSrc() {
    return this.attr('src');
  }
  get getImg() {
    return this.attr('img');
  }
  get getDataSrc() {
    return this.attr('data-src');
  }
  attr(name: string): string {
    return (this.node && this.$(this.node).attr(name)) || '';
  }
  hasAttr(name: string): boolean {
    return !!this.node && this.$(this.node).attr(name) != null;
  }
  getAttributeText(name: string) {
    return this.attr(name);
  }
  select(sel: string): El[] {
    return this.node ? safe(() => this.$(this.node).find(sel).toArray(), [] as Node[]).map((n) => this.wrap(n)) : [];
  }
  selectFirst(sel: string): El {
    return this.wrap(this.node ? safe(() => this.$(this.node).find(sel).get(0), null) : null);
  }
  querySelector(sel: string) {
    return this.selectFirst(sel);
  }
  querySelectorAll(sel: string) {
    return this.select(sel);
  }
  xpath(path: string): string[] {
    return this.node ? safe(() => xpath(this.$, this.node, path), []).map((r) => (typeof r === 'string' ? r : textOf(this.$, r))) : [];
  }
  xpathFirst(path: string): string {
    return this.xpath(path)[0] ?? '';
  }
  /** Elements, not their text (Miru's queryXPath). */
  xpathNodes(path: string): (El | string)[] {
    return this.node ? safe(() => xpath(this.$, this.node, path), []).map((r) => (typeof r === 'string' ? r : this.wrap(r))) : [];
  }
  getElementsByClassName(c: string) {
    return this.select('.' + c.trim().split(/\s+/).join('.'));
  }
  getElementsByTagName(t: string) {
    return this.select(t);
  }
  getElementById(id: string) {
    return this.selectFirst(`[id="${id}"]`);
  }
  get children(): El[] {
    return this.node ? this.$(this.node).children().toArray().map((n) => this.wrap(n)) : [];
  }
  get parent() {
    return this.wrap(this.node?.parent);
  }
  get nextElementSibling() {
    return this.wrap(this.node && this.$(this.node).next().get(0));
  }
  get previousElementSibling() {
    return this.wrap(this.node && this.$(this.node).prev().get(0));
  }
}

/** A whole page. */
export class Doc extends El {
  constructor(html: unknown) {
    const $ = load(String(html ?? ''));
    super($, $.root().get(0));
  }
  get body() {
    const b = this.selectFirst('body');
    return b.node ? b : this;
  }
  get head() {
    return this.selectFirst('head');
  }
  get documentElement() {
    const h = this.selectFirst('html');
    return h.node ? h : this;
  }
}
export { load };
