import { type FormEvent, useState } from "react";

interface Props {
  onSubmit: (prompt: string) => void;
  submitting: boolean;
  error: string | null;
}

export function JobForm({ onSubmit, submitting, error }: Props) {
  const [prompt, setPrompt] = useState("");

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (trimmed.length < 2) return;
    onSubmit(trimmed);
  };

  return (
    <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder='e.g. "a white ceramic mug with a handle"'
          disabled={submitting}
          style={{
            flex: 1,
            padding: "10px 14px",
            borderRadius: 6,
            border: "1px solid #30363d",
            background: "#0d1117",
            color: "#c9d1d9",
            fontSize: 14,
            outline: "none",
          }}
        />
        <button
          type="submit"
          disabled={submitting || prompt.trim().length < 2}
          style={{
            padding: "10px 20px",
            borderRadius: 6,
            border: "none",
            background: submitting ? "#21262d" : "#238636",
            color: submitting ? "#8b949e" : "#fff",
            fontSize: 14,
            fontWeight: 500,
            cursor: submitting ? "not-allowed" : "pointer",
            whiteSpace: "nowrap",
          }}
        >
          {submitting ? "Creating…" : "Generate"}
        </button>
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
    </form>
  );
}
