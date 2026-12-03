
import { getSupabase, isSupabaseConfigured } from './supabaseClient';

export type Role =
  | 'admin'
  | 'owner'
  | 'finance'
  | 'accountant'
  | 'accounting_manager'
  | 'operations'
  | 'sales';

export interface SessionUser {
  email: string;
  role: Role;
  displayName: string;
}

const apiUrl = (): string =>
  ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '');

export const isApiMode = (): boolean => apiUrl().length > 0;

export const isSupabaseMode = (): boolean => isSupabaseConfigured();

function supabaseErrorKey(error: { message?: string; status?: number } | null): string {
  const msg = (error?.message ?? '').toLowerCase();
  if (msg.includes('invalid login credentials') || msg.includes('invalid email or password')) {
    return 'wrong_credentials';
  }
  if (msg.includes('fetch') || msg.includes('network') || error?.status === 0) {
    return 'server_unreachable';
  }
  return 'server_unreachable';
}

async function sessionUserFromSupabase(userId: string, email: string): Promise<SessionUser> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data } = await supabase
        .from('profiles')
        .select('role, full_name')
        .eq('id', userId)
        .maybeSingle();
      if (data) {
        const role = (data.role as Role) ?? inferRole(email);
        const name = (data.full_name as string | null)?.trim();
        return { email, role, displayName: name ? name : displayNameFor(email) };
      }
    } catch {  }
  }
  return { email, role: inferRole(email), displayName: displayNameFor(email) };
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(raw));
}

export function inferRole(emailRaw: string): Role {
  const email = normalizeEmail(emailRaw);
  const local = email.split('@')[0] ?? '';
  const compact = local.replace(/[^a-z]/g, '');
  if (compact.includes('accountingmanager') || compact.includes('accountsmanager') || compact.includes('accountmanager')) {
    return 'accounting_manager';
  }
  if (compact.includes('accountant') || compact.includes('bookkeeper')) return 'accountant';
  if (compact.includes('finance')) return 'finance';
  if (compact.includes('owner')) return 'owner';
  if (compact.includes('admin')) return 'admin';
  if (compact.includes('operation')) return 'operations';
  return 'sales';
}

export function displayNameFor(emailRaw: string): string {
  const local = normalizeEmail(emailRaw).split('@')[0] ?? 'user';
  const cleaned = local.replace(/[-_.]+/g, ' ').replace(/\b(sales|finance|owner|admin)\b/gi, '').trim();
  if (!cleaned) return 'Dive More User';
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function validateNewPassword(password: string): string | null {
  if (password.length < 8) return 'password_too_short';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return 'password_needs_letter_and_digit';
  return null;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const passwordKey = (email: string) => `divemore.localPassword.${normalizeEmail(email)}`;
const resetKey = 'divemore.passwordReset';

export async function getLocalPasswordHash(email: string): Promise<string | null> {
  try { return localStorage.getItem(passwordKey(email)); } catch { return null; }
}

export async function setLocalPassword(email: string, newPassword: string): Promise<void> {
  const hash = await sha256Hex(`${normalizeEmail(email)}::${newPassword}`);
  try { localStorage.setItem(passwordKey(email), hash); } catch {  }
}

export async function checkLocalPassword(email: string, password: string): Promise<boolean> {
  const stored = await getLocalPasswordHash(email);
  if (!stored) return true;
  const hash = await sha256Hex(`${normalizeEmail(email)}::${password}`);
  return hash === stored;
}


export interface ResetRecord {
  email: string;
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

export const RESET_TTL_MS = 30 * 60 * 1000;
export const RESET_MAX_ATTEMPTS = 5;

export function generateResetCode(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

export async function createResetRecord(email: string): Promise<{ code: string; record: ResetRecord }> {
  const code = generateResetCode();
  const record: ResetRecord = {
    email: normalizeEmail(email),
    codeHash: await sha256Hex(`${normalizeEmail(email)}::${code}`),
    expiresAt: Date.now() + RESET_TTL_MS,
    attempts: 0,
  };
  try { localStorage.setItem(resetKey, JSON.stringify(record)); } catch {  }
  return { code, record };
}

export function loadResetRecord(): ResetRecord | null {
  try {
    const raw = localStorage.getItem(resetKey);
    return raw ? (JSON.parse(raw) as ResetRecord) : null;
  } catch { return null; }
}

export function clearResetRecord(): void {
  try { localStorage.removeItem(resetKey); } catch {  }
}

export async function verifyResetCode(email: string, code: string): Promise<'ok' | 'no_record' | 'expired' | 'too_many_attempts' | 'mismatch'> {
  const record = loadResetRecord();
  if (!record || record.email !== normalizeEmail(email)) return 'no_record';
  if (Date.now() > record.expiresAt) { clearResetRecord(); return 'expired'; }
  if (record.attempts >= RESET_MAX_ATTEMPTS) return 'too_many_attempts';
  const hash = await sha256Hex(`${record.email}::${code.trim()}`);
  if (hash !== record.codeHash) {
    record.attempts += 1;
    try { localStorage.setItem(resetKey, JSON.stringify(record)); } catch {  }
    return 'mismatch';
  }
  return 'ok';
}


async function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(`${apiUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function login(emailRaw: string, password: string): Promise<SessionUser> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) throw new Error('invalid_email');
  if (!password) throw new Error('password_required');

  if (isSupabaseMode()) {
    const supabase = getSupabase();
    if (!supabase) throw new Error('server_unreachable');
    let result;
    try {
      result = await supabase.auth.signInWithPassword({ email, password });
    } catch {
      throw new Error('server_unreachable');
    }
    if (result.error || !result.data.user) {
      throw new Error(supabaseErrorKey(result.error));
    }
    return sessionUserFromSupabase(result.data.user.id, result.data.user.email ?? email);
  }

  if (isApiMode()) {
    const res = await postJson('/api/auth/login', { email, password });
    if (!res.ok) throw new Error(res.status === 401 ? 'wrong_credentials' : 'server_unreachable');
    const data = (await res.json()) as { user?: { email?: string; role?: Role; name?: string }; token?: string };
    if (data.token) { try { sessionStorage.setItem('divemore.token', data.token); } catch {  } }
    return {
      email: data.user?.email ?? email,
      role: data.user?.role ?? inferRole(email),
      displayName: data.user?.name ?? displayNameFor(email),
    };
  }

  const ok = await checkLocalPassword(email, password);
  if (!ok) throw new Error('wrong_credentials');
  try {
    sessionStorage.setItem('divemore.sessionPasswordHash', await sha256Hex(`${email}::${password}`));
    sessionStorage.setItem('divemore.sessionEmail', email);
  } catch {  }
  return { email, role: inferRole(email), displayName: displayNameFor(email) };
}


export async function changePassword(emailRaw: string, currentPassword: string, newPassword: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  if (!currentPassword) throw new Error('password_required');
  if (newPassword === currentPassword) throw new Error('password_unchanged');
  const pwError = validateNewPassword(newPassword);
  if (pwError) throw new Error(pwError);

  if (isSupabaseMode()) {
    const supabase = getSupabase();
    if (!supabase) throw new Error('server_unreachable');
    let reauth;
    try {
      reauth = await supabase.auth.signInWithPassword({ email, password: currentPassword });
    } catch {
      throw new Error('server_unreachable');
    }
    if (reauth.error) throw new Error(supabaseErrorKey(reauth.error));
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw new Error('change_failed');
    return;
  }

  if (isApiMode()) {
    let token: string | null = null;
    try { token = sessionStorage.getItem('divemore.token'); } catch {  }
    const res = await fetch(`${apiUrl()}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ email, currentPassword, newPassword }),
    });
    if (!res.ok) throw new Error(res.status === 401 ? 'wrong_credentials' : 'change_failed');
    return;
  }

  const stored = await getLocalPasswordHash(email);
  const currentHash = await sha256Hex(`${email}::${currentPassword}`);
  if (stored) {
    if (currentHash !== stored) throw new Error('wrong_credentials');
  } else {
    let sessionHash: string | null = null;
    let sessionEmail: string | null = null;
    try {
      sessionHash = sessionStorage.getItem('divemore.sessionPasswordHash');
      sessionEmail = sessionStorage.getItem('divemore.sessionEmail');
    } catch {  }
    if (sessionEmail !== email || !sessionHash || currentHash !== sessionHash) {
      throw new Error('wrong_credentials');
    }
  }

  await setLocalPassword(email, newPassword);
  try {
    sessionStorage.setItem('divemore.sessionPasswordHash', await sha256Hex(`${email}::${newPassword}`));
  } catch {  }
  clearResetRecord();
}

