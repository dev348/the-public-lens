/**
 * Author profile shown in the box at the end of each article and on the About page.
 * The details come from src/data/profile.json, which the Drive sync updates from the
 * "Profile" folder in Mithila's Drive (see scripts/profile.mjs). Edit them there, not here.
 */
import profile from '../data/profile.json';

type Lang = 'en' | 'mr';
interface Profile {
  name: Partial<Record<Lang, string>>;
  role: Partial<Record<Lang, string>>;
  bio: Partial<Record<Lang, string>>;
  photo?: string | null;
}

export interface Author {
  names: string[];
  name: Record<Lang, string>;
  initials: string;
  photo?: string;
  role: Record<Lang, string>;
  bio: Record<Lang, string>;
}

const p = profile as Profile;
const both = (v: Partial<Record<Lang, string>>, fallback = ''): Record<Lang, string> => ({
  en: v.en || v.mr || fallback,
  mr: v.mr || v.en || fallback,
});
const name = both(p.name, 'Mithila Manohar Raut');

export const AUTHORS: Author[] = [
  {
    // Articles may spell the name in short or long form, in English or Marathi.
    names: [...new Set([name.en, name.mr, 'Mithila Manohar Raut', 'Mithila Raut', 'मिथिला मनोहर राऊत', 'मिथिला राऊत'])],
    name,
    initials: name.en.split(/\s+/).filter(Boolean).map((w) => w[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join('').toUpperCase(),
    photo: p.photo || undefined,
    role: both(p.role),
    bio: both(p.bio),
  },
];

export function findAuthor(name: string): Author | undefined {
  const n = name.trim().toLowerCase();
  return AUTHORS.find((a) => a.names.some((x) => x.toLowerCase() === n));
}

/** The site founder (first profile). */
export const FOUNDER = AUTHORS[0];
