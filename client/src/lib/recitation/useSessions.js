import { useState, useEffect } from 'react';
import { api, peek } from '../api.js';
import { pendingSessions, mergeSessions } from './outbox.js';

const path='/recitation-sessions?limit=200';
function snapshot(owner) {
  const cached=peek(path)?.sessions;
  const local=pendingSessions(owner);
  return cached || local.length ? mergeSessions(cached || [],local) : null;
}

// Der Verlauf bleibt nur für das aktuelle Konto im RAM. Bei einem
// Netzausfall stehen zusätzlich noch nicht synchronisierte Übungen bereit.
export function useSessions(owner) {
  const [list,setList]=useState(()=>snapshot(owner));
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true, request=0;
    async function refresh() {
      const current=++request;
      try {
        const d=await api.get(path);
        if (!active || current!==request) return;
        setList(mergeSessions(d.sessions,pendingSessions(owner)));
        setError('');
      } catch {
        if (active && current===request) setError('Verlauf nicht erreichbar.');
      }
    }
    refresh();
    window.addEventListener('online',refresh);
    return ()=>{active=false;window.removeEventListener('online',refresh);};
  },[owner]);
  return {list,error};
}
