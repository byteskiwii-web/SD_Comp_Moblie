import { File, Paths } from 'expo-file-system';
import { apiClient } from './client';
import { API_V1 } from '../constants/config';

/**
 * The joining terms: the employment agreement a new sign-up signs by typing
 * their full name, in English.
 *
 * `required`  a new sign-up who must sign and cannot clock in until they have
 * `reminder`  somebody already working, asked to sign but never blocked
 * `signed`    done -- `signed` carries the record
 * `none`      nothing published, or not applicable: show nothing
 */
export type JoiningTermsState = 'none' | 'required' | 'reminder' | 'signed';

export type JoiningTermsLanguage = {
  code: string;
  label: string;
  policyId: string;
  title: string;
};

export type JoiningTerms = {
  state: JoiningTermsState;
  signed: null | {
    signedAt: string;
    signedName: string;
    language: string | null;
    policyId: string;
    policyVersion: number;
  };
  /** English first when it exists. */
  languages: JoiningTermsLanguage[];
  /** The language the server picked: the one asked for if published, else English, else the first. */
  language: string | null;
  policy: null | {
    id: string;
    title: string;
    summary: string | null;
    version: number;
    language: string | null;
    hasFile: boolean;
    contentType: string | null;
    fileName: string | null;
  };
  /** The name HR holds for this person, shown as "as on your records". */
  recordName: string;
};

export async function getJoiningTerms(language?: string) {
  const res = await apiClient.get<{ success: true; data: JoiningTerms }>('/policies/joining-terms', {
    params: language ? { language } : undefined,
  });
  return res.data.data;
}

export type SignJoiningTermsResult = {
  signedAt: string;
  signedName: string;
  language: string | null;
  /** false when the copy could not be emailed yet; the signature itself is saved either way. */
  emailed: boolean;
};

export async function signJoiningTerms(body: { policyId: string; fullName: string; language: string }) {
  const res = await apiClient.post<{ success: true; data: SignJoiningTermsResult }>('/policies/joining-terms/sign', body);
  return res.data.data;
}

/**
 * Fetch the document into the cache so the phone can open it. Same approach as
 * downloadPolicyFileToCache (headers go to the native downloader, the bytes
 * never pass through a JS Buffer); a different route, because this one is open
 * to a new sign-up who has not yet acknowledged anything. The file name carries
 * the policy id so two languages never collide in the cache.
 */
export async function downloadJoiningTermsFileToCache(policyId: string, fileName: string | null, token: string): Promise<string> {
  const base = (fileName ?? '').replace(/[^\w.\-]/g, '_') || 'joining_terms.pdf';
  const file = await File.downloadFileAsync(
    `${API_V1}/policies/joining-terms/${encodeURIComponent(policyId)}/file`,
    new File(Paths.cache, `${policyId}_${base}`),
    { headers: { Authorization: `Bearer ${token}` }, idempotent: true }
  );
  return file.uri;
}

/**
 * The signature rule, mirrored from the server: Latin letters, spaces, dot,
 * apostrophe and hyphen; 3 to 120 characters once trimmed. A single word is
 * allowed -- plenty of people have one name.
 */
export const SIGNATURE_NAME_REGEX = /^[A-Za-z][A-Za-z .'\-]*$/;

export type SignatureProblem = 'empty' | 'tooShort' | 'tooLong' | 'notEnglish';

export function signatureProblem(raw: string): SignatureProblem | null {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return 'empty';
  if (!SIGNATURE_NAME_REGEX.test(name)) return 'notEnglish';
  if (name.length < 3) return 'tooShort';
  if (name.length > 120) return 'tooLong';
  return null;
}

/** Case, spacing and punctuation do not make a signature a different person. */
export function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  return norm(a) === norm(b);
}
