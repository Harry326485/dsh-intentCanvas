import type { ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'

/** Legacy pre-0.3.0 rejection status returned by `connection.requestRejection`. */
export type LegacyRequestRejection = 401 | 403 | undefined
export type WebAdmission = (request: ConnectionTrustRequest) => LegacyRequestRejection

export function withWebAdmission(route: WebRoute, admission: () => WebAdmission | undefined): WebRoute {
  return {
    ...route,
    handler: (req, res, peer) => {
      const rejection = admission()?.(req)
      if (rejection === undefined) return route.handler(req, res, peer)
      res.writeHead(rejection, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: rejection === 401 ? 'unauthorized' : 'forbidden' }))
    },
  }
}
