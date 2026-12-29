// Which episodes come out on a day, from AniList.
import { CARD_FIELDS, gql, visible, type Media } from './anilist';
import { getState } from '../state';

export interface Airing {
  id: number;
  at: number;
  episode: number;
  media: Media;
}

/** The day `n` days from today, from midnight to midnight here (days with a clock change included). */
export function dayRange(n: number, now = new Date()): [Date, Date] {
  const day = (x: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + x);
  return [day(n), day(n + 1)];
}

export async function airingOn(n: number): Promise<Airing[]> {
  const [from, to] = dayRange(n).map((d) => Math.floor(d.getTime() / 1000));
  const out: Airing[] = [];
  for (let page = 1; page <= 4; page++) {
    const d = await gql<{ Page: { pageInfo: { hasNextPage: boolean }; airingSchedules: { id: number; airingAt: number; episode: number; media: Media | null }[] } }>(
      `query ($page: Int, $from: Int, $to: Int) { Page(page: $page, perPage: 50) { pageInfo { hasNextPage } airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) { id airingAt episode media { ${CARD_FIELDS} } } } }`,
      { page, from: from - 1, to },
      { priority: true },
    );
    for (const a of d.Page.airingSchedules) if (a.media) out.push({ id: a.id, at: a.airingAt * 1000, episode: a.episode, media: a.media });
    if (!d.Page.pageInfo.hasNextPage) break;
  }
  return out;
}

/** What may be shown, and with `mine` only what you follow: on your AniList, in your library or in your history. */
export function pickAiring(list: Airing[], mine: boolean): Airing[] {
  const s = getState();
  const yours = new Set([...Object.values(s.localLibrary).map((e) => e.mediaId), ...s.history.map((h) => h.mediaId)]);
  return list.filter(({ media: m }) => {
    if (!visible(m)) return false;
    if (!mine) return true;
    const st = m.mediaListEntry?.status;
    return st !== 'DROPPED' && (!!st || yours.has(m.id));
  });
}
