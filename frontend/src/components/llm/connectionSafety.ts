/** Whether the key would cross the network unencrypted. */
export function sendsKeyInTheOpen(baseUrl: string, hasKey: boolean): boolean {
  return hasKey && /^http:\/\//i.test(baseUrl.trim())
}
