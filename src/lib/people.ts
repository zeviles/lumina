// Characters, voice actors and staff, from AniList.
import { CARD_FIELDS, gql, type Media } from './anilist';

export interface Person {
  id: number;
  name: { full: string; native?: string | null; alternative?: (string | null)[] | null };
  image?: { large?: string | null } | null;
  gender?: string | null;
}
export interface Voice extends Person {
  languageV2?: string | null;
}
export interface CastEdge {
  role: string;
  node: Person;
  voiceActors: Voice[];
}
export interface StaffEdge {
  role: string;
  node: Person;
}
export interface CastPage {
  characters: { pageInfo: { hasNextPage: boolean }; edges: CastEdge[] };
  staff: { pageInfo: { hasNextPage: boolean }; edges: StaffEdge[] };
}
const PERSON = 'id name { full native } image { large }';
const VOICES = 'voiceActors(sort: [RELEVANCE, ID]) { id languageV2 name { full native } image { large } }';

export async function fetchCast(id: number, page = 1): Promise<CastPage> {
  const q = `query ($id: Int, $page: Int) { Media(id: $id) {
    characters(page: $page, perPage: 24, sort: [ROLE, RELEVANCE, ID]) { pageInfo { hasNextPage } edges { role node { id name { full native alternative } image { large } gender } ${VOICES} } }
    staff(page: $page, perPage: 24, sort: [RELEVANCE, ID]) { pageInfo { hasNextPage } edges { role node { ${PERSON} } } }
  } }`;
  return (await gql<{ Media: CastPage }>(q, { id, page })).Media;
}

export interface CharacterDetail extends Person {
  description?: string | null;
  gender?: string | null;
  age?: string | null;
  siteUrl?: string | null;
  dateOfBirth?: { month?: number | null; day?: number | null } | null;
  media: { edges: { characterRole: string; node: Media; voiceActors: Voice[] }[] };
}
export async function fetchCharacter(id: number): Promise<CharacterDetail> {
  const q = `query ($id: Int) { Character(id: $id) { ${PERSON} description gender age siteUrl dateOfBirth { month day }
    media(perPage: 25, sort: POPULARITY_DESC) { edges { characterRole node { ${CARD_FIELDS} } ${VOICES} } } } }`;
  return (await gql<{ Character: CharacterDetail }>(q, { id }, { priority: true })).Character;
}

export interface StaffDetail extends Person {
  description?: string | null;
  primaryOccupations?: string[] | null;
  homeTown?: string | null;
  siteUrl?: string | null;
  characterMedia: { edges: { characterRole: string; node: Media; characters: (Person | null)[] }[] };
  staffMedia: { edges: { staffRole: string; node: Media }[] };
}
export async function fetchStaff(id: number): Promise<StaffDetail> {
  const q = `query ($id: Int) { Staff(id: $id) { ${PERSON} description primaryOccupations homeTown siteUrl
    characterMedia(perPage: 25, sort: POPULARITY_DESC) { edges { characterRole node { ${CARD_FIELDS} } characters { ${PERSON} } } }
    staffMedia(perPage: 25, sort: POPULARITY_DESC) { edges { staffRole node { ${CARD_FIELDS} } } } } }`;
  return (await gql<{ Staff: StaffDetail }>(q, { id }, { priority: true })).Staff;
}

/** AniList's markup as plain text, in parts: what gives the story away is marked. */
export function lifeStory(d?: string | null): { text: string; spoiler: boolean }[] {
  const clean = (t: string) =>
    t
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(^|[\s("'])[_*](\S(?:[^_*\n]*\S)?)[_*](?=$|[\s).,;:!?"'])/gm, '$1$2')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/\n{3,}/g, '\n\n');
  return (d ?? '')
    .split(/(~![\s\S]*?!~)/)
    .map((p) => (p.startsWith('~!') ? { text: clean(p.slice(2, -2)), spoiler: true } : { text: clean(p), spoiler: false }))
    .filter((p) => p.text.trim());
}
