import app from '../server/index.js'

export default function api(req, res) {
  // Vercel's rewrite sends every /api/* request here and preserves its
  // original path in the `path` query parameter.
  const requestUrl = new URL(req.url, `https://${req.headers.host || 'localhost'}`)
  const rewrittenPath = Array.isArray(req.query?.path) ? req.query.path.join('/') : req.query?.path
  const apiPath = rewrittenPath || requestUrl.searchParams.get('path') || requestUrl.pathname.replace(/^\/api\/?/, '')

  if (!apiPath) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    return res.end(JSON.stringify({ error: 'API route path is missing.' }))
  }

  requestUrl.searchParams.delete('path')
  req.url = `/api/${apiPath.replace(/^\/+/, '')}${requestUrl.search}`
  return app(req, res)
}
