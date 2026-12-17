import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { getMe, type AccountRole, type Me } from './api'
import { ChooseNewPasswordPage } from './pages/ChooseNewPasswordPage'
import { PendingPage } from './pages/PendingPage'

interface Auth {
  id: number
  user: string
  role: AccountRole
  isAdmin: boolean
  canEdit: boolean // anyone who isn't read-only globally
  /** What this person may ask the backend for, resolved from their role and the
   *  exceptions an admin made. The backend checks it too - this only decides whether
   *  a control is worth showing. */
  can: (capability: string) => boolean
  /** Whether a person may set their own password here, which needs Authentik's API. */
  passwordChange: boolean
  /** Whether self-service email invitations are configured on this instance. */
  invitations: boolean
}

const AuthContext = createContext<Auth | null>(null)

// Fetches identity once. A 401 is swallowed by the api client, which redirects to
// /api/login, so `auth` simply stays null and the app renders nothing until the
// bounce completes.
export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<Auth | null>(null)
  const [waiting, setWaiting] = useState<Me | null>(null)
  useEffect(() => {
    getMe()
      .then((me) => me.pending || me.password_change_due ? setWaiting(me) :
        setAuth({
          id: me.id,
          user: me.user,
          role: me.role,
          isAdmin: me.role === 'admin',
          canEdit: (me.role as string) !== 'viewer',
          // An admin may do everything by virtue of being one, whatever the list says.
          can: (capability) => me.role === 'admin' || (me.capabilities ?? []).includes(capability),
          passwordChange: me.password_change,
          invitations: Boolean(me.invitations),
        }),
      )
      .catch(() => undefined)
  }, [])
  if (waiting) return waiting.pending ? <PendingPage me={waiting} /> : <ChooseNewPasswordPage me={waiting} />
  if (!auth) return null
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth used outside AuthProvider')
  return auth
}
