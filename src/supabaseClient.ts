
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (): string =>
  ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').trim();

const supabaseAnonKey = (): string =>
  ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '').trim();

export const isSupabaseConfigured = (): boolean =>
  supabaseUrl().length > 0 && supabaseAnonKey().length > 0;

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!client) {
    client = createClient(supabaseUrl(), supabaseAnonKey());
  }
  return client;
}
