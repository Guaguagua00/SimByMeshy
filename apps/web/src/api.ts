import type { Job, ViewerManifest } from "./types.js";

const BASE = "/api/v1";

export async function getJobs(): Promise<Job[]> {
  const res = await fetch(`${BASE}/jobs`);
  if (!res.ok) throw new Error(`Failed to fetch jobs: ${res.statusText}`);
  return res.json();
}

export async function createJob(prompt: string): Promise<Job> {
  const res = await fetch(`${BASE}/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? "Failed to create job");
  }
  return res.json();
}

export async function getJob(id: string): Promise<Job> {
  const res = await fetch(`${BASE}/jobs/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`Job not found`);
  return res.json();
}

export async function cancelJob(id: string): Promise<Job> {
  const res = await fetch(`${BASE}/jobs/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Failed to cancel job`);
  return res.json();
}

export async function getViewerManifest(jobId: string): Promise<ViewerManifest> {
  const res = await fetch(`${BASE}/jobs/${encodeURIComponent(jobId)}/viewer-manifest`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? "Failed to load viewer manifest");
  }
  return res.json();
}

export function fileUrl(jobId: string, rel: string): string {
  return `${BASE}/jobs/${encodeURIComponent(jobId)}/files/${rel.replace(/^\/+/, "")}`;
}

export interface KeysStatus {
  mode: string;
  modelscope: boolean;
  meshy: boolean;
}

export async function getKeysStatus(): Promise<KeysStatus> {
  const res = await fetch(`${BASE}/settings/keys`);
  if (!res.ok) throw new Error(`Failed to load key status: ${res.statusText}`);
  return res.json();
}

export async function saveKeys(
  modelscopeApiKey: string,
  meshyApiKey: string,
): Promise<KeysStatus> {
  const res = await fetch(`${BASE}/settings/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelscopeApiKey, meshyApiKey }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? "Failed to save API keys");
  }
  return res.json();
}

export function subscribeJob(
  id: string,
  onUpdate: (job: Job) => void,
  onError?: (err: Error) => void,
): () => void {
  const source = new EventSource(`${BASE}/jobs/${encodeURIComponent(id)}/events`);
  source.onmessage = (e) => {
    try {
      onUpdate(JSON.parse(e.data));
    } catch {
      /* ignore malformed */
    }
    if (e.data.includes('"SUCCEEDED"') || e.data.includes('"FAILED"') || e.data.includes('"CANCELLED"')) {
      source.close();
    }
  };
  source.onerror = () => {
    source.close();
    onError?.(new Error("SSE connection lost"));
  };
  return () => source.close();
}
