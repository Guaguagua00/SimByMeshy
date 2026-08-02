import { useCallback, useEffect, useState } from "react";
import { createJob, getJob, getJobs, getKeysStatus, getViewerManifest, subscribeJob } from "./api.js";
import type { Job, KeysStatus, ViewerManifest } from "./types.js";
import { Viewer3D } from "./components/Viewer3D.js";
import { InfoPanel } from "./components/InfoPanel.js";
import { JobForm } from "./components/JobForm.js";
import { ProgressOverlay } from "./components/ProgressOverlay.js";
import { HistoryList } from "./components/HistoryList.js";
import { KeySetupForm } from "./components/KeySetupForm.js";

export type ViewerMode = "model" | "collision" | "drop";

export function App() {
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [manifest, setManifest] = useState<ViewerManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState<ViewerMode>("model");
  const [keys, setKeys] = useState<KeysStatus | null>(null);

  /* Check provider API keys before showing the pipeline (live mode only). */
  const refreshKeys = useCallback(async () => {
    try {
      const status = await getKeysStatus();
      setKeys(status);
    } catch {
      setKeys({ mode: "live", modelscope: false, meshy: false });
    }
  }, []);

  useEffect(() => {
    void refreshKeys();
  }, [refreshKeys]);

  /* Load persisted job history on mount (survives page reloads and server restarts) */
  const refreshHistory = useCallback(async () => {
    try {
      const jobs = await getJobs();
      setHistory(jobs);
    } catch {
      /* history is best-effort */
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  /* Selecting a historical job opens it in the viewer */
  const selectJob = useCallback(
    (selected: Job) => {
      setJob(selected);
      setError(null);
      setMode("model");
      setManifest(null);
      // History entries may predate an offline stage rerun. Always fetch the
      // authoritative job before rendering the selected asset details.
      getJob(selected.id)
        .then((fresh) => {
          setJob((current) => (current?.id === fresh.id ? fresh : current));
          setHistory((current) => current.map((item) => (item.id === fresh.id ? fresh : item)));
        })
        .catch((err) => setError(err instanceof Error ? err.message : "Failed to refresh job"));
    },
    [],
  );

  const onSubmit = useCallback(async (prompt: string) => {
    setSubmitting(true);
    setError(null);
    setManifest(null);
    try {
      const created = await createJob(prompt);
      setJob(created);
      setHistory((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create job");
      setSubmitting(false);
    }
  }, []);

  /* Fetch the real asset viewer-manifest once the job succeeds */
  useEffect(() => {
    if (!job || job.status !== "SUCCEEDED") {
      setManifest(null);
      return;
    }
    let cancelled = false;
    getViewerManifest(job.id)
      .then((m) => {
        if (!cancelled) setManifest(m);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load asset"));
    return () => {
      cancelled = true;
    };
  }, [job]);

  /* Refresh a completed job from the server */
  const refreshJob = useCallback(async () => {
    if (!job) return;
    try {
      const fresh = await getJob(job.id);
      setJob(fresh);
      setHistory((current) => current.map((item) => (item.id === fresh.id ? fresh : item)));
    } catch {
      /* keep current state */
    }
  }, [job]);

  /* Defensive: a SUCCEEDED job should always carry its asset. If not (e.g. the
     server restarted mid-finalize), re-fetch the full job from disk. */
  useEffect(() => {
    if (!job || job.status !== "SUCCEEDED" || job.asset) return;
    const t = setTimeout(() => {
      void refreshJob();
    }, 1200);
    return () => clearTimeout(t);
  }, [job, refreshJob]);

  const selectedJobId = job?.id;
  const selectedJobStatus = job?.status;

  /* Subscribe to SSE updates when a running job is selected */
  useEffect(() => {
    if (
      !selectedJobId ||
      selectedJobStatus === "SUCCEEDED" ||
      selectedJobStatus === "FAILED" ||
      selectedJobStatus === "CANCELLED"
    ) {
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    const unsubscribe = subscribeJob(
      selectedJobId,
      (updated) => {
        setJob(updated);
        setHistory((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        if (updated.status === "SUCCEEDED" || updated.status === "FAILED" || updated.status === "CANCELLED") {
          void refreshHistory();
        }
      },
      () => setError("Lost connection to server"),
    );
    return unsubscribe;
  }, [selectedJobId, selectedJobStatus, refreshHistory]);

  const handleBack = useCallback(() => {
    setJob(null);
    setManifest(null);
    setError(null);
    setMode("model");
  }, []);

  /* Full-screen layout: viewer fills the space, info panel overlays on the right */
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      {keys && keys.mode === "live" && (!keys.modelscope || !keys.meshy) ? (
        /* API keys not configured — block the pipeline until they are saved */
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 32,
          }}
        >
          <KeySetupForm onSaved={() => void refreshKeys()} />
        </div>
      ) : (
        <>
      {/* Header bar */}
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 16px",
          background: "#161b22",
          borderBottom: "1px solid #21262d",
          flexShrink: 0,
          zIndex: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <h1 style={{ fontSize: 16, fontWeight: 600, color: "#f0f6fc" }}>
            SimByMeshy
          </h1>
          {job && (
            <span
              style={{
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 10,
                background:
                  job.status === "SUCCEEDED"
                    ? "#1a3d1a"
                    : job.status === "FAILED"
                      ? "#3d1a1a"
                      : job.status === "CANCELLED"
                        ? "#3d3a1a"
                        : "#1a2a3d",
                color:
                  job.status === "SUCCEEDED"
                    ? "#3fb950"
                    : job.status === "FAILED"
                      ? "#f85149"
                      : job.status === "CANCELLED"
                        ? "#d29922"
                        : "#58a6ff",
              }}
            >
              {job.status}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {job && job.status === "SUCCEEDED" && (
            <div style={{ display: "flex", gap: 4, background: "#21262d", borderRadius: 6, padding: 2 }}>
              {(["model", "collision", "drop"] as ViewerMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  style={{
                    padding: "4px 12px",
                    border: "none",
                    borderRadius: 4,
                    cursor: "pointer",
                    fontSize: 12,
                    fontWeight: 500,
                    background: mode === m ? "#388bfd" : "transparent",
                    color: mode === m ? "#fff" : "#8b949e",
                  }}
                >
                  {m === "model" ? "Model" : m === "collision" ? "Collision" : "Drop Test"}
                </button>
              ))}
            </div>
          )}
          {job && (
            <button
              onClick={handleBack}
              style={{
                padding: "4px 12px",
                border: "1px solid #30363d",
                borderRadius: 4,
                cursor: "pointer",
                fontSize: 12,
                background: "transparent",
                color: "#8b949e",
              }}
            >
              New Job
            </button>
          )}
        </div>
      </header>

      {/* Main content area */}
      <main style={{ flex: 1, display: "flex", overflow: "hidden", position: "relative" }}>
        <HistoryList jobs={history} activeId={job?.id ?? null} onSelect={selectJob} />
        {!job || job.status === "FAILED" || job.status === "CANCELLED" ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 16,
              padding: 32,
            }}
          >
            <div style={{ maxWidth: 520, width: "100%" }}>
              <p
                style={{
                  textAlign: "center",
                  color: "#8b949e",
                  marginBottom: 24,
                  fontSize: 14,
                  lineHeight: 1.6,
                }}
              >
                Generate a simulation-ready rigid asset from a text description.
                <br />
                The pipeline runs Meshy multi-view generation and 3D reconstruction, followed by
                Qwen-VL, CoACD, and MJCF/USD export.
              </p>
              <JobForm onSubmit={onSubmit} submitting={submitting} error={error} />
              {job && (job.status === "FAILED" || job.status === "CANCELLED") && (
                <div
                  style={{
                    marginTop: 16,
                    padding: 12,
                    background: "#3d1a1a",
                    border: "1px solid #f85149",
                    borderRadius: 6,
                    color: "#f85149",
                    fontSize: 13,
                    textAlign: "center",
                  }}
                >
                  {job.error ?? `Job ended with status ${job.status}`}
                </div>
              )}
            </div>
          </div>
        ) : job.status !== "SUCCEEDED" ? (
          /* Job is running */
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 20,
              padding: 32,
            }}
          >
            <ProgressOverlay job={job} />
          </div>
        ) : job.asset ? (
          /* Job succeeded — show viewer + info panel */
          <>
            <div style={{ flex: 1, position: "relative" }}>
              <Viewer3D jobId={job.id} manifest={manifest} mode={mode} />
            </div>
            <InfoPanel
              key={job.id}
              asset={job.asset}
              mode={mode}
              job={job}
              onRefresh={refreshJob}
            />
          </>
        ) : (
          /* SUCCEEDED but asset not attached yet (defensive) */
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ProgressOverlay job={job} />
          </div>
        )}
      </main>
        </>
      )}
    </div>
  );
}