export async function requestPasswordReset(emailRaw: string): Promise<{ demoCode: string | null }> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) throw new Error('invalid_email');
  if (isSupabaseMode()) {
    const supabase = getSupabase();
    if (!supabase) throw new Error('server_unreachable');
    const redirectTo = typeof window !== 'undefined'
      ? `${window.location.origin}/?mode=recovery`
      : undefined;
    await supabase.auth.resetPasswordForEmail(email, { redirectTo }).catch(() => undefined);
    return { demoCode: null };
  }
  if (isApiMode()) {
    await postJson('/api/auth/forgot-password', { email }).catch(() => undefined);
    return { demoCode: null };
  }
  const { code } = await createResetRecord(email);
  return { demoCode: code };
}

export async function resetPassword(emailRaw: string, code: string, newPassword: string): Promise<void> {
  const email = normalizeEmail(emailRaw);
  const pwError = validateNewPassword(newPassword);
  if (pwError) throw new Error(pwError);

  if (isSupabaseMode()) {
    const supabase = getSupabase();
    if (!supabase) throw new Error('server_unreachable');
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData.session) throw new Error('reset_failed');
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw new Error('reset_failed');
    await supabase.auth.signOut().catch(() => undefined);
    return;
  }

  if (isApiMode()) {
    const res = await postJson('/api/auth/reset-password', { email, token: code.trim(), newPassword });
    if (!res.ok) throw new Error('reset_failed');
    return;
  }

  const verdict = await verifyResetCode(email, code);
  if (verdict !== 'ok') throw new Error(`reset_${verdict}`);
  await setLocalPassword(email, newPassword);
  clearResetRecord();
}


export async function signOut(): Promise<void> {
  if (isSupabaseMode()) {
    const supabase = getSupabase();
    if (supabase) await supabase.auth.signOut().catch(() => undefined);
    return;
  }
  try {
    sessionStorage.removeItem('divemore.token');
    sessionStorage.removeItem('divemore.sessionPasswordHash');
    sessionStorage.removeItem('divemore.sessionEmail');
  } catch {  }
}

export async function restoreSession(): Promise<SessionUser | null> {
  if (!isSupabaseMode()) return null;
  const supabase = getSupabase();
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    if (!user?.email) return null;
    return sessionUserFromSupabase(user.id, user.email);
  } catch {
    return null;
  }
}

export function onPasswordRecovery(callback: () => void): () => void {
  if (!isSupabaseMode()) return () => undefined;
  const supabase = getSupabase();
  if (!supabase) return () => undefined;
  const { data } = supabase.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') callback();
  });
  return () => data.subscription.unsubscribe();
}
