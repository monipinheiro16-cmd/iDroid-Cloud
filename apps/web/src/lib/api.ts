const tokenKey = "idroid.access";
export const getToken = () => localStorage.getItem(tokenKey);
export function setToken(token: string) { localStorage.setItem(tokenKey, token); }
export function setRefresh(token: string) { localStorage.setItem("idroid.refresh", token); }
export function clearAuth() { localStorage.removeItem(tokenKey); localStorage.removeItem("idroid.refresh"); }

export async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (getToken()) headers.set("Authorization", `Bearer ${getToken()}`);
  if (!(options.body instanceof FormData) && options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`/api${path}`, { ...options, headers });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
