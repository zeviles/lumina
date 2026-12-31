// What people say about a title: AniList's own discussions, read without a login.
import { gql } from './anilist';

export interface Talk {
  id: number;
  title: string;
  replyCount?: number | null;
  createdAt: number;
  siteUrl?: string | null;
  user?: { name: string } | null;
}
export interface TalkReply {
  id: number;
  comment?: string | null;
  likeCount?: number | null;
  createdAt: number;
  user?: { name: string; avatar?: { large?: string | null; medium?: string | null } | null } | null;
}

export async function fetchTalks(mediaId: number): Promise<Talk[]> {
  const q = `query ($id: Int) { Page(perPage: 40) { threads(mediaCategoryId: $id, sort: [REPLY_COUNT_DESC]) {
    id title replyCount createdAt siteUrl user { name } } } }`;
  const got = (await gql<{ Page: { threads: (Talk | null)[] } }>(q, { id: mediaId })).Page.threads;
  return got.filter((t): t is Talk => !!t?.title?.trim());
}

export async function fetchTalk(id: number, page = 1): Promise<{ first: string; replies: TalkReply[]; more: boolean }> {
  const q = `query ($id: Int, $page: Int) { Thread(id: $id) { body } Page(page: $page, perPage: 25) { pageInfo { hasNextPage }
    threadComments(threadId: $id) { id comment likeCount createdAt user { name avatar { large medium } } } } }`;
  const r = await gql<{ Thread: { body?: string | null } | null; Page: { pageInfo: { hasNextPage: boolean }; threadComments: (TalkReply | null)[] } }>(q, { id, page }, { priority: true });
  return { first: r.Thread?.body ?? '', replies: r.Page.threadComments.filter((c): c is TalkReply => !!c?.comment?.trim()), more: r.Page.pageInfo.hasNextPage };
}

/** "Episode 12 Discussion" → 12, "Episodes 1-4" → 4, "Chapter 80" → 80: how far you should be to read it. */
export function talkAbout(title: string): number | null {
  const m = /\b(?:episodes?|eps?|chapters?|chs?)\.?\s*#?(\d{1,4})(?:\s*(?:-|–|—|to|&|and)\s*#?(\d{1,4}))?/i.exec(title);
  return m ? Math.max(Number(m[1]), Number(m[2] ?? 0)) : null;
}

/** The title without "[Spoilers]" and the show's name in front: "Episode 12 Discussion". */
export function talkTitle(title: string): string {
  const t = title.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim();
  const at = t.search(/\b(?:episodes?|chapters?)\s*#?\d/i);
  return (at > 0 && /[-–—:|]\s*$/.test(t.slice(0, at)) ? t.slice(at) : t) || title.trim();
}

/** Pictures and videos in a post are left out; links keep their words. */
export const talkText = (t: string) =>
  t
    .replace(/\b(?:img\d*%?|webm|youtube)\([^)]*\)/gi, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/^\s*(?:~~~+|#{1,6}\s*|-{3,}|\*{3,})/gm, '')
    .replace(/~~~/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
