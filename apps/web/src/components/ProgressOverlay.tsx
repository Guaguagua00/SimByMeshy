import type { Job } from "../types.js";

const STAGE_LABELS: Record<string, string> = {
  CREATED: "Queued",
  PROMPT_APPENDING: "Building prompt constraints",
  IMAGE_GENERATING: "Generating source image (Z-Image)",
  MODEL_GENERATING: "Generating 3D model (Meshy)",
  GEOMETRY_NORMALIZING: "Normalizing mesh coordinates",
  MULTIVIEW_RENDERING: "Rendering multi-view images",
  SCALE_MATERIAL_INFERRING: "Inferring scale & materials (Qwen-VL)",
  GEOMETRY_SCALING: "Applying metric scale",
  COLLISION_BUILDING: "Building collision hulls (CoACD)",
  PHYSICS_RESOLVING: "Computing mass & inertia",
  EXPORTING: "Writing MJCF & OpenUSD packages",
  VALIDATING: "Running asset validation",
  SUCCEEDED: "Complete",
};

interface Props {
  job: Job;
}

export function ProgressOverlay({ job }: Props) {
  const label = STAGE_LABELS[job.status] ?? job.stageMessage;

  return (
    <div style={{ textAlign: "center", maxWidth: 420 }}>
      <div
        style={{
          width: 64,
          height: 64,
          borderRadius: "50%",
          border: "3px solid #21262d",
          borderTopColor: "#58a6ff",
          animation: "spin 0.8s linear infinite",
          margin: "0 auto 20px",
        }}
      />
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      <p style={{ fontSize: 15, fontWeight: 500, color: "#f0f6fc", marginBottom: 8 }}>{label}</p>
      <p style={{ fontSize: 13, color: "#8b949e", marginBottom: 12 }}>
        Stage {(job.progress / 10) | 0} of 11 &middot; {job.progress}%
      </p>
      <div
        style={{
          width: "100%",
          height: 4,
          borderRadius: 2,
          background: "#21262d",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${job.progress}%`,
            background: "#58a6ff",
            transition: "width 0.3s ease",
          }}
        />
      </div>
      {job.error && (
        <p style={{ marginTop: 12, color: "#f85149", fontSize: 12 }}>{job.error}</p>
      )}
    </div>
  );
}
