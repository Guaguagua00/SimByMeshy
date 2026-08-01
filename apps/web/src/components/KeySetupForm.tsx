import { type FormEvent, useState } from "react";
import { saveKeys } from "../api.js";

interface Props {
  onSaved: () => void;
}

/**
 * Shown before the pipeline when provider API keys are not configured. Keys are
 * sent to the API server once, written to the repo `.env` server-side, and are
 * never stored in the browser.
 */
export function KeySetupForm({ onSaved }: Props) {
  const [modelscope, setModelscope] = useState("");
  const [meshy, setMeshy] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await saveKeys(modelscope.trim(), meshy.trim());
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save API keys");
      setSaving(false);
    }
  };

  return (
    <div style={{ maxWidth: 460, width: "100%" }}>
      <h2 style={{ fontSize: 18, color: "#f0f6fc", marginBottom: 6 }}>
        Configure API keys
      </h2>
      <p style={{ fontSize: 13, color: "#8b949e", lineHeight: 1.6, marginBottom: 20 }}>
        The pipeline needs two provider keys before it can generate assets. Keys are
        saved on the server (repo <code>.env</code>) and are never stored in the
        browser.
      </p>
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <label style={{ fontSize: 12, color: "#8b949e", display: "block", marginBottom: 4 }}>
            ModelScope API Key <span style={{ color: "#3fb950" }}>(starts with ms-)</span>
          </label>
          <input
            type="password"
            value={modelscope}
            onChange={(e) => setModelscope(e.target.value)}
            placeholder="ms-a1b2c3d4..."
            autoComplete="off"
            style={{
              width: "100%",
              padding: "9px 12px",
              borderRadius: 6,
              border: "1px solid #30363d",
              background: "#0d1117",
              color: "#c9d1d9",
              fontSize: 13,
              outline: "none",
            }}
          />
          <div style={{ fontSize: 11, color: "#8b949e", marginTop: 4 }}>
            Get it at modelscope.cn → Settings → Access tokens
          </div>
        </div>
        <div>
          <label style={{ fontSize: 12, color: "#8b949e", display: "block", marginBottom: 4 }}>
            Meshy API Key <span style={{ color: "#3fb950" }}>(starts with msy_)</span>
          </label>
          <input
            type="password"
            value={meshy}
            onChange={(e) => setMeshy(e.target.value)}
            placeholder="msy_..."
            autoComplete="off"
            style={{
              width: "100%",
              padding: "9px 12px",
              borderRadius: 6,
              border: "1px solid #30363d",
              background: "#0d1117",
              color: "#c9d1d9",
              fontSize: 13,
              outline: "none",
            }}
          />
          <div style={{ fontSize: 11, color: "#8b949e", marginTop: 4 }}>
            Get it at meshy.ai → Settings → API
          </div>
        </div>
        {error && (
          <div
            style={{
              padding: "8px 12px",
              background: "#3d1a1a",
              border: "1px solid #f85149",
              borderRadius: 4,
              color: "#f85149",
              fontSize: 12,
            }}
          >
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={saving || modelscope.trim().length < 5 || meshy.trim().length < 5}
          style={{
            padding: "10px 0",
            borderRadius: 6,
            border: "none",
            background: saving ? "#21262d" : "#238636",
            color: saving ? "#8b949e" : "#fff",
            fontSize: 14,
            fontWeight: 500,
            cursor: saving ? "not-allowed" : "pointer",
          }}
        >
          {saving ? "Validating & saving…" : "Save keys & continue"}
        </button>
      </form>
    </div>
  );
}
