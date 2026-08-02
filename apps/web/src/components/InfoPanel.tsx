import { useState } from "react";
import type { AssetSpec, Job } from "../types.js";
import type { ViewerMode } from "../App.js";

/* ── Shared helpers ── */

interface SectionProps {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}
function Section({ title, defaultOpen = true, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ borderBottom: "1px solid #21262d" }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 12px",
          background: "none",
          border: "none",
          color: "#f0f6fc",
          fontSize: 13,
          fontWeight: 600,
          cursor: "pointer",
          textAlign: "left",
        }}
      >
        {title}
        <span style={{ color: "#8b949e", fontSize: 11 }}>{open ? "▾" : "▸"}</span>
      </button>
      {open && <div style={{ padding: "0 12px 12px" }}>{children}</div>}
    </div>
  );
}

function Row({
  label,
  value,
  unit,
  sub,
  warn,
}: {
  label: string;
  value: string;
  unit?: string;
  sub?: string;
  warn?: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "baseline",
        padding: "3px 0",
        fontSize: 12,
      }}
      title={sub}
    >
      <span style={{ color: "#8b949e", flexShrink: 0, marginRight: 8 }}>{label}</span>
      <span
        style={{
          color: warn ? "#d29922" : "#c9d1d9",
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value}
        {unit && <span style={{ color: "#8b949e", marginLeft: 2, fontSize: 10 }}>{unit}</span>}
      </span>
    </div>
  );
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <span
      style={{
        display: "inline-block",
        padding: "1px 8px",
        borderRadius: 10,
        fontSize: 11,
        fontWeight: 500,
        background: `${color}22`,
        color,
        border: `1px solid ${color}44`,
      }}
    >
      {label}
    </span>
  );
}

function formatDuration(createdAt: string, updatedAt: string): string {
  const elapsedMs = new Date(updatedAt).getTime() - new Date(createdAt).getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return "Unknown";
  const totalSeconds = Math.round(elapsedMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function DetailRows({ children }: { children: React.ReactNode }) {
  return (
    <details style={{ marginTop: 6, borderTop: "1px solid #21262d", paddingTop: 5 }}>
      <summary
        style={{
          color: "#8b949e",
          fontSize: 11,
          cursor: "pointer",
          userSelect: "none",
          padding: "2px 0",
        }}
      >
        Details
      </summary>
      <div style={{ paddingTop: 4 }}>{children}</div>
    </details>
  );
}

/* ── Validation banner ── */

function ValidationBanner({ asset }: { asset: AssetSpec }) {
  const { status, passed, failed, warnings } = asset.validation;
  const colors: Record<string, string> = {
    PASS: "#3fb950",
    WARN: "#d29922",
    FAIL: "#f85149",
  };
  const bgColors: Record<string, string> = {
    PASS: "#1a3d1a",
    WARN: "#3d3a1a",
    FAIL: "#3d1a1a",
  };
  return (
    <div
      style={{
        margin: "0 12px 8px",
        padding: "8px 10px",
        borderRadius: 6,
        background: bgColors[status] ?? "#1a2a3d",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 600, color: colors[status] ?? "#8b949e" }}>{status}</span>
      <span style={{ color: "#8b949e", fontVariantNumeric: "tabular-nums" }}>
        {passed} / {failed} / {warnings}
      </span>
    </div>
  );
}

/* ── Section contents ── */

function MassDimensions({ asset }: { asset: AssetSpec }) {
  const [dimsMode, setDimsMode] = useState<"m" | "cm">("m");
  const d = asset.dimensionsM;
  const scale = dimsMode === "cm" ? 100 : 1;
  const unit = dimsMode === "cm" ? "cm" : "m";
  const volM3 = asset.geometry.collisionHullVolumeSumM3 ?? asset.geometry.coacdUnionVolumeM3 ?? 0;
  const volDisp = dimsMode === "cm" ? (volM3 * 1e6).toFixed(1) : volM3.toFixed(6);

  return (
    <Section title="Mass & Dimensions">
      <div style={{ marginBottom: 8 }}>
        <Row label="Mass" value={asset.physics.massKg.toFixed(3)} unit="kg" />
        <Row
          label="Effective density"
          value={asset.physics.effectiveDensityKgM3.toFixed(0)}
          unit="kg/m³"
        />
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "3px 0",
          }}
        >
          <span style={{ color: "#8b949e", fontSize: 12 }}>Dimensions</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ color: "#c9d1d9", fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
              {(d[0]! * scale).toFixed(dimsMode === "cm" ? 1 : 3)} ×{" "}
              {(d[1]! * scale).toFixed(dimsMode === "cm" ? 1 : 3)} ×{" "}
              {(d[2]! * scale).toFixed(dimsMode === "cm" ? 1 : 3)} {unit}
            </span>
            <button
              onClick={() => setDimsMode(dimsMode === "m" ? "cm" : "m")}
              style={{
                padding: "1px 5px",
                fontSize: 10,
                background: "#21262d",
                border: "1px solid #30363d",
                borderRadius: 3,
                color: "#8b949e",
                cursor: "pointer",
              }}
            >
              {dimsMode}
            </button>
          </div>
        </div>
        <Row
          label="Scale confidence"
          value={`${(asset.scaleConfidence * 100).toFixed(0)}%`}
          warn={asset.scaleConfidence < 0.7}
        />
        <DetailRows>
          <Row
            label="Collision volume sum"
            value={volDisp}
            unit={dimsMode === "cm" ? "cm³" : "m³"}
            sub="Sum of CoACD hull volumes; overlaps are not removed"
          />
          <Row
            label="Surface area"
            value={
              asset.geometry.surfaceAreaM2 != null
                ? asset.geometry.surfaceAreaM2.toFixed(4)
                : "Unknown"
            }
            unit={asset.geometry.surfaceAreaM2 != null ? "m²" : undefined}
          />
          <Row label="Scale source" value={asset.provenance.scale ?? "unknown"} />
        </DetailRows>
      </div>
    </Section>
  );
}

