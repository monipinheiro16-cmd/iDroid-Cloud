export type IDroidConfig = { baseUrl: string; accessToken?: string };

export class IDroidCloudClient {
  constructor(private config: IDroidConfig) {}

  setAccessToken(accessToken: string) { this.config.accessToken = accessToken; }

  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    if (this.config.accessToken) headers.set("Authorization", `Bearer ${this.config.accessToken}`);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(`${this.config.baseUrl.replace(/\/$/, "")}/api${path}`, { ...options, headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error((body as { error?: string }).error || `HTTP ${response.status}`);
    return body as T;
  }

  register(input: { email: string; password: string; displayName: string }) {
    return this.request<{ accessToken: string; refreshToken: string; user: unknown }>("/auth/register", { method: "POST", body: JSON.stringify(input) });
  }
  login(input: { email: string; password: string }) {
    return this.request<{ accessToken: string; refreshToken: string; user: unknown }>("/auth/login", { method: "POST", body: JSON.stringify(input) });
  }
  account() { return this.request<unknown>("/account"); }
  devices() { return this.request<unknown[]>("/devices"); }
  registerDevice(input: { name: string; platform: string; model?: string; osVersion?: string }) {
    return this.request<unknown>("/activation/register", { method: "POST", body: JSON.stringify(input) });
  }
  listFiles(parentId?: string) { return this.request<unknown[]>(`/files${parentId ? `?parentId=${encodeURIComponent(parentId)}` : ""}`); }
  createFolder(name: string, parentId?: string) {
    return this.request<unknown>("/files/folders", { method: "POST", body: JSON.stringify({ name, parentId: parentId || null }) });
  }
  upload(file: File, parentId?: string) {
    const body = new FormData();
    body.set("file", file);
    if (parentId) body.set("parentId", parentId);
    return this.request<unknown>("/files/upload", { method: "POST", body });
  }
  backups() { return this.request<unknown[]>("/backups"); }
  createBackup(name?: string) { return this.request<unknown>("/backups", { method: "POST", body: JSON.stringify({ name }) }); }
  syncGet() { return this.request<unknown[]>("/sync"); }
  syncSet(key: string, value: unknown, revision?: number) {
    return this.request<unknown>(`/sync/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ value, revision }) });
  }
  notifications() { return this.request<unknown[]>("/notifications"); }
  storeApps() { return this.request<unknown[]>("/store/apps"); }
}
