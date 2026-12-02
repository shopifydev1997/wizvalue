import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, onAuthStateChanged, signInWithPopup, signOut as fbSignOut } from 'firebase/auth';
import { auth, googleProvider, db, doc, getDoc } from '../lib/firebase';

interface AuthContextType {
  currentUser: User | null;
  isAdmin: boolean;
  loading: boolean;
  isSigningIn: boolean;
  authError: string | null;
  authErrorCode: string | null;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextType>({
  currentUser: null,
  isAdmin: false,
  loading: true,
  isSigningIn: false,
  authError: null,
  authErrorCode: null,
  loginWithGoogle: async () => {},
  logout: async () => {},
  clearAuthError: () => {}
});

// Privileged root administrator emails synchronized with firestore.rules
const ROOT_ADMIN_EMAILS = new Set([
  'big99webdeveloper@gmail.com',
  'kedar121289@gmail.com'
]);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authErrorCode, setAuthErrorCode] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setCurrentUser(user);
      if (user) {
        setAuthError(null);
        setAuthErrorCode(null);
        // Check if root admin email
        if (user.email && ROOT_ADMIN_EMAILS.has(user.email.toLowerCase())) {
          setIsAdmin(true);
        } else {
          // Check in admins collection
          try {
            const adminDoc = await getDoc(doc(db, 'admins', user.uid));
            setIsAdmin(adminDoc.exists());
          } catch {
            setIsAdmin(false);
          }
        }
      } else {
        setIsAdmin(false);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const clearAuthError = () => {
    setAuthError(null);
    setAuthErrorCode(null);
  };

  const loginWithGoogle = async () => {
    if (isSigningIn) {
      return;
    }
    setIsSigningIn(true);
    setAuthError(null);
    setAuthErrorCode(null);

    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      const code = typeof error?.code === 'string' ? error.code : '';
      const message = typeof error?.message === 'string' ? error.message : '';

      // Gracefully handle common popup closing / cancellation without throwing unhandled exceptions
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        message.includes('Pending promise was never set') ||
        message.includes('cancelled-popup-request')
      ) {
        return;
      }

      console.error('Google Sign-In Error:', error);
      setAuthErrorCode(code || 'auth/unknown');

      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setAuthError(
          `Domain "${host}" is not yet authorized in Firebase Authentication. Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`
        );
      } else if (code === 'auth/popup-blocked') {
        setAuthError(
          'Your browser blocked the Google Sign-In popup. Please allow popups for this site and click "Sign in with Google" again.'
        );
      } else if (code === 'auth/operation-not-allowed') {
        setAuthError(
          'Google Sign-In is not enabled in Firebase Authentication. Enable the Google provider in your Firebase Console.'
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError('Network error while connecting to Google Sign-In. Please check your connection and try again.');
      } else {
        setAuthError(message || 'Google Sign-In failed. Please try again.');
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const logout = async () => {
    clearAuthError();
    try {
      await fbSignOut(auth);
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        isAdmin,
        loading,
        isSigningIn,
        authError,
        authErrorCode,
        loginWithGoogle,
        logout,
        clearAuthError
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
