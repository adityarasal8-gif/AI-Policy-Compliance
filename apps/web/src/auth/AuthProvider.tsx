import { createContext, useContext, useEffect, useState } from "react";
import { createUserWithEmailAndPassword, GoogleAuthProvider, onAuthStateChanged,
  signInWithPopup, signInWithEmailAndPassword, signOut as logout, type User } from "firebase/auth";
import { SWRConfig } from "swr";
import { firebaseServices, firebaseSetupMessage } from "./firebase";
import { disconnectGmail, membership, type Membership } from "../api/complianceApi";

export type WorkspaceRole = Membership["role"];
export type WorkspaceProfile = Membership & { uid: string; email: string; displayName: string };
type Credentials = { email: string; password: string };
type AuthState = {
  user: User | null;
  profile: WorkspaceProfile | null;
  loading: boolean;
  error: string;
  signIn: (input: Credentials) => Promise<void>;
  signUp: (input: Credentials) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
};
const AuthContext = createContext<AuthState | null>(null);
const auth = firebaseServices?.auth;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<WorkspaceProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function refresh() {
    const current = auth?.currentUser;
    if (!current) return;
    const data = await membership();
    if (auth?.currentUser === current) {
      setProfile({ ...data, uid:current.uid, email:current.email ?? "", displayName:current.displayName ?? current.email ?? "User" });
      setError("");
    }
  }

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      setError(firebaseSetupMessage());
      return;
    }
    return onAuthStateChanged(auth, async current => {
      setUser(current);
      setProfile(null);
      setLoading(Boolean(current));
      if (!current) return;
      try {
        await refresh();
      } catch (e) {
        if (auth.currentUser !== current) return;
        sessionStorage.removeItem("workspace-" + current.uid);
        setError(e instanceof Error ? e.message : "Workspace unavailable.");
        await logout(auth);
      } finally {
        if (auth.currentUser === current) setLoading(false);
      }
    });
  }, []);

  const value: AuthState = {
    user, profile, loading, error, refresh,
    async signIn({email,password}) { await signInWithEmailAndPassword(auth!,email,password); },
    async signUp({email,password}) { await createUserWithEmailAndPassword(auth!,email,password); },
    async signInWithGoogle() {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({prompt:"select_account"});
      await signInWithPopup(auth!, provider);
    },
    async signOut() {
      if (user) sessionStorage.removeItem("workspace-" + user.uid);
      await disconnectGmail().catch(() => undefined);
      await logout(auth!);
    }
  };
  return <AuthContext.Provider value={value}>
    <SWRConfig key={(profile?.uid ?? "") + profile?.workspaceId} value={{provider: () => new Map(), refreshInterval: 45000, shouldRetryOnError:false}}>
      {children}
    </SWRConfig>
  </AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("Missing auth provider");
  return context;
}
