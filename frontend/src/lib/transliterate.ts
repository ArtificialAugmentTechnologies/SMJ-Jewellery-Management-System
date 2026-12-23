/**
 * Phonetic conversion of names typed in English letters into Tamil or Hindi (Devanagari) script,
 * e.g. "Sakthivel" -> சக்திவேல் / सक्तिवेल. It follows how Indian names are usually spelt in English;
 * it is a best effort, so a customer can also have a corrected Tamil / Hindi name saved
 * (see `localName`), which is used instead.
 */
import type { Lang } from '../i18n';

type Script = 'ta' | 'hi';
type Token = { c: string } | { v: string };

const VOWELS = ['aa', 'ai', 'au', 'ee', 'ei', 'ii', 'oo', 'ou', 'uu', 'a', 'e', 'i', 'o', 'u'];
const CONSONANTS = ['chh', 'ksh', 'sh', 'ch', 'th', 'dh', 'ph', 'bh', 'gh', 'kh', 'jh', 'zh', 'ck', 'tt', 'b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'q', 'r', 's', 't', 'v', 'w', 'x', 'y', 'z'];
const isVowelChar = (ch: string | undefined) => !!ch && 'aeiou'.includes(ch);

/** Splits a lower-case word into consonant / vowel sounds. */
function tokenize(word: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < word.length) {
    const rest = word.slice(i);
    const prevIsConsonant = out.length > 0 && 'c' in out[out.length - 1];
    // A name ending in "ay" ends in a "y" sound (Vijay -> விஜய் / विजय).
    if (rest === 'ay') {
      out.push({ v: 'a' }, { c: 'y' });
      i += 2;
      continue;
    }
    // "ow" / "ay" act as vowels when not followed by a vowel (Gowtham, Jayram).
    if ((rest.startsWith('ow') || rest.startsWith('ay')) && !isVowelChar(rest[2])) {
      out.push({ v: rest.startsWith('ow') ? 'au' : 'ai' });
      i += 2;
      continue;
    }
    // A "y" between consonants or at the end after a consonant is a vowel (Vijayalakshmy -> i).
    if (rest[0] === 'y' && prevIsConsonant && !isVowelChar(rest[1])) {
      out.push({ v: 'i' });
      i += 1;
      continue;
    }
    const v = VOWELS.find((x) => rest.startsWith(x));
    if (v) {
      out.push({ v: v === 'ii' ? 'ee' : v === 'uu' ? 'oo' : v === 'ei' ? 'e' : v === 'ou' ? 'au' : v });
      i += v.length;
      continue;
    }
    const c = CONSONANTS.find((x) => rest.startsWith(x));
    if (c) {
      if (c === 'tt') out.push({ c: 'T' }, { c: 'T' }); // retroflex: Pattu, Chettiar
      else if (c === 'x') out.push({ c: 'k' }, { c: 's' });
      else if (c === 'ck' || c === 'q') out.push({ c: 'k' });
      else if (c === 'c') out.push({ c: rest[1] === 'e' || rest[1] === 'i' ? 's' : 'k' });
      else out.push({ c });
      i += c.length;
      continue;
    }
    i += 1; // unknown letter: skip
  }
  return out;
}

const TA_C: Record<string, string> = {
  k: 'க', kh: 'க', g: 'க', gh: 'க', ch: 'ச', chh: 'ச', j: 'ஜ', jh: 'ஜ', z: 'ஜ', zh: 'ழ',
  t: 'த', th: 'த', d: 'த', dh: 'த', T: 'ட', n: 'ன', p: 'ப', ph: 'ஃப', f: 'ஃப', b: 'ப', bh: 'ப',
  m: 'ம', y: 'ய', r: 'ர', l: 'ல', v: 'வ', w: 'வ', s: 'ச', sh: 'ஷ', h: 'ஹ', ksh: 'க்ஷ',
};
const TA_V: Record<string, [string, string]> = {
  a: ['அ', ''], aa: ['ஆ', 'ா'], i: ['இ', 'ி'], ee: ['ஈ', 'ீ'], u: ['உ', 'ு'], oo: ['ஊ', 'ூ'],
  e: ['ஏ', 'ே'], ai: ['ஐ', 'ை'], o: ['ஓ', 'ோ'], au: ['ஔ', 'ௌ'],
};
const HI_C: Record<string, string> = {
  k: 'क', kh: 'ख', g: 'ग', gh: 'घ', ch: 'च', chh: 'छ', j: 'ज', jh: 'झ', z: 'ज़', zh: 'ज़',
  t: 'त', th: 'त', d: 'द', dh: 'ध', T: 'ट', n: 'न', p: 'प', ph: 'फ', f: 'फ़', b: 'ब', bh: 'भ',
  m: 'म', y: 'य', r: 'र', l: 'ल', v: 'व', w: 'व', s: 'स', sh: 'श', h: 'ह', ksh: 'क्ष',
};
const HI_V: Record<string, [string, string]> = {
  a: ['अ', ''], aa: ['आ', 'ा'], i: ['इ', 'ि'], ee: ['ई', 'ी'], u: ['उ', 'ु'], oo: ['ऊ', 'ू'],
  e: ['ए', 'े'], ai: ['ऐ', 'ै'], o: ['ओ', 'ो'], au: ['औ', 'ौ'],
};

