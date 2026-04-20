import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const hasEnv = Boolean(url && key);
export const supabase = hasEnv ? createClient(url, key) : null;
