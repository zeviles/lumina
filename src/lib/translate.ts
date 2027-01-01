// Short foreign texts from the picture, into English: what signs say most from a list of our own, the rest from
// MyMemory (free, 5000 characters a day for each address, no account). Every answer is kept on the device.
import { idbGet, idbSet } from './idb';

const SIGNS: Record<string, string> = {
  立入禁止: 'Keep out', 立ち入り禁止: 'Keep out', 関係者以外立入禁止: 'Staff only', 進入禁止: 'No entry', 駐車禁止: 'No parking', 禁煙: 'No smoking', 危険: 'Danger', 注意: 'Caution', 火気厳禁: 'No open flames', 非常口: 'Emergency exit', 出口: 'Exit', 入口: 'Entrance', 入り口: 'Entrance', 受付: 'Reception', 営業中: 'Open', 準備中: 'Closed', 本日休業: 'Closed today', 定休日: 'Closed', 貸切: 'Reserved', 満室: 'No vacancy', 空室: 'Vacancy', 止まれ: 'Stop', 終点: 'Last stop', 改札口: 'Ticket gates', 駅: 'Station', 病院: 'Hospital', 警察: 'Police', 交番: 'Police box', 学校: 'School', 図書室: 'Library', 図書館: 'Library', 保健室: "Nurse's office", 職員室: 'Staff room', 生徒会室: 'Student council room', 生徒会: 'Student council', 校長室: "Principal's office", 理科室: 'Science room', 音楽室: 'Music room', 美術室: 'Art room', 体育館: 'Gym', 屋上: 'Roof', 食堂: 'Cafeteria', 居酒屋: 'Izakaya', 喫茶: 'Café', 喫茶店: 'Café', 薬局: 'Pharmacy', 銭湯: 'Public bath', 男: 'Men', 女: 'Women', 湯: 'Bath', 酒: 'Sake', 大吉: 'Great luck', 中吉: 'Good luck', 小吉: 'A little luck', 吉: 'Luck', 凶: 'Bad luck', 大凶: 'Terrible luck', 翌日: 'The next day', 翌朝: 'The next morning', 数日後: 'A few days later', 数年後: 'A few years later', 数時間後: 'A few hours later', 一方その頃: 'Meanwhile', その夜: 'That night', 次の日: 'The next day', 放課後: 'After school', 昼休み: 'Lunch break', 現在: 'The present', 過去: 'The past', つづく: 'To be continued', 続く: 'To be continued', 完: 'The end', 終わり: 'The end', おわり: 'The end', 次回: 'Next time', 予告: 'Preview', 次回予告: 'Next episode', 前回: 'Last time', 遺書: 'Farewell note', 辞表: 'Resignation', 退部届: 'Club withdrawal form', 入部届: 'Club application', 不合格: 'Failed', 合格: 'Passed', 非通知: 'Unknown number', 着信: 'Incoming call', 通話中: 'On a call', 不在着信: 'Missed call', 既読: 'Read', 送信: 'Send', 圏外: 'No signal', 速報: 'Breaking news', 号外: 'Extra edition', 手術中: 'Surgery in progress', 面会謝絶: 'No visitors', 勝者: 'Winner', 敗者: 'Loser', 必勝: 'Certain victory', 忍: 'Shinobi', 殺: 'Kill', 死: 'Death', 火: 'Fire', 水: 'Water', 愛: 'Love',
};
const DIGIT: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function number(t: string): number | null {
  const s = t.normalize('NFKC');
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^[〇一二三四五六七八九十百千]+$/.test(s)) return null;
  if (!/[十百千]/.test(s)) return Number([...s].map((c) => DIGIT[c]).join(''));
  let sum = 0;
  let d = 0;
  for (const c of s) {
    if (c in DIGIT) d = DIGIT[c];
    else (sum += (d || 1) * { 十: 10, 百: 100, 千: 1000 }[c]!), (d = 0);
  }
  return sum + d;
}
const UNIT: Record<string, string> = { 年: 'year', ヶ月: 'month', か月: 'month', カ月: 'month', ケ月: 'month', 週間: 'week', 日: 'day', 時間: 'hour', 分: 'minute', 秒: 'second' };
/** "三年前", "2時間後", "第3話", "3年B組": said the same way every time. */
function pattern(t: string): string | null {
  const s = t.replace(/\s+/g, '');
  const time = /^(.{1,6}?)(年|[ヶかカケ]月|週間|日|時間|分|秒)(前|後)$/.exec(s);
  const n = time && number(time[1]);
  if (time && n !== null) return `${n} ${UNIT[time[2]]}${n === 1 ? '' : 's'} ${time[3] === '前' ? 'ago' : 'later'}`;
  const part = /^第(.{1,5})(話|章|巻|回)$/.exec(s);
  const p = part && number(part[1]);
  if (part && p !== null) return `${{ 話: 'Episode', 章: 'Chapter', 巻: 'Volume', 回: 'Round' }[part[2]]} ${p}`;
  const room = /^(.{1,2})年([A-ZＡ-Ｚ\d０-９一二三四五六])組$/.exec(s);
  const y = room && number(room[1]);
  if (room && y !== null) return `Year ${y}, Class ${(number(room[2]) ?? room[2].normalize('NFKC'))}`;
  return null;
}

