import app from '../server/index.js'

// Vercel exposes this function at /api/index. Let Express receive the
// original URL directly; rewriting through a query parameter can drop or
// duplicate query strings when Vercel normalizes catch-all rewrites.
export default function api(req, res) {
  if (!req.url?.startsWith('/api/')) req.url = `/api${req.url?.startsWith('/') ? '' : '/'}${req.url || ''}`
  return app(req, res)
}
