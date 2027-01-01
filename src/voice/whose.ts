// Whose voice is it? Lines that sound alike are one person; who that person is comes from what is said: "I'm Zoro",
// "Zoro!" and then somebody answers, and who talks about whom (nobody calls their own name). Names that the file has,
// that the viewer picked, or that an earlier episode settled count for more. Too little to go by: no name.

export interface Said {
  start: number;
  end: number;
  text: string;
  /** The voice, 256 numbers of length 1. */
  print?: Float32Array;
  /** Seconds of sound the print was made from. */
  secs?: number;
  /** As the file says it. */
  who?: string;
  /** How high the voice is, in Hz. */
  pitch?: number;
}
export interface Role {
  /** Shown. */
  name: string;
  /** What others call them: first name, last name, nickname. */
  calls: string[];
  /** 'Male' / 'Female', when known. */
  sex?: string | null;
}
export interface Voice {
  lines: number[];
  print: Float32Array;
  secs: number;
  role?: Role;
  /** Named on few clues: shown with a question mark. */
  maybe: boolean;
  /** What spoke for which name in this episode. */
  clues: Record<string, number>;
}

export const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
export function unit(a: Float32Array): Float32Array {
  const n = Math.sqrt(dot(a, a)) || 1;
  return a.map((x) => x / n);
}

/** Groups of so many lines (fewer while little was heard) only join when they are this close to being as alike as the lines within each. */
const GROWN = 6;
const CLOSE = 0.7;
/** Only said of groups that do hang together well: one person in two moods is not taken apart. */
const FIRM = 0.55;
/** How much more alike two lines count that are one sentence. */
const RUNS_ON = 0.3;
/** Does the sentence go on in the next line? */
const sameBreath = (a: Said, b: Said) => b.start - a.end < 0.7 && /[\p{L}\d,'’]\s*$/u.test(a.text) && /^\s*\p{Ll}/u.test(b.text);
/** Lines into voices: the two groups that sound most alike are joined, again and again, until none are alike enough. */
export function groupVoices(said: Said[], alike: number): Voice[] {
  const use = said.map((s, i) => ({ s, i })).filter((x) => x.s.print);
  const n = use.length;
  const w = use.map((x) => Math.min(3, x.s.secs ?? 1));
  const sim = Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (_, j) => (i === j ? -2 : dot(use[i].s.print!, use[j].s.print!))));
  // "I never said that you" / "were the one who did it.": one sentence, one person, however it is said.
  for (let k = 1; k < n; k++)
    if (use[k].i === use[k - 1].i + 1 && sameBreath(use[k - 1].s, use[k].s)) sim[k][k - 1] = sim[k - 1][k] = sim[k][k - 1] + RUNS_ON;
  const size = w.slice();
  const live = new Set(use.map((_, i) => i));
  // How alike the lines inside a group are (sum and weight over its pairs).
  const inside = new Float64Array(n);
  const pairs = new Float64Array(n);
  // Two groups that each hang together well, and less so with each other, are two people with similar voices.
  const grown = Math.max(2, Math.min(GROWN, n / 15));
  const apart = (a: number, b: number) => {
    if (of[a].length < grown || of[b].length < grown) return false;
    const own = Math.min(inside[a] / pairs[a], inside[b] / pairs[b]);
    return own > FIRM && sim[a][b] < CLOSE * own;
  };
  const of = use.map((_, i) => [i]);
  const best = new Int32Array(n).fill(-1);
  const find = (i: number) => {
    let b = -1;
    for (const j of live) if (j !== i && (b < 0 || sim[i][j] > sim[i][b])) b = j;
    best[i] = b;
  };
  live.forEach(find);
  while (live.size > 1) {
    let a = -1;
    for (const i of live) if (best[i] >= 0 && (a < 0 || sim[i][best[i]] > sim[a][best[a]])) a = i;
    if (a < 0 || sim[a][best[a]] < alike) break;
    const b = best[a];
    if (apart(a, b)) {
      sim[a][b] = sim[b][a] = -1;
      find(a);
      find(b);
      continue;
    }
    inside[a] += inside[b] + sim[a][b] * size[a] * size[b];
    pairs[a] += pairs[b] + size[a] * size[b];
    for (const k of live) if (k !== a && k !== b) sim[a][k] = sim[k][a] = (sim[a][k] * size[a] + sim[b][k] * size[b]) / (size[a] + size[b]);
    size[a] += size[b];
    of[a].push(...of[b]);
    live.delete(b);
    find(a);
    for (const k of live) if (k !== a) { if (best[k] === a || best[k] === b) find(k); else if (sim[k][a] > sim[k][best[k]]) best[k] = a; }
  }
  const voices = [...live]
    .map((i) => {
      const p = new Float32Array(use[of[i][0]].s.print!.length);
      for (const k of of[i]) for (let d = 0; d < p.length; d++) p[d] += use[k].s.print![d] * w[k];
      return { lines: of[i].map((k) => use[k].i).sort((x, y) => x - y), print: unit(p), secs: size[i], maybe: false, clues: {} };
    })
    .sort((x, y) => y.secs - x.secs);
  // "What?!" is too short to sound like its speaker: it goes to whoever it clearly is nearest to.
  const big = voices.filter((v) => v.secs > 2.5);
  return voices.filter((v) => {
    if (v.secs > 2.5 || !big.length) return true;
    const near = big.map((b) => ({ b, like: dot(b.print, v.print) })).sort((x, y) => y.like - x.like);
    if (near[0].like < 0.28 || near[0].like - (near[1]?.like ?? 0) < 0.1) return true;
    near[0].b.lines = [...near[0].b.lines, ...v.lines].sort((x, y) => x - y);
    return false;
  });
}

