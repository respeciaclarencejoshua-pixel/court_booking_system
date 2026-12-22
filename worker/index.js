import { createServer } from 'node:http'
import { httpServerHandler } from 'cloudflare:node'
import app from '../server/index.js'

const port = 8080
const server = createServer(app)
server.listen(port)

export default httpServerHandler({ port })
