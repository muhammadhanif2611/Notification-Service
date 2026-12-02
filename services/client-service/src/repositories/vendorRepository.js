import { supabase } from '@notification-gateway/database';

const VENDOR_METADATA = 'id, name, channel, priority, is_active, created_at';

function isMissingColumnError(error) {
  return error?.code === 'PGRST204' || error?.code === '42703';
}

export async function findAllOrderedByPriority() {
  const { data, error } = await supabase
    .from('vendors')
    .select(VENDOR_METADATA)
    .order('priority', { ascending: true });
  if (error) throw error;
  return data;
}

export async function insert(vendorData) {
  let { data, error } = await supabase
    .from('vendors')
    .insert(vendorData)
    .select(VENDOR_METADATA)
    .single();

  if (error && isMissingColumnError(error) && 'key_version' in vendorData) {
    const { key_version, ...fallbackData } = vendorData;
    ({ data, error } = await supabase
      .from('vendors')
      .insert(fallbackData)
      .select(VENDOR_METADATA)
      .single());
  }

  if (error) throw error;
  return data;
}

export async function updateById(vendorId, updateData) {
  let { data, error } = await supabase
    .from('vendors')
    .update(updateData)
    .eq('id', vendorId)
    .select(VENDOR_METADATA)
    .maybeSingle();

  if (error && isMissingColumnError(error) && 'key_version' in updateData) {
    const { key_version, ...fallbackData } = updateData;
    ({ data, error } = await supabase
      .from('vendors')
      .update(fallbackData)
      .eq('id', vendorId)
      .select(VENDOR_METADATA)
      .maybeSingle());
  }

  if (error) throw error;
  return data;
}

export async function deleteById(vendorId) {
  const { data, error } = await supabase
    .from('vendors')
    .delete()
    .eq('id', vendorId)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data;
}
