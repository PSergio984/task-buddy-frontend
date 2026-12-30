import {
  createContext,
  useContext,
  useState,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  type ReactNode,
} from "react"
import { api } from "@/lib/api"
import axios from "axios"
import {
  safeLocalStorageGet,
  safeLocalStorageRemove,
  safeLocalStorageSet,
} from "@/lib/is-browser"
import { queryClient } from "@/lib/query-client"
import { clearMutations } from "@/lib/sync-queue"
import {
  getAuthErrorMessage,
  normalizeAuthUser,
  sanitizeEmail,
  sanitizePassword,
  sanitizeUsername,
  type AuthUser,
} from "@/lib/auth"

interface AuthContextType {
  user: AuthUser | null
  loading: boolean
  error: string | null
  /** username field carries the email value — OAuth2 spec field name */
  login: (credentials: { username: string; password: string }) => Promise<void>
  register: (credentials: {
    username: string
    email: string
    password: string
  }) => Promise<void>
  logout: () => Promise<void>
  refreshUser: () => Promise<AuthUser | null>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

const USER_STORAGE_KEY = "auth_user"

function readStoredUser(): AuthUser | null {
  const s = safeLocalStorageGet(USER_STORAGE_KEY)
  if (!s) return null
  try {
    return JSON.parse(s) as AuthUser
  } catch {
    safeLocalStorageRemove(USER_STORAGE_KEY)
    return null
  }
}

export function AuthProvider({ children }: Readonly<{ children: ReactNode }>) {
  const [user, setUser] = useState<AuthUser | null>(readStoredUser)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const userId = user?.id ?? null
  const userIdRef = useRef(userId)
  useEffect(() => {
    userIdRef.current = userId
  }, [userId])

  const logout = useCallback(async () => {
    // Capture before clearing state: the queued offline mutations are
    // per-account, and re-logging into the same account must not resurrect
    // stale edits the user thought were discarded.
    const currentUserId = userIdRef.current
    await Promise.resolve()
    try {
      await api.post("/api/v1/users/logout", {})
    } catch (err) {
      console.error(
        "Logout request failed, cleaning up local session anyway.",
        err
      )
    }
    setUser(null)
    setError(null)
    safeLocalStorageRemove(USER_STORAGE_KEY)
    queryClient.clear()
    if (currentUserId !== null) {
      void clearMutations(currentUserId)
    }
  }, [])

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    await Promise.resolve()
    // A slow response must not overwrite or sign out an account that replaced
    // this one meanwhile. Storage, not state: login() stores before calling us.
    const requestedId = readStoredUser()?.id
    try {
      const response = await api.get("/api/v1/users/me")
      if (readStoredUser()?.id !== requestedId) return null
      const nextUser = normalizeAuthUser(response.data)
      if (nextUser) {
        setUser(nextUser)
        safeLocalStorageSet(USER_STORAGE_KEY, JSON.stringify(nextUser))
      }
      setError(null)
      return nextUser
    } catch (err: unknown) {
      if (readStoredUser()?.id !== requestedId) return null
      if (axios.isAxiosError(err)) {
        if (err.response?.status === 401) {
          // Token is invalid/expired or not present
          const expiredUserId = userIdRef.current
          setUser(null)
          safeLocalStorageRemove(USER_STORAGE_KEY)
          queryClient.clear()
          if (expiredUserId !== null) {
            void clearMutations(expiredUserId)
          }
        } else {
          setError(
            (err.response?.data as { detail?: string })?.detail ||
              "Failed to refresh user profile"
          )
        }
      } else {
        setError("Failed to refresh user profile")
      }
      return null
    } finally {
      setLoading(false)
    }
  }, [])

  // On mount, attempt to refresh the user and listen for unauthorized events
  useEffect(() => {
    let mounted = true

    // Initial refresh
    const init = async () => {
      // Small delay to ensure mount is stable
      await Promise.resolve()
      if (mounted) {
        await refreshUser()
      }
    }

    void init()

    const handleUnauthorized = () => {
      logout()
    }

    globalThis.addEventListener("auth:unauthorized", handleUnauthorized)
    return () => {
      mounted = false
      globalThis.removeEventListener("auth:unauthorized", handleUnauthorized)
    }
  }, [refreshUser, logout])

  // Tabs share one session cookie: when another tab signs out or switches
  // account, this tab must follow instead of acting as the old account.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== USER_STORAGE_KEY && event.key !== null) return
      const nextUser = readStoredUser()
      if ((nextUser?.id ?? null) === userIdRef.current) return
      queryClient.clear()
      setUser(nextUser)
    }
    globalThis.addEventListener("storage", handleStorage)
    return () => globalThis.removeEventListener("storage", handleStorage)
  }, [])

  const login = useCallback(
    async (credentials: { username: string; password: string }) => {
      setLoading(true)
      setError(null)
      try {
        const body = new URLSearchParams()
        const identifier = credentials.username.includes("@")
          ? sanitizeEmail(credentials.username)
          : sanitizeUsername(credentials.username)
        body.set("username", identifier)
        body.set("password", sanitizePassword(credentials.password))

        const response = await api.post("/api/v1/users/token", body, {
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
        })

        // Backend now sets the HttpOnly cookie automatically.
        // We just need to normalize the user data from the response.
        const nextUser = normalizeAuthUser(response.data)
        if (!nextUser) {
          throw new Error(
            "Login succeeded but user data is missing from the response."
          )
        }
        setUser(nextUser)
        safeLocalStorageSet(USER_STORAGE_KEY, JSON.stringify(nextUser))
        await refreshUser()
      } catch (err) {
        setError(getAuthErrorMessage(err, "Login failed."))
        throw err
      } finally {
        setLoading(false)
      }
    },
    [refreshUser]
  )

  const register = useCallback(
    async (credentials: {
      username: string
      email: string
      password: string
    }) => {
      setLoading(true)
      setError(null)
      try {
        const response = await api.post("/api/v1/users/register", {
          username: sanitizeUsername(credentials.username),
          email: sanitizeEmail(credentials.email),
          password: sanitizePassword(credentials.password),
        })

        const nextUser = normalizeAuthUser(response.data)
        if (nextUser) {
          setUser(nextUser)
          safeLocalStorageSet(USER_STORAGE_KEY, JSON.stringify(nextUser))
          await refreshUser()
        }
        setError(null)
      } catch (err) {
        setError(getAuthErrorMessage(err, "Registration failed."))
        throw err
      } finally {
        setLoading(false)
      }
    },
    [refreshUser]
  )
  const value = useMemo(
    () => ({
      user,
      loading,
      error,
      login,
      register,
      logout,
      refreshUser,
    }),
    [user, loading, error, login, register, logout, refreshUser]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within AuthProvider")
  }
  return context
}
