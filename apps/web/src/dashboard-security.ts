// The dashboard loads Plaid Link and Google Identity on demand. Only styles
// need inline access for the provider widgets and chart layout.
const dashboardPolicy = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' https://cdn.plaid.com/link/v2/stable/link-initialize.js https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "connect-src 'self' https://accounts.google.com/gsi/ https://sheets.googleapis.com https://production.plaid.com https://sandbox.plaid.com",
  "frame-src https://cdn.plaid.com https://accounts.google.com/gsi/",
  "img-src 'self' data:",
  "font-src 'self'",
].join("; ");

export const dashboardHeaders = {
  "Content-Security-Policy": dashboardPolicy,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=63072000",
};
