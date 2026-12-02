import * as clientService from '../services/clientService.js';

// Controller endpoint manajemen proyek, API key, template, vendor SMTP, dan pengecekan webhook.
function getUserId(req) {
  return req.user?.userId ?? req.headers['x-user-id'] ?? null;
}

function getUserRole(req) {
  return req.user?.role ?? req.headers['x-user-role'] ?? 'user';
}

export async function getProjects(req, res, next) {
  try {
    const user = req.user || {
      userId: getUserId(req),
      role: getUserRole(req)
    };
    const data = await clientService.listProjects(user);
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function getProjectById(req, res, next) {
  try {
    const data = await clientService.getProjectById(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function createProject(req, res, next) {
  try {
    const data = await clientService.createProject(req.body, getUserId(req), getUserRole(req));
    const isPending = !data.is_active;
    return res.status(201).json({
      success: true,
      message: isPending
        ? 'Pengajuan proyek berhasil dikirim. Menunggu persetujuan admin.'
        : 'Proyek berhasil dibuat.',
      data
    });
  } catch (err) { next(err); }
}

export async function approveProject(req, res, next) {
  try {
    const data = await clientService.approveProject(req.params.id, req.body, getUserId(req));
    return res.json({
      success: true,
      message: 'Proyek berhasil disetujui dan diaktifkan.',
      data
    });
  } catch (err) { next(err); }
}

export async function updateProject(req, res, next) {
  try {
    const data = await clientService.updateProject(req.params.id, req.body, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'Project updated successfully', data });
  } catch (err) { next(err); }
}

export async function deleteProject(req, res, next) {
  try {
    const data = await clientService.deleteProject(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'Project deleted successfully', data });
  } catch (err) { next(err); }
}

export async function checkWebhookHealth(req, res, next) {
  try {
    const data = await clientService.checkWebhookHealth(req.params.projectId, getUserId(req), getUserRole(req));
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function listApiKeys(req, res, next) {
  try {
    const data = await clientService.listApiKeys(req.query.projectId || null, getUserId(req), getUserRole(req));
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function generateApiKey(req, res, next) {
  try {
    const data = await clientService.generateApiKey(req.body, getUserId(req), getUserRole(req));
    return res.status(201).json({ success: true, message: 'API Key generated. Save the raw key — it will not be shown again.', data });
  } catch (err) { next(err); }
}

export async function regenerateApiKey(req, res, next) {
  try {
    const data = await clientService.regenerateApiKey(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'API Key regenerated. Save the raw key — it will not be shown again.', data });
  } catch (err) { next(err); }
}

export async function deactivateApiKey(req, res, next) {
  try {
    const data = await clientService.deactivateApiKey(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'API Key deactivated successfully', data });
  } catch (err) { next(err); }
}

export async function updateApiKey(req, res, next) {
  try {
    const data = await clientService.updateApiKey(req.params.id, req.body, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'API Key updated successfully', data });
  } catch (err) { next(err); }
}

export async function deleteApiKey(req, res, next) {
  try {
    const data = await clientService.deleteApiKey(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'API Key deleted successfully', data });
  } catch (err) { next(err); }
}

export async function getTemplates(req, res, next) {
  try {
    const data = await clientService.listTemplates(req.query.projectId, getUserId(req), getUserRole(req));
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function createTemplate(req, res, next) {
  try {
    const data = await clientService.createTemplate(req.body, getUserId(req), getUserRole(req));
    return res.status(201).json({ success: true, message: 'Template berhasil dibuat dan siap digunakan.', data });
  } catch (err) { next(err); }
}

export async function updateTemplate(req, res, next) {
  try {
    const data = await clientService.updateTemplate(req.params.id, req.body, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'Template berhasil diperbarui dan siap digunakan.', data });
  } catch (err) { next(err); }
}

export async function deleteTemplate(req, res, next) {
  try {
    const data = await clientService.deleteTemplate(req.params.id, getUserId(req), getUserRole(req));
    return res.json({ success: true, message: 'Template deleted successfully', data });
  } catch (err) { next(err); }
}

export async function getVendors(req, res, next) {
  try {
    const data = await clientService.listVendors();
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function createVendor(req, res, next) {
  try {
    const data = await clientService.createVendor(req.body, getUserId(req));
    return res.status(201).json({ success: true, message: 'Vendor registered successfully', data });
  } catch (err) { next(err); }
}

export async function updateVendor(req, res, next) {
  try {
    const data = await clientService.updateVendor(req.params.id, req.body, getUserId(req));
    return res.json({ success: true, message: 'Vendor updated successfully', data });
  } catch (err) { next(err); }
}

export async function deleteVendor(req, res, next) {
  try {
    const data = await clientService.deleteVendor(req.params.id, getUserId(req));
    return res.json({ success: true, message: 'Vendor deleted successfully', data });
  } catch (err) { next(err); }
}
