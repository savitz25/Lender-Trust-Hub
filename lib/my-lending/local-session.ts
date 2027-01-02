import 'server-only';

import { createClientIfConfigured } from '@/lib/supabase/server';

export async function readLocalHubUser(): Promise<{
  id: string;
  email: string | null;
  name: string | null;
} | null> {
  try {
    const supabase = await createClientIfConfigured();
    if (!supabase) return null;
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    const meta = data.user.user_metadata as Record<string, unknown> | undefined;
    const full = meta?.full_name;
    const name = meta?.name;
    return {
      id: data.user.id,
      email: data.user.email ?? null,
      name: typeof full === 'string' ? full : typeof name === 'string' ? name : null,
    };
  } catch {
    return null;
  }
}
