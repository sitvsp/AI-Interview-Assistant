// frontend/src/api.js
// simple wrapper for backend calls (uses VITE_API_URL when set, otherwise relative paths)
import axios from 'axios';

// Vite exposes env vars that start with VITE_ via import.meta.env
// If VITE_API_URL is undefined or empty, API_BASE will be '' and axios will use relative URLs.
export const API_BASE = import.meta.env.VITE_API_URL ?? '';

// axios instance — use relative paths when API_BASE is empty
const base = axios.create({
  baseURL: API_BASE, // '' -> requests like '/health' go to same origin; 'https://...' -> absolute
  timeout: 30000,
});
const CLIENT_ID_KEY = 'ai-interview:clientId';

export function getClientId() {
  let clientId = localStorage.getItem(CLIENT_ID_KEY);

  if (!clientId) {
    clientId = crypto.randomUUID();
    localStorage.setItem(CLIENT_ID_KEY, clientId);
  }

  return clientId;
}

// Upload resume (multipart)
// Save session
export async function submitSession(payload) {
  const r = await base.post('/submit-session', {
    ...payload,
    clientId: getClientId()
  });
  return r.data;
}

// List only this client's sessions
export async function listSessions() {
  const r = await base.get('/sessions', {
    params: { clientId: getClientId() }
  });
  return r.data;
}

// Delete only this client's session
export async function deleteSession(id) {
  const r = await base.delete(`/sessions/${id}`, {
    params: { clientId: getClientId() }
  });
  return r.data;
}

// Get only this client's session
export async function getSession(id) {
  const r = await base.get(`/sessions/${id}`, {
    params: { clientId: getClientId() }
  });
  return r.data;
}