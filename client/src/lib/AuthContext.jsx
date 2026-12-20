import { retrySessions } from './recitation/outbox.js';
import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { api, setCacheOwner } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Daten-Speicher immer an die gerade angemeldete Person binden -- schon beim
  // Rendern (vor den Seiten), damit nie Daten einer anderen Person aufblitzen.
  setCacheOwner(user?.id);
  useEffect(() => {
    const retry = () => retrySessions(user?.id);
    retry();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [user?.id]);

  const refresh = useCallback(async () => {
    try {
      const { user } = await api.get('/auth/me');
      setUser(user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const [unreachable,setUnreachable]=useState(false);
  const startup=useRef(null);
  const checkSession=useCallback(()=>{
    if (startup.current) return;
    setLoading(true);
    setUnreachable(false);
    const task=startup.current=api.get('/auth/me');
    task.then(({user})=>{
      if (startup.current===task) setUser(user);
    }).catch(err=>{
      if (startup.current===task) setUnreachable(Boolean(err.network));
    }).finally(()=>{
      if (startup.current===task) {
        startup.current=null;
        setLoading(false);
      }
    });
  },[]);
  useEffect(()=>{checkSession();},[checkSession]);
  useEffect(()=>{
    if (!unreachable || user) return;
    const timer=setTimeout(checkSession,15000);
    window.addEventListener('online',checkSession);
    return ()=>{clearTimeout(timer);window.removeEventListener('online',checkSession);};
  },[unreachable,user,checkSession]);

  const login = async (email, password) => {
    const { user } = await api.post('/auth/login', { email, password });
    startup.current=null;
    setLoading(false);
    setUnreachable(false);
    setUser(user);
    return user;
  };

  const register = async (payload) => {
    const { user } = await api.post('/auth/register', payload);
    startup.current=null;
    setLoading(false);
    setUnreachable(false);
    setUser(user);
    return user;
  };

  // Offene Registrierung ohne Einladung/Klasse: Konto bleibt "pending", kein
  // automatischer Login (Server gibt bewusst keinen Token zurück).
  const registerOpen = async (payload) => {
    await api.post('/auth/register-open', payload);
  };

  const logout = async () => {
    await api.post('/auth/logout');
    setUser(null);
  };

  const updateName = async (name) => {
    const { user } = await api.patch('/me', { name });
    setUser(user);
    return user;
  };

  // Zu einem verknüpften Konto wechseln (neue Sitzung serverseitig).
  const switchAccount = async (id) => {
    const { user } = await api.post(`/me/switch/${id}`, {});
    setUser(user);
    return user;
  };

  return (
    <AuthContext.Provider value={{ user, loading, unreachable, checkSession, login, register, registerOpen, logout, updateName, refresh, switchAccount }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth muss innerhalb von AuthProvider verwendet werden');
  return ctx;
}
