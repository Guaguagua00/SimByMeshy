import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { ViewerManifest, ViewerHull } from "../types.js";
import { fileUrl } from "../api.js";
import type { ViewerMode } from "../App.js";

/* ── Helpers ── */

function buildHullGeometry(hull: ViewerHull): THREE.BufferGeometry {
  const verts = new Float32Array(hull.vertices.flat());
  const idx = new Uint32Array(hull.faces.flat());
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(verts, 3));
  geom.setIndex(new THREE.BufferAttribute(idx, 1));
  geom.computeVertexNormals();
  return geom;
}

function buildHullMeshes(hulls: ViewerHull[]): THREE.Group {
  const group = new THREE.Group();
  for (const hull of hulls) {
    const solid = new THREE.Mesh(
      buildHullGeometry(hull),
      new THREE.MeshStandardMaterial({
        color: hull.color,
        roughness: 0.4,
        metalness: 0.1,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
      }),
    );
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(buildHullGeometry(hull)),
      new THREE.LineBasicMaterial({ color: hull.color }),
    );
    group.add(solid);
    group.add(wire);
  }
  return group;
}

function buildDimensionRuler(dims: number[]): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.7 });
  const x = (dims[0] ?? 0.1) / 2;
  const y = (dims[1] ?? 0.1) / 2;
  const z = (dims[2] ?? 0.1) / 2;
  const add = (a: THREE.Vector3, b: THREE.Vector3) =>
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), mat));
  add(new THREE.Vector3(-x, 0, 0), new THREE.Vector3(x, 0, 0));
  add(new THREE.Vector3(0, -y, 0), new THREE.Vector3(0, y, 0));
  add(new THREE.Vector3(0, 0, -z), new THREE.Vector3(0, 0, z));
  return group;
}

function buildGroundAndGrid() {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 2.5),
    new THREE.MeshStandardMaterial({ color: 0x30363d, roughness: 0.9, side: THREE.DoubleSide }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  const grid = new THREE.GridHelper(2.5, 25, 0x484f58, 0x21262d);
  grid.position.y = 0.001;
  return { ground, grid };
}

/* ── Main component ── */

interface Props {
  jobId: string;
  manifest: ViewerManifest | null;
  mode: ViewerMode;
}