const big = (t?: string) => !!t && /^\p{Lu}/u.test(t);
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HONOR = '(?:[- ]?(?:san|kun|chan|sama|sensei|senpai|dono|niisan|neesan|nii|nee))?';
/** What every line says about its own speaker, and about who spoke before and after it. */
function clues(said: { text: string }[], roles: Role[]) {
  const all = roles.map((r) => r.calls.filter((c) => c.length > 1).sort((a, b) => b.length - a.length).map(esc).join('|'));
  // "Lubov Andreyevna" is one name.
  const N = (r: number) => `(?:${all[r]})(?:\\s+(?:${all[r]}))*${HONOR}`;
  const rules = roles.map((_, r) =>
    all[r]
      ? {
          any: new RegExp(`(?<![\\p{L}])(${N(r)})(?![\\p{L}])`, 'giu'),
          self: new RegExp(`(?:\\bI['’]?m|\\bI am|\\bmy name is|\\bmy name['’]s|\\bname['’]s|\\bthis is|\\bcall me|\\bthey call me|\\bthe name is)\\s+(?:(?:the|captain|prince|princess|king|lord|lady|doctor|dr\\.?|mr\\.?|mrs\\.?|miss|sir|detective|private|sergeant)\\s+)?(${N(r)})\\s*(?:[.,!?—-]|$|and\\b|from\\b|of\\b)`, 'iu'),
          called: new RegExp(`(?:^|[,.!?…—-]\\s*|\\b(?:hey|oh|no|yes|well|and|but|please|thanks|thank you|sorry|dear|my dear|come on|good (?:morning|evening|night|afternoon)|hello|hi|goodbye|bye|wait|look|listen)[,]?\\s+)(?:(?:mr|mrs|ms|miss|dr|lord|lady|sir|captain|professor|general|king|queen|prince|princess|master)\\.?\\s+)?(${N(r)})\\s*(?:[,.!?…—-]|$)`, 'iu'),
        }
      : null,
  );
  // "Mrs. Higgins" isn't her son.
  const notMe = roles.map((r, i) => (all[i] && (r.sex === 'Male' || r.sex === 'Female') ? new RegExp(`(?<!\\p{L})(?:${r.sex === 'Male' ? 'mrs|miss|ms|lady|queen|princess|madame?|aunt(?:ie|y)?|grandma|sister' : 'mr|sir|lord|king|prince|uncle|grandpa|brother'})\\.?\\s+${N(i)}`, 'giu') : null));
  return said.map((s) => {
    const whole = s.text.replace(/\s+/g, ' ');
    const loud = whole === whole.toUpperCase();
    const own: number[] = [];
    const named: number[] = [];
    const called: number[] = [];
    rules.forEach((x, r) => {
      const t = notMe[r] ? whole.replace(notMe[r], 'them') : whole;
      // "Light" is somebody, "light" isn't; a line all in capitals says nothing about that.
      if (!x || loud || ![...t.matchAll(x.any)].some((m) => big(m[1]))) return;
      const self = x.self.exec(t);
      if (self && big(self[1]) && !/\b(?:this is|name['’]s)\b[^.]*\?/i.test(t)) return void own.push(r);
      named.push(r);
      if (big(x.called.exec(t)?.[1])) called.push(r);
    });
    return { own, named, called };
  });
}

/** Which lines tell the most about who is who: "I'm Zoro", and what is said right before and after "Zoro!". */
export function telling(said: { start: number; end: number; text: string }[], roles: Role[]): Float32Array {
  const out = new Float32Array(said.length);
  clues(said, roles).forEach((c, i) => {
    if (c.own.length) out[i] += 4;
    if (!c.called.length) return;
    out[i] += 0.3;
    if (said[i + 1] && said[i + 1].start - said[i].end < 5) out[i + 1] += 1;
    if (said[i - 1] && said[i].start - said[i - 1].end < 5) out[i - 1] += 0.55;
  });
  return out;
}

export interface Judge {
  /** Least evidence for a name, and how far ahead of the next best. */
  least: number;
  ahead: number;
  /** From here on it is beyond doubt. */
  certain: number;
}
/** Two voices of one person in different moods are at least this alike. */
const SAME_PERSON = 0.15;
/** Gives voices their names. */
export function nameVoices(said: Said[], voices: Voice[], roles: Role[], judge: Judge = { least: 1.2, ahead: 0.9, certain: 3 }, earlier?: (v: Voice) => Record<string, number>): Voice[] {
  const of = new Map<number, number>();
  voices.forEach((v, k) => v.lines.forEach((i) => of.set(i, k)));
  const said2 = clues(said, roles);
  const score = voices.map(() => new Float64Array(roles.length));
  said.forEach((s, i) => {
    const me = of.get(i);
    const c = said2[i];
    if (me !== undefined) {
      const share = 1 / Math.max(1, c.own.length);
      for (const r of c.own) score[me][r] += 4 * share;
      // Nobody calls for themselves; talking of oneself by name is rare.
      for (const r of c.named) score[me][r] -= c.called.includes(r) ? 1.6 : 0.9;
    }
    if (!c.called.length) return;
    // Who answers, and who was being answered.
    const side = (dir: 1 | -1) => {
      for (let k = i + dir; k >= 0 && k < said.length; k += dir) {
        const gap = dir > 0 ? said[k].start - said[k - 1].end : said[k + 1].start - said[k].end;
        if (gap > 5) return;
        const v = of.get(k);
        if (v === undefined) return;
        if (v === me) continue;
        for (const r of c.called) score[v][r] += ((dir > 0 ? 1 : 0.55) * (gap > 2 ? 0.6 : 1)) / c.called.length;
        return;
      }
    };
    side(1);
    side(-1);
  });
  // More clues count less and less, and many lines without one weigh a little against a name.
  const pitch = voices.map((v) => {
    const p = v.lines.flatMap((i) => said[i].pitch ?? []).sort((a, b) => a - b);
    return p.length > 2 ? p[p.length >> 1] : 0;
  });
  const final = score.map((row, k) => {
    roles.forEach((r, i) => row[i] && (voices[k].clues[r.name] = Math.round(row[i] * 100) / 100));
    const old = earlier?.(voices[k]) ?? {};
    return roles.map((r, i) => {
      let x = row[i] + (old[r.name] ?? 0);
      const told = voices[k].lines.filter((l) => said[l].who && r.name === said[l].who).length;
      const other = voices[k].lines.filter((l) => said[l].who && r.name !== said[l].who).length;
      // A deep voice is hardly ever a woman's. A high one says less: women play boys.
      const high = pitch[k];
      if (high && r.sex === 'Female' && high < 145) x -= 2.5;
      if (high && r.sex === 'Male' && high > 265) x -= 1;
      return x + Math.min(12, told * 3) - Math.min(12, other * 3);
    });
  });
  const pairs = final.flatMap((row, v) => row.map((x, r) => ({ v, r, x }))).filter((p) => p.x >= judge.least).sort((a, b) => b.x - a.x);
  const usedR = new Set<number>();
  const usedV = new Set<number>();
  for (const p of pairs) {
    if (usedR.has(p.r) || usedV.has(p.v)) continue;
    // Somebody else nearly as likely, for this voice or for this name: it stays open.
    const rivalR = Math.max(0, ...final[p.v].filter((_, r) => r !== p.r && !usedR.has(r)));
    const rivalV = Math.max(0, ...final.map((row, v) => (v === p.v || usedV.has(v) ? 0 : row[p.r])));
    if (p.x - rivalR < judge.ahead || p.x - rivalV < judge.ahead * 0.7) continue;
    usedR.add(p.r);
    usedV.add(p.v);
    voices[p.v].role = roles[p.r];
    voices[p.v].maybe = p.x < judge.certain || p.x - Math.max(rivalR, rivalV) < judge.certain * 0.6;
  }
  // Shouting or in tears somebody sounds like someone else: a second voice may be the same person's, when what is said points
  // to them as clearly and to nobody else, and the two aren't strangers to the ear. The viewer's word counts whatever it sounds like.
  for (const p of pairs) {
    if (!usedR.has(p.r) || usedV.has(p.v)) continue;
    const rival = Math.max(0, ...final[p.v].filter((_, r) => r !== p.r));
    const first = voices.find((v) => v.role === roles[p.r])!;
    const like = dot(first.print, voices[p.v].print);
    if (p.x < 30 && (p.x - rival < judge.ahead || like < SAME_PERSON)) continue;
    usedV.add(p.v);
    voices[p.v].role = roles[p.r];
    voices[p.v].maybe = p.x < 30;
  }
  return voices;
}