function GeometryPanel({ asset }: { asset: AssetSpec }) {
  const g = asset.geometry;
  return (
    <Section title="Geometry">
      <Row label="Triangles" value={g.triangles.toLocaleString()} />
      <Row label="Watertight" value={g.watertight ? "yes" : "no"} warn={!g.watertight} />
      <Row label="Collision hulls" value={String(g.collisionHulls)} />
      <Row
        label="Hull-sum difference"
        value={
          g.volumeExpansionRatio != null
            ? `${(g.volumeExpansionRatio * 100).toFixed(1)}%`
            : "Unknown"
        }
      />
      <DetailRows>
        <Row label="Vertices" value={g.vertices.toLocaleString()} />
        <Row label="Sub-meshes" value={String(g.meshes)} />
        <Row label="Connected components" value={String(g.connectedComponents)} />
        <Row label="Collision triangles" value={g.collisionTriangles.toLocaleString()} />
        <Row label="Volume method" value={g.collisionVolumeMethod ?? "legacy_hull_volume_sum"} />
      </DetailRows>
    </Section>
  );
}

function ContactPanel({ asset }: { asset: AssetSpec }) {
  const p = asset.physics;
  return (
    <Section title="Contact Properties">
      <Row label="Static friction" value={p.staticFriction.toFixed(2)} />
      <Row label="Dynamic friction" value={p.dynamicFriction.toFixed(2)} />
      <Row label="Restitution" value={p.restitution.toFixed(2)} />
      <DetailRows>
        <Row label="Torsional friction" value={p.torsionalFriction.toFixed(4)} />
        <Row label="Rolling friction" value={p.rollingFriction.toFixed(4)} />
        <Row label="Counter material" value={p.counterMaterial} />
        <div style={{ marginTop: 4, fontSize: 10, color: "#8b949e" }}>
          Friction is a contact-pair property. Values shown are for the default counter material.
        </div>
      </DetailRows>
    </Section>
  );
}

function DynamicsPanel({ asset, mode }: { asset: AssetSpec; mode: ViewerMode }) {
  const com = asset.physics.centerOfMassM;
  const I = asset.physics.principalInertiaKgM2;
  return (
    <Section title="Dynamics">
      <Row
        label="Center of mass"
        value={`${com[0]!.toFixed(4)}, ${com[1]!.toFixed(4)}, ${com[2]!.toFixed(4)}`}
        unit="m"
      />
      <Row label="Body type" value="dynamic rigid body" />
      {mode === "drop" && (
        <div style={{ marginTop: 4, fontSize: 11, color: "#58a6ff" }}>
          Drop test in progress — 1.0 m initial height, 1/60 s timestep
        </div>
      )}
      <DetailRows>
        <Row label="Ixx" value={I[0]!.toExponential(2)} unit="kg·m²" />
        <Row label="Iyy" value={I[1]!.toExponential(2)} unit="kg·m²" />
        <Row label="Izz" value={I[2]!.toExponential(2)} unit="kg·m²" />
      </DetailRows>
    </Section>
  );
}