export function Viewer3D({ jobId, manifest, mode }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  interface SceneObjects {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    visual: THREE.Object3D | null;
    hullGroup: THREE.Group;
    bbox: THREE.LineSegments;
    ground: THREE.Mesh;
    grid: THREE.GridHelper;
  }
  const [sceneObjs, setSceneObjs] = useState<SceneObjects | null>(null);

  /* Rapier world + rigid body, stepped from the render loop with a fixed timestep
     accumulator (max substeps per frame) so the fall speed and stability do not
     depend on the page frame rate. */
  interface SimState {
    world: { step: () => void };
    body: {
      translation: () => { x: number; y: number; z: number };
      rotation: () => { x: number; y: number; z: number; w: number };
    };
    active: boolean;
  }
  const simRef = useRef<SimState | null>(null);

  /* Drop-test playback speed (slow-mo); default 0.25x so the fall is observable.
     The render loop reads timeScaleRef so no re-creation of the physics loop is
     needed when the user changes speed. */
  const [timeScale, setTimeScale] = useState(0.50);
  const timeScaleRef = useRef(0.50);
  useEffect(() => {
    timeScaleRef.current = timeScale;
  }, [timeScale]);

  /* Initialize renderer once */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0d1117);
    const camera = new THREE.PerspectiveCamera(
      45,
      canvas.clientWidth / canvas.clientHeight,
      0.01,
      50,
    );
    camera.position.set(0.2, 0.18, 0.25);
    camera.lookAt(0, 0.06, 0);

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.06, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.05;
    controls.maxDistance = 2;
    controls.update();

    scene.add(new THREE.AmbientLight(0x404060, 2.5));
    const key = new THREE.DirectionalLight(0xffffff, 3);
    key.position.set(0.3, 0.4, 0.3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.01;
    key.shadow.camera.far = 3;
    key.shadow.camera.left = -0.4;
    key.shadow.camera.right = 0.4;
    key.shadow.camera.top = 0.4;
    key.shadow.camera.bottom = -0.4;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x8899cc, 1.2);
    fill.position.set(-0.2, 0.15, -0.1);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 1.5);
    rim.position.set(0, 0.1, -0.3);
    scene.add(rim);

    const { ground, grid } = buildGroundAndGrid();
    scene.add(ground);
    scene.add(grid);

    const hullGroup = new THREE.Group();
    scene.add(hullGroup);

    const bbox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.4 }),
    );
    scene.add(bbox);

    const objs: SceneObjects = { scene, camera, renderer, controls, visual: null, hullGroup, bbox, ground, grid };
    setSceneObjs(objs);

    const onResize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    window.addEventListener("resize", onResize);

    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const DT = 1 / 60;
    const MAX_SUBSTEPS = 4;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const now = performance.now();
      const elapsed = Math.min((now - last) / 1000, 0.1); // clamp large frame gaps
      last = now;
      const sim = simRef.current;
      if (sim?.active) {
        acc += elapsed * timeScaleRef.current;
        let steps = 0;
        while (acc >= DT && steps < MAX_SUBSTEPS) {
          sim.world.step();
          acc -= DT;
          steps++;
        }
        // Falling too far behind a frame's worth of time would make the sim run
        // faster than real time; drop the backlog to stay in real time.
        if (acc > DT) acc = DT;
        const pos = sim.body.translation();
        const rot = sim.body.rotation();
        if (objs.visual) {
          objs.visual.position.set(pos.x, pos.y, pos.z);
          objs.visual.quaternion.set(rot.x, rot.y, rot.z, rot.w);
        }
        objs.hullGroup.position.set(pos.x, pos.y, pos.z);
        objs.hullGroup.quaternion.set(rot.x, rot.y, rot.z, rot.w);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
    };
  }, []);

  /* Load the real visual GLB when the manifest arrives */
  useEffect(() => {
    if (!sceneObjs || !manifest) return;
    const objs = sceneObjs;
    const man = manifest;
    let disposed = false;
    const loader = new GLTFLoader();
    loader.load(
      fileUrl(jobId, man.visualModel),
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;
        root.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if ((mesh as THREE.Mesh).isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            // three sets geometry.boundingBox from the GLB accessor min/max
            // (which pygltflib baking may have left stale); recompute from the
            // actual vertices so the model is framed at its real size.
            mesh.geometry?.computeBoundingBox();
          }
        });
        // ground z=0 already, center horizontally
        const box = new THREE.Box3().setFromObject(root);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        root.position.x -= center.x;
        root.position.y -= center.y;
        objs.scene.add(root);
        objs.visual = root;
        // fit camera
        const dist = Math.max(size.length() / 2, 0.2) * 2.4;
        objs.camera.position.set(dist * 0.7, dist * 0.65, dist);
        objs.camera.lookAt(0, size.z / 2, 0);
        objs.controls.target.set(0, size.z / 2, 0);
        objs.controls.update();
        // bbox helper
        objs.bbox.geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(...size));
        objs.bbox.position.set(center.x, center.y, 0);
        objs.bbox.position.z = size.z / 2;
      },
      undefined,
      (err) => console.error("GLTF load failed", err),
    );
    return () => {
      disposed = true;
    };
  }, [sceneObjs, manifest, jobId]);

  /* Build hull meshes when manifest arrives */
  useEffect(() => {
    if (!sceneObjs || !manifest) return;
    const objs = sceneObjs;
    objs.hullGroup.clear();
    objs.hullGroup.add(buildHullMeshes(manifest.hulls));
  }, [sceneObjs, manifest]);

  /* Mode visibility */
  useEffect(() => {
    if (!sceneObjs) return;
    const objs = sceneObjs;
    const isCollision = mode === "collision";
    const isDrop = mode === "drop";
    const isModel = mode === "model";

    // Drop test shows only the rendered visual model; collision hulls are shown
    // in the Collision mode exclusively.
    objs.hullGroup.visible = isCollision;
    objs.ground.visible = isDrop;
    objs.grid.visible = isModel || isCollision;
    objs.bbox.visible = isModel;

    if (objs.visual) {
      objs.visual.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if ((mesh as THREE.Mesh).isMesh) {
          const mat = mesh.material as THREE.MeshStandardMaterial;
          if (mat) {
            mat.transparent = isCollision;
            mat.opacity = isCollision ? 0.25 : 1;
            mat.depthWrite = !isCollision;
          }
        }
      });
    }

    if (isDrop) {
      objs.camera.position.set(0.3, 0.5, 0.4);
      objs.controls.target.set(0, 0.2, 0);
    }
    objs.controls.update();
  }, [sceneObjs, mode]);

  /* Rapier drop simulation using real convex hulls.
     The world/body are created here; the render loop steps them with a fixed
     timestep accumulator. CCD is enabled so fast impact (1 m drop ≈ 4.4 m/s)
     does not tunnel through the ground. */
  useEffect(() => {
    if (mode !== "drop" || !sceneObjs || !manifest) return;
    const objs = sceneObjs;
    const man = manifest;
    let disposed = false;

    async function run() {
      const RAPIER = await import("@dimforge/rapier3d-compat");
      await RAPIER.init();
      if (disposed) return;

      const world = new RAPIER.World(new RAPIER.Vector3(0, -9.81, 0));
      // ground: top face exactly at z=0
      const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      const groundCol = RAPIER.ColliderDesc.cuboid(1.5, 0.05, 1.5);
      world.createCollider(groundCol.setTranslation(0, -0.05, 0), groundBody);

      // dynamic body dropped from 1 m, CCD on to prevent tunnelling
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(0, 1.0, 0)
          .setLinearDamping(0.05)
          .setAngularDamping(0.05)
          .setCcdEnabled(true),
      );
      for (const hull of man.hulls) {
        const pts = new Float32Array(hull.vertices.flat());
        const desc = RAPIER.ColliderDesc.convexHull(pts);
        if (desc) world.createCollider(desc, body);
      }

      // reset to drop pose
      if (objs.visual) {
        objs.visual.position.set(0, 1.0, 0);
        objs.visual.quaternion.identity();
      }
      objs.hullGroup.position.set(0, 1.0, 0);
      objs.hullGroup.quaternion.identity();

      simRef.current = {
        world,
        body,
        active: true,
      };
    }
    void run();

    return () => {
      disposed = true;
      if (simRef.current) simRef.current.active = false;
      simRef.current = null;
      if (objs.visual) {
        objs.visual.position.set(0, 0, 0);
        objs.visual.quaternion.identity();
      }
      objs.hullGroup.position.set(0, 0, 0);
      objs.hullGroup.quaternion.identity();
    };
  }, [mode, manifest, sceneObjs]);

  return (
    <>
      <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
      {mode === "drop" && (
        <div
          style={{
            position: "absolute",
            bottom: 14,
            left: "50%",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: 4,
            background: "rgba(13,17,23,0.85)",
            border: "1px solid #21262d",
            borderRadius: 8,
            padding: "4px 6px",
            fontSize: 11,
            color: "#8b949e",
            zIndex: 5,
          }}
        >
          <span style={{ marginRight: 6 }}>Speed</span>
          {[0.25, 0.5, 1].map((s) => (
            <button
              key={s}
              onClick={() => setTimeScale(s)}
              style={{
                padding: "2px 10px",
                border: "none",
                borderRadius: 5,
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 500,
                background: timeScale === s ? "#388bfd" : "transparent",
                color: timeScale === s ? "#fff" : "#8b949e",
              }}
            >
              {s}x
            </button>
          ))}
        </div>
      )}
    </>
  );
}