/** Single letters (initials such as the "S" in "Hariharan S") are read out as letter names. */
const LETTERS: Record<Script, string[]> = {
  ta: ['ஏ', 'பி', 'சி', 'டி', 'ஈ', 'எஃப்', 'ஜி', 'ஹெச்', 'ஐ', 'ஜே', 'கே', 'எல்', 'எம்', 'என்', 'ஓ', 'பி', 'க்யூ', 'ஆர்', 'எஸ்', 'டி', 'யூ', 'வி', 'டபிள்யூ', 'எக்ஸ்', 'வை', 'இசட்'],
  hi: ['ए', 'बी', 'सी', 'डी', 'ई', 'एफ़', 'जी', 'एच', 'आई', 'जे', 'के', 'एल', 'एम', 'एन', 'ओ', 'पी', 'क्यू', 'आर', 'एस', 'टी', 'यू', 'वी', 'डब्ल्यू', 'एक्स', 'वाई', 'ज़ेड'],
};

function convertWord(word: string, script: Script): string {
  const lower = word.toLowerCase();
  if (lower.length === 1) return LETTERS[script][lower.charCodeAt(0) - 97] ?? word;
  const tokens = tokenize(lower);
  const C = script === 'ta' ? TA_C : HI_C;
  const V = script === 'ta' ? TA_V : HI_V;
  const virama = '்';
  const halant = '्';
  let out = '';

  tokens.forEach((tok, i) => {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const isLast = i === tokens.length - 1;
    if ('v' in tok) {
      // A vowel on its own (word start or after another vowel) uses the full letter.
      if (!prev || 'v' in prev) out += V[tok.v][0];
      return;
    }
    const nextC = next && 'c' in next ? next.c : null;
    let letter = C[tok.c];
    if (script === 'ta') {
      if (tok.c === 'n') {
        if (i === 0 || nextC === 't' || nextC === 'th' || nextC === 'd' || nextC === 'dh') letter = 'ந';
        else if (nextC === 'k' || nextC === 'g') letter = 'ங';
      }
      // "s" before a consonant or at the end is ஸ (Srinivasan, Ganes); otherwise ச (Sakthivel).
      if (tok.c === 's' && (nextC || isLast)) letter = 'ஸ';
      // "ch" between vowels is doubled in Tamil (Sachin -> சச்சின்).
      if (tok.c === 'ch' && prev && 'v' in prev && next && 'v' in next) letter = 'ச்ச';
    } else if (tok.c === 'n' && nextC && 'kgcjtdpbT'.includes(nextC[0]) && nextC !== 'n') {
      out += 'ं'; // anusvara before a consonant (Shankar -> शंकर)
      return;
    }

    if (next && 'v' in next) {
      // Final "a" of a name is long (Divya -> திவ்யா / दिव्या).
      const vowel = next.v === 'a' && i + 1 === tokens.length - 1 ? 'aa' : next.v;
      out += letter + V[vowel][1];
    } else if (script === 'ta') {
      out += letter + virama;
    } else {
      // Hindi leaves the last consonant bare (Hariharan -> हरिहरन) and joins clusters with a halant.
      out += isLast ? letter : letter + halant;
    }
  });
  return out;
}

/** Converts an English-letter name into Tamil or Hindi script. Text already in another script is kept. */
export function transliterateName(name: string, script: Script): string {
  if (!/[A-Za-z]/.test(name)) return name;
  return name.replace(/[A-Za-z]+/g, (w) => convertWord(w, script));
}

/**
 * The name to show in the chosen language: a saved Tamil / Hindi name if there is one,
 * otherwise the English name converted automatically. English shows the name as typed.
 */
export function localName(lang: Lang, name: string | null | undefined, nameTa?: string | null, nameHi?: string | null): string {
  if (!name) return '';
  if (lang === 'ta') return nameTa?.trim() || transliterateName(name, 'ta');
  if (lang === 'hi') return nameHi?.trim() || transliterateName(name, 'hi');
  return name;
}
