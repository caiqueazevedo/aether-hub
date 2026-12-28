// Keep document responses download-only. Render text as text, never as HTML.
export const CHAT_TEXT_BYTES = 256 * 1024;
const textExtensions = ['txt', 'md', 'csv', 'json', 'log'];
const downloadExtensions = ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'];
export const CHAT_DOCUMENT_ACCEPT = [...textExtensions, ...downloadExtensions].map(ext => '.' + ext).join(',');
export function chatDocumentType(name: string): 'text/plain' | 'application/octet-stream' | null {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (!name.includes('.')) return null;
  return textExtensions.includes(ext) ? 'text/plain' : downloadExtensions.includes(ext) ? 'application/octet-stream' : null;
}
