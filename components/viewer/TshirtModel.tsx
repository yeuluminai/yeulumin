"use client";

import React, { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useGLTF, Decal, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import { useViewerStore, type DesignLayer } from "./useViewerStore";
import { registerGarmentCapturer } from "./snapshotRegistry";

// Preload only the light default model. The oversized (~18MB) and hoodie (~43MB) GLBs are
// fetched on demand — preloading everything at once made the selected garment crawl in.
useGLTF.preload("/models/tshirt.glb");

// One texture per distinct image (layers that share an image share its texture).
// Textures are created as images load and disposed once no layer uses them.
function useLayerTextures(layers: DesignLayer[]) {
  const [textures, setTextures] = useState<Map<string, THREE.Texture>>(() => new Map());
  const cacheRef = useRef(new Map<string, THREE.Texture>());
  const loadingRef = useRef(new Set<string>());
  const wantedRef = useRef(new Set<string>());

  useEffect(() => {
    const cache = cacheRef.current;
    const wanted = new Set(layers.map((l) => l.src));
    wantedRef.current = wanted;
    let changed = false;

    for (const [src, tex] of cache) {
      if (!wanted.has(src)) {
        tex.dispose();
        cache.delete(src);
        changed = true;
      }
    }

    const loader = new THREE.TextureLoader();
    wanted.forEach((src) => {
      if (cache.has(src) || loadingRef.current.has(src)) return;
      loadingRef.current.add(src);
      loader.load(
        src,
        (tex) => {
          loadingRef.current.delete(src);
          if (!wantedRef.current.has(src)) {
            tex.dispose(); // layer was removed while its image was loading
            return;
          }
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 8;
          tex.needsUpdate = true;
          cache.set(src, tex);
          setTextures(new Map(cache));
        },
        undefined,
        () => loadingRef.current.delete(src)
      );
    });

    if (changed) setTextures(new Map(cache));
  }, [layers]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      cache.forEach((t) => t.dispose());
      cache.clear();
    };
  }, []);

  return textures;
}

interface TshirtModelProps {
  scale?: number;
  autoRotateSpeed?: number;
}