/** Characters a day, a little below what the service allows. */
const DAY = 4700;
const today = () => new Date().toISOString().slice(0, 10);
const used = () => {
  const [d, n] = (localStorage.getItem('lumina.translated') ?? '').split('|');
  return d === today() ? Number(n) || 0 : 0;
};
export const translationsLeft = () => Math.max(0, DAY - used());
const known = new Map<string, string>();
let pause = 0;

/** What an answer needs to be: English, and about as long as the original. */
function tidy(raw: string, from: string): string {
  const el = document.createElement('textarea');
  el.innerHTML = raw.replace(/<[^>]*>/g, ' ');
  let t = el.value.replace(/[■⇥]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[,;:，、]$/, '');
  if (!/[a-z\d]/i.test(t) || /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(t) || t.length > from.length * 14 + 24 || /MYMEMORY|INVALID|QUERY LENGTH/i.test(t)) return '';
  if (t === t.toUpperCase() && t.length > 4) t = t.toLowerCase();
  return t[0].toUpperCase() + t.slice(1);
}
/** '' when there is no good answer. */
export async function toEnglish(text: string, from: string): Promise<string> {
  const t = text.replace(/\s+/g, ' ').trim();
  const own = SIGNS[t.replace(/[\s!！。.]/g, '')] ?? pattern(t);
  if (own) return own;
  const key = `tr:1:${from}:${t}`;
  const old = known.get(key) ?? (await idbGet<{ t: string }>(key))?.t;
  if (old !== undefined) return old;
  if (Date.now() < pause || t.length > 400 || used() + t.length > DAY) return '';
  localStorage.setItem('lumina.translated', `${today()}|${used() + t.length}`);
  try {
    const r = await fetch(`https://api.mymemory.translated.net/get?${new URLSearchParams({ q: t, langpair: `${from}|en` })}`, { signal: AbortSignal.timeout(9000) });
    const j = (await r.json()) as { responseStatus: number | string; responseDetails?: string; responseData?: { translatedText?: string }; matches?: { translation: string; quality: number | string; match: number }[] };
    if (r.status === 429 || Number(j.responseStatus) === 429 || /ALL AVAILABLE FREE/i.test(j.responseData?.translatedText ?? '')) {
      pause = Date.now() + 60 * 60_000;
      return '';
    }
    // People's own translations first; "0" is a line from a film that only looks alike.
    const good = (j.matches ?? []).filter((m) => m.match >= 0.84 && Number(m.quality) >= 70).sort((a, b) => b.match - a.match || Number(b.quality) - Number(a.quality));
    const out = [...good.map((m) => m.translation), ...(good.length ? [] : [j.responseData?.translatedText ?? ''])].map((x) => tidy(x, t)).find(Boolean) ?? '';
    known.set(key, out);
    void idbSet(key, { at: Date.now(), t: out });
    return out;
  } catch {
    pause = Date.now() + 20_000;
    return '';
  }
}
