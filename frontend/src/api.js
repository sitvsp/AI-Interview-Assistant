
import axios from 'axios';

export const API_BASE = import.meta.env.VITE_API_URL ?? '';

const base = axios.create({
  baseURL: API_BASE,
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

// Upload resume
export async function uploadResume(formData) {
  const r = await base.post('/upload-resume', formData);
  return r.data;
}

// Generate interview questions
export async function generateQuestions(payload) {
  const r = await base.post('/generate-questions', payload);
  return r.data;
}

// Evaluate interview answers
export async function evaluateAnswers(payload) {
  const r = await base.post('/evaluate-answers', payload);
  return r.data;
}

// Save session
export async function submitSession(payload) {
  const r = await base.post('/submit-session', {
    ...payload,
    clientId: getClientId()
  });
  return r.data;
}

// List sessions
export async function listSessions() {
  const r = await base.get('/sessions', {
    params: { clientId: getClientId() }
  });
  return r.data;
}

// Delete session
export async function deleteSession(id) {
  const r = await base.delete(`/sessions/${id}`, {
    params: { clientId: getClientId() }
  });
  return r.data;
}

// Get session
export async function getSession(id) {
  const r = await base.get(`/sessions/${id}`, {
    params: { clientId: getClientId() }
  });
  return r.data;
}
