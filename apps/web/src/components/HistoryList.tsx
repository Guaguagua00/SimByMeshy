import type { Job } from "../types.js";

interface Props {
  jobs: Job[];
  activeId: string | null;
  onSelect: (job: Job) => void;
}

const STATUS_COLORS: Record<string, string> = {
  SUCCEEDED: "#3fb950",
  FAILED: "#f85149",
  CANCELLED: "#d29922",
  PROCESSING: "#58a6ff",
};

function statusChip(status: string): { color: string; label: string } {
  if (status === "SUCCEEDED" || status === "FAILED" || status === "CANCELLED") {
    return { color: STATUS_COLORS[status]!, label: status };
  }
  return { color: STATUS_COLORS.PROCESSING!, label: "PROCESSING" };
}

export function HistoryList({ jobs, activeId, onSelect }: Props) {
  const sorted = [...jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <aside
      style={{
        width: 240,
        flexShrink: 0,
        background: "#0d1117",
        borderRight: "1px solid #21262d",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "10px 12px",
          fontSize: 12,
          fontWeight: 600,
          color: "#f0f6fc",
          borderBottom: "1px solid #21262d",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        History
        <span style={{ color: "#8b949e", fontWeight: 400 }}>{sorted.length}</span>
      </div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        {sorted.length === 0 && (
          <p style={{ padding: 12, fontSize: 11, color: "#8b949e" }}>
            No jobs yet. Submit a prompt to generate your first asset.
          </p>
        )}
        {sorted.map((job) => {
          const chip = statusChip(job.status);
          const active = job.id === activeId;
          return (
            <button
              key={job.id}
              onClick={() => onSelect(job)}
              style={{
                width: "100%",
                display: "block",
                textAlign: "left",
                padding: "10px 12px",
                border: "none",
                borderBottom: "1px solid #161b22",
                background: active ? "#161b22" : "transparent",
                cursor: "pointer",
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  color: "#c9d1d9",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  marginBottom: 3,
                }}
              >
                {job.prompt}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 10, color: chip.color }}>{chip.label}</span>
                <span style={{ fontSize: 10, color: "#8b949e" }}>
                  {new Date(job.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
