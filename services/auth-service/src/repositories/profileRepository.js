import { supabase } from '@notification-gateway/database';

/**
 * Repository layer untuk akses database tabel 'profiles'.
 * Semua query database untuk user profiles ada di sini.
 */

export async function findByEmail(email) {
  const { data, error } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function findById(id) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function findActiveByEmail(email) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('email', email)
    .eq('is_active', true)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function insert(profileData) {
  const { data, error } = await supabase
    .from('profiles')
    .insert(profileData)
    .select('id, email, name, role, created_at')
    .single();
  if (error) throw error;
  return data;
}

export async function updateLastLogin(userId) {
  await supabase
    .from('profiles')
    .update({ last_login_at: new Date().toISOString() })
    .eq('id', userId);
}

export async function findAll() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, name, role, is_active, last_login_at, created_at')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

export async function setActive(id, isActive) {
  const { data, error } = await supabase
    .from('profiles')
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('id, email, name, role, is_active')
    .single();
  if (error) throw error;
  return data;
}

export async function remove(id) {
  const { error } = await supabase
    .from('profiles')
    .delete()
    .eq('id', id);
  if (error) throw error;
  return true;
}

export async function update(id, updateData) {
  const { data, error } = await supabase
    .from('profiles')
    .update({ ...updateData, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('id, email, name, role, is_active, created_at')
    .single();
  if (error) throw error;
  return data;
}

export async function updateMfa(id, mfaFields) {
  const { data, error } = await supabase
    .from('profiles')
    .update({ ...mfaFields, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('id, email, name, role, mfa_enabled')
    .single();
  if (error) {
    if (error.code === 'PGRST204' || error.code === '42703') {
      const migrationErr = new Error('MFA database columns are not migrated yet. Run Phase 7 migration SQL first.');
      migrationErr.statusCode = 503;
      migrationErr.errorCode = 'MIGRATION_REQUIRED';
      throw migrationErr;
    }
    throw error;
  }
  return data;
}
