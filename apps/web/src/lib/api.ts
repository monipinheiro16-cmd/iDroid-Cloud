const tokenKey = "idroid.access";
export const getToken = () => localStorage.getItem(tokenKey);
export function setToken(token: string) { localStorage.setItem(tokenKey, token); }
export function setRefresh(token: string) { localStorage.setItem("idroid.refresh", token); }
export function clearAuth() { localStorage.removeItem(tokenKey); localStorage.removeItem("idroid.refresh"); }

let refreshInFlight: Promise<boolean> | undefined;

async function renewAccessToken() {
  const refreshToken = localStorage.getItem("idroid.refresh");
  if (!refreshToken) return false;
  const response = await fetch("/api/auth/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken })
  });
  if (!response.ok) return false;
  const tokens = await response.json() as { accessToken: string; refreshToken: string };
  setToken(tokens.accessToken);
  setRefresh(tokens.refreshToken);
  return true;
}

async function authorizedFetch(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (getToken()) headers.set("Authorization", `Bearer ${getToken()}`);
  if (!(options.body instanceof FormData) && options.body) headers.set("Content-Type", "application/json");
  let response = await fetch(`/api${path}`, { ...options, headers });
  if (response.status === 401 && !path.startsWith("/auth/")) {
    refreshInFlight ??= renewAccessToken().finally(() => { refreshInFlight = undefined; });
    const refreshed = await refreshInFlight;
    if (refreshed) {
      headers.set("Authorization", `Bearer ${getToken()}`);
      response = await fetch(`/api${path}`, { ...options, headers });
    } else {
      clearAuth();
    }
  }
  return response;
}

export async function api(path: string, options: RequestInit = {}) {
  const response = await authorizedFetch(path, options);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export async function download(path: string, filename: string) {
  const response = await authorizedFetch(path);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Download failed (${response.status})`);
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
