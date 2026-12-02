import { supabase } from '@notification-gateway/database';

const DEFAULT_SCOPES = ['whatsapp:send', 'email:send', 'broadcast'];

function sanitizeApiKeyRecord(record) {
  if (!record) return record;
  const { key_hash, ...safe } = record;
  return {
    ...safe,
    allowed_ips: Array.isArray(safe.allowed_ips) ? safe.allowed_ips : [],
    scopes: Array.isArray(safe.scopes) && safe.scopes.length > 0 ? safe.scopes : [...DEFAULT_SCOPES],
    expires_at: safe.expires_at ?? null,
  };
}

function isMissingColumnError(error) {
  return error?.code === 'PGRST204' || error?.code === '42703';
}

function stripOptionalPhaseColumns(payload) {
  const { allowed_ips, scopes, expires_at, ...core } = payload;
  return core;
}

// Repository akses database tabel 'api_keys' pada client-service.
export async function findByIdWithProject(keyId) {
  const { data, error } = await supabase
    .from('api_keys')
    .select('*, projects(slug, name, owner_id, is_active)')
    .eq('id', keyId)
    .maybeSingle();
  if (error) throw error;
  return data ? sanitizeApiKeyRecord(data) : null;
}

export async function findAll({ ownerId = null, projectId = null } = {}) {
  let query = supabase
    .from('api_keys')
    .select('*, projects!inner(name, slug, owner_id)')
    .order('created_at', { ascending: false });

  if (ownerId) query = query.eq('projects.owner_id', ownerId);
  if (projectId) query = query.eq('project_id', projectId);

  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map(sanitizeApiKeyRecord);
}

export async function insert(keyData) {
  let { data, error } = await supabase
    .from('api_keys')
    .insert(keyData)
    .select('*')
    .single();

  if (error && isMissingColumnError(error) && ('allowed_ips' in keyData || 'scopes' in keyData || 'expires_at' in keyData)) {
    ({ data, error } = await supabase
      .from('api_keys')
      .insert(stripOptionalPhaseColumns(keyData))
      .select('*')
      .single());
  }

  if (error) throw error;
  return sanitizeApiKeyRecord(data);
}

export async function updateById(keyId, updateData) {
  let { data, error } = await supabase
    .from('api_keys')
    .update(updateData)
    .eq('id', keyId)
    .select('*')
    .maybeSingle();

  if (error && isMissingColumnError(error) && ('allowed_ips' in updateData || 'scopes' in updateData || 'expires_at' in updateData)) {
    const fallbackData = stripOptionalPhaseColumns(updateData);
    if (Object.keys(fallbackData).length === 0) {
      throw Object.assign(
        new Error('Security columns (allowed_ips/scopes/expires_at) are not migrated yet. Run Phase 7 & 8 migration SQL first.'),
        { statusCode: 503, errorCode: 'MIGRATION_REQUIRED' }
      );
    }
    ({ data, error } = await supabase
      .from('api_keys')
      .update(fallbackData)
      .eq('id', keyId)
      .select('*')
      .maybeSingle());
  }

  if (error) throw error;
  return sanitizeApiKeyRecord(data);
}

export async function deleteById(keyId) {
  const { error } = await supabase
    .from('api_keys')
    .delete()
    .eq('id', keyId);
  if (error) throw error;
}