function MaterialsPanel({ asset }: { asset: AssetSpec }) {
  const totalFraction = asset.materials.reduce((sum, mat) => sum + Math.max(mat.fraction, 0), 0);
  return (
    <Section title="Materials">
      <div
        style={{
          display: "flex",
          width: "100%",
          height: 22,
          marginBottom: 8,
          overflow: "hidden",
          borderRadius: 4,
          border: "1px solid #30363d",
          background: "#161b22",
        }}
        aria-label="Material proportions"
      >
        {asset.materials.map((mat, index) => {
          const percentage = totalFraction > 0 ? (mat.fraction / totalFraction) * 100 : 0;
          return (
            <div
              key={`${mat.id}:${mat.region}:${index}`}
              title={`${mat.name}: ${percentage.toFixed(0)}%`}
              style={{
                width: `${percentage}%`,
                minWidth: percentage > 0 ? 2 : 0,
                background: mat.color,
                color: "#0d1117",
                fontSize: 10,
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                whiteSpace: "nowrap",
              }}
            >
              {percentage >= 15 ? `${percentage.toFixed(0)}%` : ""}
            </div>
          );
        })}
      </div>
      {asset.materials.map((mat, index) => (
        <div
          key={`${mat.id}:${mat.region}:${index}`}
          style={{
            padding: "8px 10px",
            marginBottom: 6,
            background: "#161b22",
            borderRadius: 6,
            border: "1px solid #21262d",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: "50%",
                background: mat.color,
                flexShrink: 0,
              }}
            />
            <span style={{ fontSize: 12, fontWeight: 500, color: "#f0f6fc" }}>{mat.name}</span>
            <Badge
              label={mat.confidence >= 0.7 ? "high" : mat.confidence >= 0.4 ? "medium" : "low"}
              color={
                mat.confidence >= 0.7 ? "#3fb950" : mat.confidence >= 0.4 ? "#d29922" : "#f85149"
              }
            />
          </div>
          <Row label="Coverage" value={`${(mat.fraction * 100).toFixed(0)}%`} />
          <DetailRows>
            <Row label="Region" value={mat.region} />
            <Row label="Density" value={`${mat.densityKgM3}`} unit="kg/m³" />
            <Row label="Construction" value={mat.construction} />
            {mat.thicknessM != null && (
              <Row label="Thickness" value={mat.thicknessM.toFixed(3)} unit="m" />
            )}
            <Row label="Confidence" value={`${(mat.confidence * 100).toFixed(0)}%`} />
          </DetailRows>
        </div>
      ))}
    </Section>
  );
}

function WarningsPanel({ asset }: { asset: AssetSpec }) {
  if (asset.warnings.length === 0) return null;
  return (
    <Section title={`Warnings (${asset.warnings.length})`} defaultOpen={false}>
      {asset.warnings.map((w, i) => (
        <div
          key={i}
          style={{
            padding: "4px 8px",
            marginBottom: 4,
            background: "#3d3a1a",
            borderRadius: 4,
            fontSize: 11,
            color: "#d29922",
          }}
        >
          {w}
        </div>
      ))}
    </Section>
  );
}

/* ── Main panel ── */

interface Props {
  asset: AssetSpec;
  mode: ViewerMode;
  job: Job;
  onRefresh: () => void;
}

export function InfoPanel({ asset, mode, job, onRefresh }: Props) {
  return (
    <aside
      style={{
        width: 320,
        flexShrink: 0,
        overflowY: "auto",
        background: "#0d1117",
        borderLeft: "1px solid #21262d",
        fontSize: 12,
      }}
    >
      {/* Validation status */}
      <div style={{ paddingTop: 8 }}>
        <ValidationBanner asset={asset} />
      </div>

      {/* Prompt info */}
      <div
        style={{
          padding: "8px 12px",
          fontSize: 12,
          lineHeight: 1.5,
          color: "#c9d1d9",
          borderBottom: "1px solid #21262d",
        }}
      >
        <span style={{ color: "#f0f6fc", fontWeight: 600 }}>Prompt:</span> {job.prompt}
        <div style={{ marginTop: 5 }}>
          <Row label="Total generation time" value={formatDuration(job.createdAt, job.updatedAt)} />
        </div>
        <button
          type="button"
          onClick={onRefresh}
          style={{
            marginTop: 6,
            padding: 0,
            border: 0,
            background: "transparent",
            color: "#58a6ff",
            cursor: "pointer",
            fontSize: 11,
          }}
        >
          Refresh model information
        </button>
      </div>

      {/* Details */}
      <MassDimensions asset={asset} />
      <GeometryPanel asset={asset} />
      <ContactPanel asset={asset} />
      <DynamicsPanel asset={asset} mode={mode} />
      <MaterialsPanel asset={asset} />
      <WarningsPanel asset={asset} />

      {/* Export downloads */}
      <div style={{ padding: 12, borderTop: "1px solid #21262d" }}>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            style={{
              flex: 1,
              padding: "6px 0",
              borderRadius: 4,
              border: "1px solid #30363d",
              background: "#161b22",
              color: "#c9d1d9",
              fontSize: 12,
              cursor: "pointer",
            }}
            onClick={() => {
              window.location.href = `/api/v1/jobs/${encodeURIComponent(job.id)}/exports/download?format=mjcf`;
            }}
          >
            ⬇ MJCF.zip
          </button>
          <button
            style={{
              flex: 1,
              padding: "6px 0",
              borderRadius: 4,
              border: "1px solid #30363d",
              background: "#161b22",
              color: "#c9d1d9",
              fontSize: 12,
              cursor: "pointer",
            }}
            onClick={() => {
              window.location.href = `/api/v1/jobs/${encodeURIComponent(job.id)}/exports/download?format=usd`;
            }}
          >
            ⬇ USD.zip
          </button>
        </div>
      </div>
    </aside>
  );
}
