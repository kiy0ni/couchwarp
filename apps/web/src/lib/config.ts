import { useEffect, useState } from 'react'

/** What this Couchwarp server offers. Mirrors `/api/config`. */
export interface ServerConfig {
  publicRooms: boolean
  relay: boolean
  /** E-mails go out: confirmation links and forgotten passwords work. */
  email: boolean
  /** The Discord application's id (status, `/couchwarp` commands), or null. */
  discord: string | null
}

let cached: Promise<ServerConfig> | null = null

/** Asked once per page load; until then, null. */
export function useServerConfig(): ServerConfig | null {
  const [config, setConfig] = useState<ServerConfig | null>(null)
  useEffect(() => {
    cached ??= fetch('/api/config')
      .then((response) => response.json() as Promise<ServerConfig>)
      .catch(() => ({ publicRooms: false, relay: false, email: false, discord: null }))
    cached.then(setConfig)
  }, [])
  return config
}
