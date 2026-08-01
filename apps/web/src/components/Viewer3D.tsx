import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { ViewerManifest, ViewerHull } from "../types.js";
import type { ViewerMode } from "../App.js";

const CAMERA_DISTANCE_SCALE = 1.2;
const DROP_GROUND_HALF_SIZE = 6;
const SHADOW_HALF_SIZE = 7;

/* ── Helpers ── */

function buildHullGeometry(hull: ViewerHull): THREE.BufferGeometry {
  // Pipeline assets are Z-up; Three.js and the Rapier preview are Y-up.
  // Rotate -90 degrees around X: (x, y, z) -> (x, z, -y).
  const verts = new Float32Array(hull.vertices.flatMap(([x = 0, y = 0, z = 0]) => [x, z, -y]));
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
        opacity: 0.55,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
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

function buildGroundAndGrid() {
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(DROP_GROUND_HALF_SIZE * 2, DROP_GROUND_HALF_SIZE * 2),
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

const MAX_PHYSICS_HULL_POINTS = 128;

/** Keep a deterministic, well-distributed subset for a stable low-cost collider. */
function physicsHullPoints(vertices: number[][]): Float32Array {
  if (vertices.length <= MAX_PHYSICS_HULL_POINTS) {
    return new Float32Array(vertices.flatMap(([x = 0, y = 0, z = 0]) => [x, z, -y]));
  }
  const sampled: number[] = [];
  const step = vertices.length / MAX_PHYSICS_HULL_POINTS;
  for (let i = 0; i < MAX_PHYSICS_HULL_POINTS; i++) {
    const [x = 0, y = 0, z = 0] = vertices[Math.floor(i * step)]!;
    sampled.push(x, z, -y);
  }
  return new Float32Array(sampled);
}

export function Viewer3D({ jobId, manifest, mode }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  interface SceneObjects {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    visual: THREE.Object3D | null;
    hullGroup: THREE.Group;
    bbox: THREE.LineSegments;
    pushArrow: THREE.ArrowHelper;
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
      mass: () => number;
      wakeUp: () => void;
      applyImpulseAtPoint: (
        impulse: { x: number; y: number; z: number },
        point: { x: number; y: number; z: number },
        wakeUp: boolean,
      ) => void;
    };
    active: boolean;
  }
  const simRef = useRef<SimState | null>(null);
  interface PushDrag {
    pointerId: number;
    startX: number;
    startY: number;
    localPoint: THREE.Vector3;
    direction: THREE.Vector3;
    deltaVelocity: number;
  }
  const pushDragRef = useRef<PushDrag | null>(null);
  const [pushSpeed, setPushSpeed] = useState<number | null>(null);
  const [isPushing, setIsPushing] = useState(false);

  /* Drop-test playback speed (slow-mo); default 0.25x so the fall is observable.
     The render loop reads timeScaleRef so no re-creation of the physics loop is
     needed when the user changes speed. */
  const [timeScale, setTimeScale] = useState(0.5);
  const timeScaleRef = useRef(0.5);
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
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.06, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.01;
    controls.maxDistance = 20;
    controls.update();

    scene.add(new THREE.AmbientLight(0x404060, 2.5));
    const key = new THREE.DirectionalLight(0xffffff, 3);
    key.position.set(4, 8, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 0.1;
    key.shadow.camera.far = 25;
    key.shadow.camera.left = -SHADOW_HALF_SIZE;
    key.shadow.camera.right = SHADOW_HALF_SIZE;
    key.shadow.camera.top = SHADOW_HALF_SIZE;
    key.shadow.camera.bottom = -SHADOW_HALF_SIZE;
    key.shadow.bias = -0.0001;
    key.shadow.normalBias = 0.001;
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
    const pushArrow = new THREE.ArrowHelper(
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(),
      0.1,
      0x3fb950,
      0.025,
      0.014,
    );
    pushArrow.visible = false;
    scene.add(pushArrow);

    const objs: SceneObjects = {
      scene,
      camera,
      renderer,
      controls,
      visual: null,
      hullGroup,
      bbox,
      pushArrow,
      ground,
      grid,
    };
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
        const drag = pushDragRef.current;
        if (drag) {
          const point = drag.localPoint
            .clone()
            .applyQuaternion(new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w))
            .add(new THREE.Vector3(pos.x, pos.y, pos.z));
          objs.pushArrow.position.copy(point);
        }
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
      man.visualModel, // already a full /api/v1/jobs/:id/files/... path
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene;
        // GLB vertices are baked Z-up by the pipeline. Three.js uses Y-up.
        root.rotation.x = -Math.PI / 2;
        const maxAnisotropy = objs.renderer.capabilities.getMaxAnisotropy();
        root.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if ((mesh as THREE.Mesh).isMesh) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            // three sets geometry.boundingBox from the GLB accessor min/max
            // (which pygltflib baking may have left stale); recompute from the
            // actual vertices so the model is framed at its real size.
            mesh.geometry?.computeBoundingBox();
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const material of materials) {
              const map = (material as THREE.MeshStandardMaterial).map;
              if (map) {
                map.anisotropy = maxAnisotropy;
                map.needsUpdate = true;
              }
              const collisionOverlay = modeRef.current === "collision";
              material.transparent = collisionOverlay;
              material.opacity = collisionOverlay ? 0.18 : 1;
              material.depthWrite = !collisionOverlay;
            }
          }
        });
        // ground z=0 already, center horizontally
        const box = new THREE.Box3().setFromObject(root);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        // Keep the fixed asset-axis conversion on a child. The parent receives
        // Rapier's world transform, so an identity body rotation cannot erase it.
        const visualBody = new THREE.Group();
        visualBody.add(root);
        if (objs.visual) objs.scene.remove(objs.visual);
        objs.scene.add(visualBody);
        objs.visual = visualBody;
        // fit camera
        const dist = Math.max(size.length() / 2, 0.2) * 2.4;
        const target = new THREE.Vector3(0, size.y / 2, 0);
        const fittedPosition = new THREE.Vector3(dist * 0.7, dist * 0.65, dist);
        // Move farther along the same target-to-camera ray so framing gains
        // breathing room without changing the established viewing angle.
        objs.camera.position
          .copy(target)
          .add(fittedPosition.sub(target).multiplyScalar(CAMERA_DISTANCE_SCALE));
        objs.camera.lookAt(target);
        objs.controls.target.copy(target);
        objs.controls.update();
        // bbox helper
        objs.bbox.geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(...size));
        objs.bbox.position.copy(center);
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
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of materials) {
            mat.transparent = isCollision;
            mat.opacity = isCollision ? 0.18 : 1;
            mat.depthWrite = !isCollision;
          }
        }
      });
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
      const groundCol = RAPIER.ColliderDesc.cuboid(
        DROP_GROUND_HALF_SIZE,
        0.05,
        DROP_GROUND_HALF_SIZE,
      );
      world.createCollider(groundCol.setTranslation(0, -0.05, 0), groundBody);

      // dynamic body dropped from 1 m, CCD on to prevent tunnelling
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(0, 1.0, 0)
          .setLinearDamping(0.8)
          .setAngularDamping(1.5)
          .setCcdEnabled(true),
      );
      for (const hull of man.hulls) {
        const pts = physicsHullPoints(hull.vertices);
        const desc = RAPIER.ColliderDesc.convexHull(pts);
        if (desc) {
          desc
            .setDensity(man.physics.densityKgM3)
            .setFriction((man.physics.staticFriction + man.physics.dynamicFriction) / 2)
            .setRestitution(man.physics.restitution);
          world.createCollider(desc, body);
        }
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

  /* Drag on the rendered object and release to apply a mass-normalized impulse
     at the picked surface point. Off-center pushes naturally create torque. */
  useEffect(() => {
    if (mode !== "drop" || !sceneObjs) return;
    const objs = sceneObjs;
    const canvas = objs.renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const cameraRight = new THREE.Vector3();
    const cameraUp = new THREE.Vector3();

    const finishPush = (event: PointerEvent, apply: boolean) => {
      const drag = pushDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const sim = simRef.current;
      if (apply && sim?.active && drag.deltaVelocity > 0 && drag.direction.lengthSq() > 0) {
        const pos = sim.body.translation();
        const rot = sim.body.rotation();
        const worldPoint = drag.localPoint
          .clone()
          .applyQuaternion(new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w))
          .add(new THREE.Vector3(pos.x, pos.y, pos.z));
        const mass = Math.max(sim.body.mass(), 1e-6);
        const impulse = drag.direction.clone().multiplyScalar(mass * drag.deltaVelocity);
        sim.body.wakeUp();
        sim.body.applyImpulseAtPoint(impulse, worldPoint, true);
      }
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      pushDragRef.current = null;
      objs.pushArrow.visible = false;
      objs.controls.enabled = true;
      setPushSpeed(null);
      setIsPushing(false);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !objs.visual || !simRef.current?.active) return;
      const rect = canvas.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, objs.camera);
      const hit = raycaster.intersectObject(objs.visual, true)[0];
      if (!hit) return;

      event.preventDefault();
      event.stopPropagation();
      canvas.setPointerCapture(event.pointerId);
      objs.controls.enabled = false;
      const localPoint = objs.visual.worldToLocal(hit.point.clone());
      pushDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        localPoint,
        direction: new THREE.Vector3(),
        deltaVelocity: 0,
      };
      objs.pushArrow.position.copy(hit.point);
      objs.pushArrow.visible = true;
      setPushSpeed(0);
      setIsPushing(true);
    };

    const onPointerMove = (event: PointerEvent) => {
      const drag = pushDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = canvas.getBoundingClientRect();
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const dragRatio = Math.hypot(dx, dy) / Math.max(1, Math.min(rect.width, rect.height));
      // About 1 m/s per 12.5% of the shorter canvas edge, capped for CCD stability.
      drag.deltaVelocity = dragRatio < 0.015 ? 0 : Math.min(4, dragRatio * 8);
      objs.camera.updateMatrixWorld();
      cameraRight.setFromMatrixColumn(objs.camera.matrixWorld, 0);
      cameraUp.setFromMatrixColumn(objs.camera.matrixWorld, 1);
      drag.direction.copy(cameraRight).multiplyScalar(dx).addScaledVector(cameraUp, -dy);
      if (drag.direction.lengthSq() > 1e-10) drag.direction.normalize();

      const strength = drag.deltaVelocity / 4;
      const color = strength < 0.4 ? 0x3fb950 : strength < 0.75 ? 0xd29922 : 0xf85149;
      if (drag.direction.lengthSq() > 0) objs.pushArrow.setDirection(drag.direction);
      objs.pushArrow.setLength(0.06 + strength * 0.34, 0.025, 0.014);
      objs.pushArrow.setColor(new THREE.Color(color));
      setPushSpeed(drag.deltaVelocity);
    };

    const onPointerUp = (event: PointerEvent) => finishPush(event, true);
    const onPointerCancel = (event: PointerEvent) => finishPush(event, false);
    canvas.addEventListener("pointerdown", onPointerDown, true);
    canvas.addEventListener("pointermove", onPointerMove, true);
    canvas.addEventListener("pointerup", onPointerUp, true);
    canvas.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown, true);
      canvas.removeEventListener("pointermove", onPointerMove, true);
      canvas.removeEventListener("pointerup", onPointerUp, true);
      canvas.removeEventListener("pointercancel", onPointerCancel, true);
      pushDragRef.current = null;
      objs.pushArrow.visible = false;
      objs.controls.enabled = true;
      setPushSpeed(null);
      setIsPushing(false);
    };
  }, [mode, sceneObjs]);

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          height: "100%",
          display: "block",
          cursor: mode === "drop" ? (isPushing ? "grabbing" : "grab") : "default",
          touchAction: mode === "drop" ? "none" : "auto",
        }}
      />
      {mode === "drop" && (
        <>
          <div
            style={{
              position: "absolute",
              bottom: 52,
              left: "50%",
              transform: "translateX(-50%)",
              padding: "4px 9px",
              borderRadius: 6,
              background: "rgba(13,17,23,0.8)",
              color: pushSpeed == null ? "#8b949e" : "#f0f6fc",
              fontSize: 11,
              pointerEvents: "none",
              zIndex: 5,
            }}
          >
            {pushSpeed == null
              ? "Drag the object to push"
              : `Release to push · Δv ${pushSpeed.toFixed(2)} m/s`}
          </div>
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
        </>
      )}
    </>
  );
}
