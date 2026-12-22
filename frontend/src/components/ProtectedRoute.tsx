
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { LoaderCircle, AlertCircle } from 'lucide-react'
import { useAuth } from '../context/AuthContext'

export default function ProtectedRoute() {
  const {
    isAuthenticated,
    isLoading,
    authError,
  } = useAuth()

  const location = useLocation()

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8F9FD]">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-500">
          <LoaderCircle
            size={24}
            className="animate-spin text-indigo-600"
          />
          Restoring your session...
        </div>
      </div>
    )
  }

  if (authError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#F8F9FD]">
        <AlertCircle size={32} className="text-red-500" />

        <p className="text-sm text-slate-600">
          {authError}
        </p>

        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white hover:bg-indigo-700"
        >
          Try Again
        </button>
      </div>
    )
  }

  if (!isAuthenticated) {
    return (
      <Navigate
        to="/login"
        state={{ from: location }}
        replace
      />
    )
  }

  return <Outlet />
}
