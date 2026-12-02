const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escapes HTML special characters in untrusted text (e.g. template variables)
 * to prevent HTML/phishing injection inside email bodies.
 * @param {any} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Sanitizes HTML content for outbound emails by removing active/dangerous tags,
 * inline event handlers, and dangerous URL protocols (`javascript:`, `vbscript:`, `data:text/html`).
 * @param {string} html
 * @returns {string}
 */
export function sanitizeEmailHtml(html) {
  if (typeof html !== 'string' || !html) return html;

  return html
    // Remove script, iframe, object, embed, form, base, meta tags (with or without closing tags)
    .replace(/<\s*(script|iframe|object|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*\/?\s*(script|iframe|object|embed|form|base|meta)\b[^>]*>/gi, '')
    // Remove inline event handler attributes (e.g., onload=, onclick=, onerror=)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize dangerous URI schemes inside href/src/action/formaction attributes
    .replace(
      /(href|src|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)\s*:[^"']*\2/gi,
      '$1=$2#$2'
    )
    .replace(
      /(href|src|action|formaction)\s*=\s*(?:javascript|vbscript)\s*:[^\s>]+/gi,
      '$1="#"'
    )
    // Remove legacy CSS expression(...)
    .replace(/expression\s*\([^)]*\)/gi, '');
}
