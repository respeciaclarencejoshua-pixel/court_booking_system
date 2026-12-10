import app from '../server/index.js'

export default function api(req, res) {
  // Vercel may pass a catch-all function the path without its /api mount point.
  if (!req.url.startsWith('/api/')) req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`
  return app(req, res)
}
