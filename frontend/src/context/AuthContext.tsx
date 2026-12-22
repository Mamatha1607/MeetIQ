
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import axios from 'axios'
import { useQueryClient } from '@tanstack/react-query'
import {
  loginUser,
  registerUser,
  getCurrentUser,
  type AuthCredentials,
  type User,
} from '../services/auth'
import {
  getAccessToken,
  setAccessToken,
} from '../services/api'

interface AuthContextType {
  user: User | null
  isAuthenticated: boolean
  isLoading: boolean
  authError: string | null
  login: (credentials: AuthCredentials) => Promise<void>
  register: (credentials: AuthCredentials) => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthContextType | undefined>(
  undefined
)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)

  const queryClient = useQueryClient()

  useEffect(() => {
    let cancelled = false

    const restoreSession = async () => {
      const token = getAccessToken()

      if (!token) {
        setIsLoading(false)
        return
      }

      try {
        const currentUser = await getCurrentUser()

        if (!cancelled) {
          setUser(currentUser)
        }
      } catch (error) {
        if (cancelled) return

        if (
          axios.isAxiosError(error) &&
          [401, 403].includes(error.response?.status ?? 0)
        ) {
          setAccessToken(null)
          setUser(null)
          queryClient.clear()
        } else {
          setAuthError(
            'Unable to verify your session. Please try again.'
          )
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false)
        }
      }
    }

    void restoreSession()

    return () => {
      cancelled = true
    }
  }, [queryClient])

  const login = async (credentials: AuthCredentials) => {
    const tokenResponse = await loginUser(credentials)

    setAccessToken(tokenResponse.access_token)

    try {
      const currentUser = await getCurrentUser()

      queryClient.clear()
      setAuthError(null)
      setUser(currentUser)
    } catch (error) {
      setAccessToken(null)
      throw error
    }
  }

  const register = async (credentials: AuthCredentials) => {
    await registerUser(credentials)
    await login(credentials)
  }

  const logout = () => {
    setAccessToken(null)
    setUser(null)
    setAuthError(null)
    queryClient.clear()
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: user !== null,
        isLoading,
        authError,
        login,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)

  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider')
  }

  return context
}
