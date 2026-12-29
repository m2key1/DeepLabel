import { useEffect, useState } from 'react'
import { getSignInOptions, type SignInOptions } from '../api'

/** What this deployment tells everyone, signed in or not; null until it is known. */
export function useSignInOptions(): SignInOptions | null {
  const [options, setOptions] = useState<SignInOptions | null>(null)
  useEffect(() => {
    getSignInOptions().then(setOptions).catch(() => undefined)
  }, [])
  return options
}