export default function TshirtModel({
  scale = 1.1,
  autoRotateSpeed = 1.0,
}: TshirtModelProps) {
  const color = useViewerStore((s) => s.color);
  const view = useViewerStore((s) => s.view);
  const layers = useViewerStore((s) => s.layers);
  const garmentType = useViewerStore((s) => s.garmentType);
  const textures = useLayerTextures(layers);
  const meshRef = useRef<THREE.Mesh>(null);
  const controlsRef = useRef<any>(null);

  const isHoodie = garmentType === "hoodie";
  const isOversized = garmentType === "oversized";
  const useSceneRenderer = isHoodie || isOversized; // multi-mesh models use <primitive object={scene}>

  // Access three.js canvas size
  const { size: canvasSize, gl, scene: rootScene, camera } = useThree();
  const garmentGroupRef = useRef<THREE.Group>(null);

  // Scale up on narrow screens, but clamp so the garment never clips the canvas edges
  const responsiveScale = useMemo(() => {
    const aspect = canvasSize.width / Math.max(1, canvasSize.height);
    const visibleH = 2 * 3.7 * Math.tan((45 / 2) * (Math.PI / 180)); // camera fov 45, ~3.7 from target
    const fitW = (visibleH * aspect * 0.9) / 0.66; // widest garment ≈ 0.66 units
    const fitH = (visibleH * 0.85) / 0.72; // tallest garment ≈ 0.72 units
    const mult = aspect < 1 ? Math.min(2.25, 1.2 / aspect) : 1;
    return Math.min(scale * mult, fitW, fitH);
  }, [scale, canvasSize.width, canvasSize.height]);

  const glbPath = isHoodie
    ? "/models/premium_eco_hoodie.glb"
    : isOversized
      ? "/models/oversized_t-shirt.glb"
      : "/models/tshirt.glb";
  const { nodes, materials, scene } = useGLTF(glbPath) as any;

  const meshKey = useMemo(() => {
    return Object.keys(nodes).find((key) => nodes[key].type === "Mesh") || "T_Shirt_male";
  }, [nodes]);
  const shirtMeshNode = nodes[meshKey];

  // Apply fabric color dynamically, strip pre-baked GLB textures (flames design & normal maps), and hide flame stitches
  useEffect(() => {
    if (useSceneRenderer && scene) {
      scene.traverse((child: any) => {
        if (child.userData?.isDecal) return; // never recolor our own print decals
        const name = (child.name || "").toLowerCase();
        const parentName = (child.parent?.name || "").toLowerCase();

        // Hide flame stitching mesh nodes (hoodie_stitches_0) and flame graphic overlay nodes
        if (
          name.includes("stitches") ||
          name.includes("striki") ||
          name.includes("flame") ||
          name.includes("graphic") ||
          name.includes("print") ||
          parentName.includes("stitches") ||
          parentName.includes("striki") ||
          parentName.includes("flame") ||
          parentName.includes("graphic") ||
          parentName.includes("print")
        ) {
          child.visible = false;
        }

        if (child.isMesh && child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((mat: any) => {
            if (mat) {
              // Strip pre-baked diffuse texture, normal map (flame contours), & ambient occlusion maps
              mat.map = null;
              mat.normalMap = null;
              mat.roughnessMap = null;
              mat.metalnessMap = null;
              mat.aoMap = null;
              mat.emissiveMap = null;

              const matName = (mat.name || "").toLowerCase();
              const isMetalHardware =
                matName.includes("material.009") ||
                matName.includes("material.003") ||
                matName.includes("metal") ||
                matName.includes("aglet") ||
                matName.includes("eyelet");

              if (!isMetalHardware) {
                mat.color.set(color);
                mat.roughness = 0.65;
              }
              mat.needsUpdate = true;
            }
          });
        }
      });
    } else {
      if (shirtMeshNode && shirtMeshNode.material) {
        shirtMeshNode.material.map = null;
        shirtMeshNode.material.normalMap = null;
        shirtMeshNode.material.roughnessMap = null;
        shirtMeshNode.material.aoMap = null;
        shirtMeshNode.material.color.set(color);
        shirtMeshNode.material.roughness = 0.6;
        shirtMeshNode.material.needsUpdate = true;
      }
    }
  }, [color, shirtMeshNode, materials, useSceneRenderer, isHoodie, scene]);

  useEffect(() => {
    if (useSceneRenderer && scene) {
      // Center the model inside its parent group. The bounding box is measured in world space,
      // so convert its center into the parent's local space — otherwise the parent's scale/offset
      // gets applied twice and the garment can be pushed out of view (depending on render timing).
      scene.position.set(0, 0, 0);
      scene.parent?.updateWorldMatrix(true, false);
      scene.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(scene);
      const center = box.getCenter(new THREE.Vector3());
      if (scene.parent) scene.parent.worldToLocal(center);

      scene.position.set(-center.x, -center.y, -center.z);
      scene.updateMatrixWorld(true);
    }
  }, [useSceneRenderer, scene]);

  // ── Print decals for multi-mesh garments (hoodie / oversized) ──
  // These GLBs are split across several meshes with nested transforms, so each layer is
  // projected in world space onto every fabric mesh it touches and parented to that mesh.
  useEffect(() => {
    if (!useSceneRenderer || !scene || layers.length === 0) return;

    scene.updateWorldMatrix(true, true);

    const isChainVisible = (obj: THREE.Object3D | null): boolean => {
      for (let o = obj; o; o = o.parent) if (!o.visible) return false;
      return true;
    };

    const fabric: THREE.Mesh[] = [];
    scene.traverse((child: any) => {
      if (child.isMesh && !child.userData?.isDecal && isChainVisible(child)) fabric.push(child);
    });
    if (fabric.length === 0) return;

    const box = new THREE.Box3();
    fabric.forEach((m) => box.expandByObject(m));
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Placement params are tuned on the classic tee (≈0.55 wide, 0.61 tall); map them proportionally
    const REF_W = 0.55;
    const REF_H = 0.61;
    const chestAnchor = isHoodie ? 0.1 : 0.13; // chest height above garment center (fraction of height)
    const widthFactor = isHoodie ? 0.9 : 1.0;
    const depth = size.z * 0.5; // deep enough to wrap the surface, shallow enough to miss the other side

    const created: THREE.Mesh[] = [];
    const materials: THREE.Material[] = [];
    const meshBox = new THREE.Box3();

    layers.forEach((layer, index) => {
      const texture = textures.get(layer.src);
      if (!texture) return;

      const isBackSide = layer.side === "back";
      const x = center.x + (layer.x / REF_W) * size.x * (isBackSide ? -1 : 1);
      const y = center.y + chestAnchor * size.y + ((layer.y - 0.05) / REF_H) * size.y;
      const printSize = (layer.scale / REF_W) * size.x * widthFactor;

      // Find the actual fabric surface at (x, y) on the chosen side
      const dirZ = isBackSide ? 1 : -1;
      const origin = new THREE.Vector3(x, y, isBackSide ? box.min.z - 1 : box.max.z + 1);
      const raycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, dirZ));
      const hit = raycaster.intersectObjects(fabric, false)[0];
      const projectorPos = hit ? hit.point.clone() : new THREE.Vector3(x, y, isBackSide ? box.min.z : box.max.z);

      const orientation = new THREE.Euler(0, isBackSide ? Math.PI : 0, layer.rotation || 0);
      const projectorSize = new THREE.Vector3(printSize, printSize, depth);
      // Generous bounds check (a rotated print reaches further out than its unrotated square)
      const projectorBox = new THREE.Box3().setFromCenterAndSize(
        projectorPos,
        new THREE.Vector3(printSize * 1.5, printSize * 1.5, depth)
      );

      // Unlit + no tone mapping: the print keeps its true colors instead of being washed out
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4 - index,
        toneMapped: false,
      });
      materials.push(material);

      fabric.forEach((m) => {
        meshBox.setFromObject(m);
        if (!meshBox.intersectsBox(projectorBox)) return;
        const geom = new DecalGeometry(m, projectorPos, orientation, projectorSize);
        if (!geom.attributes.position || geom.attributes.position.count === 0) {
          geom.dispose();
          return;
        }
        // DecalGeometry outputs world-space vertices; convert to the mesh's local space so it follows the mesh
        geom.applyMatrix4(m.matrixWorld.clone().invert());
        const decalMesh = new THREE.Mesh(geom, material);
        decalMesh.userData.isDecal = true;
        decalMesh.renderOrder = 1 + index; // later layers draw on top
        m.add(decalMesh);
        created.push(decalMesh);
      });
    });

    return () => {
      created.forEach((d) => {
        d.parent?.remove(d);
        d.geometry.dispose();
      });
      materials.forEach((m) => m.dispose());
    };
  }, [useSceneRenderer, scene, layers, textures, isHoodie, responsiveScale]);

  // ── Product shots for the cart: render the real garment straight-on from the front and back ──
  useEffect(() => {
    return registerGarmentCapturer((size = 512) => {
      const group = garmentGroupRef.current;
      const canvas = gl.domElement;
      if (!group || !canvas.width || !canvas.height) return null;

      group.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(group);
      if (box.isEmpty()) return null;
      const center = box.getCenter(new THREE.Vector3());
      const dims = box.getSize(new THREE.Vector3());

      const w = canvas.width;
      const h = canvas.height;
      const side = Math.min(w, h); // square crop from the middle of the canvas
      const shotCam = (camera as THREE.PerspectiveCamera).clone();
      shotCam.aspect = w / h;
      shotCam.updateProjectionMatrix();

      // Distance so the garment (+12% margin) fills the square crop
      const halfFov = THREE.MathUtils.degToRad(shotCam.fov) / 2;
      const need = Math.max(dims.x, dims.y) * 1.12;
      const distance = need / (2 * Math.tan(halfFov) * (side / h)) + dims.z / 2;

      const shoot = (sign: 1 | -1) => {
        shotCam.position.set(center.x, center.y, center.z + sign * distance);
        shotCam.lookAt(center);
        gl.render(rootScene, shotCam);

        const out = document.createElement("canvas");
        out.width = size;
        out.height = size;
        const ctx = out.getContext("2d");
        if (!ctx) return "";
        ctx.fillStyle = "#F5F6F8";
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(canvas, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
        return out.toDataURL("image/jpeg", 0.88);
      };

      const front = shoot(1);
      const back = shoot(-1);
      gl.render(rootScene, camera); // restore the user's view in the same frame (no flicker)
      return front && back ? { front, back } : null;
    });
  }, [gl, rootScene, camera]);

  const [autoRotate, setAutoRotate] = useState(true);
  const autoRotateTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const handleStart = () => {
    setAutoRotate(false);
    isAnimatingRef.current = false;
    if (autoRotateTimeoutRef.current) {
      clearTimeout(autoRotateTimeoutRef.current);
    }
  };

  const handleEnd = () => {
    if (autoRotateTimeoutRef.current) {
      clearTimeout(autoRotateTimeoutRef.current);
    }
    autoRotateTimeoutRef.current = setTimeout(() => {
      setAutoRotate(true);
    }, 3000);
  };

  const prevViewRef = useRef<string>(view);
  const isAnimatingRef = useRef<boolean>(false);
  const targetAzimuth = useRef(0);
  const targetPolar = useRef(1.4);

  useEffect(() => {
    if (view !== prevViewRef.current) {
      prevViewRef.current = view;
      isAnimatingRef.current = true;

      if (view === "front") {
        targetAzimuth.current = 0;
        targetPolar.current = 1.4;
      } else if (view === "back") {
        targetAzimuth.current = Math.PI;
        targetPolar.current = 1.4;
      } else if (view === "side") {
        targetAzimuth.current = Math.PI / 2.5;
        targetPolar.current = 1.4;
      }
    }
  }, [view]);

  useFrame((state) => {
    if (meshRef.current) {
      meshRef.current.position.y = Math.sin(state.clock.getElapsedTime() * 0.6) * 0.02;
    }

    if (isAnimatingRef.current && controlsRef.current) {
      const camera = state.camera;
      const target = controlsRef.current.target || new THREE.Vector3(0, -0.55, 0);

      const relPos = new THREE.Vector3().copy(camera.position).sub(target);
      const spherical = new THREE.Spherical().setFromVector3(relPos);

      const targetAz = targetAzimuth.current;
      const targetPol = targetPolar.current;

      let diffTheta = targetAz - spherical.theta;
      diffTheta = Math.atan2(Math.sin(diffTheta), Math.cos(diffTheta));

      spherical.theta += diffTheta * 0.08;
      spherical.phi = THREE.MathUtils.lerp(spherical.phi, targetPol, 0.08);

      const newRelPos = new THREE.Vector3().setFromSpherical(spherical);
      camera.position.copy(target).add(newRelPos);

      controlsRef.current.update();

      const azClose = Math.abs(diffTheta) < 0.01;
      const polClose = Math.abs(spherical.phi - targetPol) < 0.01;
      if (azClose && polClose) {
        isAnimatingRef.current = false;
      }
    }
  });

  // Projection depth for the classic tee (~0.27 units thick): shallow enough that a front
  // print never bleeds through onto the back collar/sides, deep enough to wrap the chest curve.
  const TEE_DECAL_DEPTH = 0.1;
  return (
    <>
      {useSceneRenderer ? (
        <>
          <group ref={garmentGroupRef} position={[0, -0.55, 0]} scale={[responsiveScale, responsiveScale, responsiveScale]}>
            <primitive object={scene} />
          </group>
        </>
      ) : (
        <group ref={garmentGroupRef} position={[0, -0.55, 0]} scale={[responsiveScale, responsiveScale, responsiveScale]}>
          <mesh
            ref={meshRef}
            geometry={shirtMeshNode.geometry}
            material={shirtMeshNode.material}
          >
            {layers.map((layer, index) => {
              const texture = textures.get(layer.src);
              if (!texture) return null;
              const isBack = layer.side === "back";
              return (
                <Decal
                  key={layer.id}
                  mesh={meshRef as any}
                  position={[isBack ? -layer.x : layer.x, layer.y, isBack ? -0.125 : 0.125]}
                  rotation={[0, isBack ? Math.PI : 0, layer.rotation || 0]}
                  scale={[layer.scale, layer.scale, TEE_DECAL_DEPTH]}
                  map={texture}
                  polygonOffsetFactor={-1 - index}
                  renderOrder={1 + index}
                  material-depthWrite={false}
                  material-toneMapped={false}
                />
              );
            })}
          </mesh>
        </group>
      )}

      <OrbitControls
        ref={controlsRef}
        target={[0, -0.55, 0]}
        enablePan={false}
        minDistance={1.5}
        maxDistance={5}
        minPolarAngle={Math.PI / 4}
        maxPolarAngle={Math.PI / 1.6}
        enableDamping
        dampingFactor={0.08}
        autoRotate={autoRotate}
        autoRotateSpeed={autoRotateSpeed}
        onStart={handleStart}
        onEnd={handleEnd}
      />
    </>
  );
}
