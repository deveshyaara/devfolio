'use client';

import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

interface SplineSceneProps {
  heroRef: React.RefObject<HTMLElement | null>;
}

const GLB_MODEL_URL = '/assets/20261204185821_6790f2c7.glb';

/**
 * SplineScene — High-impact interactive 3D upper-body hero viewer for
 * `/assets/20261204185821_6790f2c7.glb`.
 *
 * Framing & Experience:
 * - Portrait telephoto camera (`fov: 32`) zoomed in on the UPPER BODY (chest/shoulders -> head)
 * - Procedural studio IBL (`RoomEnvironment` + `PMREMGenerator`) so PBR normal & roughness maps pop
 * - Dynamic `#0052FF` electric-blue rim light that sweeps across the bust following your cursor
 * - Weighted spring-damped head/bust tracking + click-and-drag 360° spin with momentum inertia
 * - Scroll-driven cinematic dolly push-in & subtle 3D tilt as you leave the hero
 * - Dramatic profile-to-front entrance reveal once the model loads
 * - Pauses `rAF` completely via IntersectionObserver when offscreen (0% idle GPU)
 */
export default function SplineScene({ heroRef }: SplineSceneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [showHint, setShowHint] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const enterFallback = () => {
      const frame = window.requestAnimationFrame(() => {
        setStatus('fallback');
        window.dispatchEvent(new Event('stoik:spline-ready'));
      });
      return () => window.cancelAnimationFrame(frame);
    };

    // Mobile optimization: skip heavy 68.5MB 3D model on viewports < 810px
    if (window.innerWidth < 810) {
      return enterFallback();
    }

    // Verify WebGL availability
    try {
      const testCanvas = document.createElement('canvas');
      const gl =
        testCanvas.getContext('webgl2') ||
        testCanvas.getContext('webgl') ||
        testCanvas.getContext('experimental-webgl');
      if (!gl) {
        return enterFallback();
      }
    } catch {
      return enterFallback();
    }

    const hostEl = hostRef.current;
    const canvasHostEl = canvasHostRef.current;
    if (!hostEl || !canvasHostEl) return;

    let cancelled = false;
    let rafId = 0;

    const width = Math.max(1, hostEl.clientWidth);
    const height = Math.max(1, hostEl.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.78;
    renderer.domElement.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto;cursor:grab;touch-action:pan-y;';

    canvasHostEl.innerHTML = '';
    canvasHostEl.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    // Procedural studio environment map for ultra-crisp PBR highlights & reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // Flattering portrait telephoto lens — slightly pulled back with hair sitting below hero text
    const baseCameraZ = 2.95;
    const baseCameraY = 0.18;
    const camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 50);
    camera.position.set(0, baseCameraY, baseCameraZ + 0.6);

    // Sculptural low-key editorial lighting rig (prevents washed-out white highlights)
    const ambient = new THREE.AmbientLight(0xffffff, 0.12);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0xdbe2ee, 0x4b5563, 0.28);
    hemi.position.set(0, 4, 0);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff6ec, 1.15);
    keyLight.position.set(2.8, 3.6, 3.8);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xc2d4f2, 0.38);
    fillLight.position.set(-3.6, 1.2, 2.0);
    scene.add(fillLight);

    const backRimLight = new THREE.DirectionalLight(0xeef4ff, 0.55);
    backRimLight.position.set(-1.5, 2.8, -3.6);
    scene.add(backRimLight);

    // Dynamic electric-blue (#0052FF) sculptural rim light that tracks the cursor in 3D
    const cursorLight = new THREE.PointLight(0x0052ff, 4.2, 7.5, 1.5);
    cursorLight.position.set(1.2, 0.6, 1.8);
    scene.add(cursorLight);

    // Subtle secondary ice-blue specular accent on opposite side
    const accentLight = new THREE.PointLight(0x6ea8ff, 1.6, 6.5, 1.65);
    accentLight.position.set(-1.6, 0.2, 1.2);
    scene.add(accentLight);

    const pivot = new THREE.Group();
    scene.add(pivot);

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/assets/vendor/draco/');

    const gltfLoader = new GLTFLoader();
    gltfLoader.setDRACOLoader(dracoLoader);

    let modelLoaded = false;
    let entranceProgress = 0;

    gltfLoader.load(
      GLB_MODEL_URL,
      (gltf) => {
        if (cancelled) return;
        const model = gltf.scene;

        // Measure actual bounding box and frame strictly on the UPPER BODY (chest/shoulders -> head)
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        // Normalize full height to ~3.35 units so upper body fills centerpiece without excessive zoom
        const targetFullHeight = 3.35;
        const scale = targetFullHeight / (size.y || 1);

        // Focus pivot higher on the model so the head/hair sit cleanly BELOW the hero text
        const upperBodyFocusY = box.min.y + size.y * 0.80;

        model.scale.setScalar(scale);
        model.position.set(
          -center.x * scale,
          -upperBodyFocusY * scale - 0.18,
          -center.z * scale
        );

        // Tone down IBL intensity so shadows stay rich and textures aren't bleached white
        model.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const mat of mats) {
              if (mat && 'envMapIntensity' in mat) {
                (mat as THREE.MeshStandardMaterial).envMapIntensity = 0.42;
              }
            }
          }
        });

        pivot.add(model);
        modelLoaded = true;
        setStatus('ready');
        window.dispatchEvent(new Event('stoik:spline-ready'));
      },
      undefined,
      () => {
        if (cancelled) return;
        setStatus('fallback');
        window.dispatchEvent(new Event('stoik:spline-ready'));
      }
    );

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    // Pointer tracking + drag-to-spin physics
    let pointerNormX = 0;
    let pointerNormY = 0;
    let dragging = false;
    let lastDragX = 0;
    let lastDragY = 0;
    let dragYawOffset = 0;
    let dragPitchOffset = 0;
    let dragVelY = 0;
    let dragVelX = 0;
    let lastInteractionTime = 0;
    let hintDismissed = false;

    // Smoothed camera & pivot state
    let currentRotY = -0.45;
    let currentRotX = 0.06;
    let scrollProgress = 0;
    let heroVisible = true;

    const dismissHint = () => {
      if (!hintDismissed) {
        hintDismissed = true;
        setShowHint(false);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (dragging) {
        const dx = e.clientX - lastDragX;
        const dy = e.clientY - lastDragY;
        lastDragX = e.clientX;
        lastDragY = e.clientY;

        const sens = 0.0085;
        dragYawOffset += dx * sens;
        dragPitchOffset = Math.max(-0.32, Math.min(0.32, dragPitchOffset + dy * sens * 0.65));
        dragVelY = dx * sens * 0.6;
        dragVelX = dy * sens * 0.35;
        lastInteractionTime = performance.now();
        return;
      }

      if (!heroVisible) return;
      pointerNormX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      pointerNormY = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      lastDragX = e.clientX;
      lastDragY = e.clientY;
      dragVelY = 0;
      dragVelX = 0;
      lastInteractionTime = performance.now();
      renderer.domElement.style.cursor = 'grabbing';
      dismissHint();
      try {
        renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      lastInteractionTime = performance.now();
      renderer.domElement.style.cursor = 'grab';
      try {
        if (renderer.domElement.hasPointerCapture(e.pointerId)) {
          renderer.domElement.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    };

    const onDoubleClick = () => {
      dragYawOffset = 0;
      dragPitchOffset = 0;
      dragVelY = 0;
      dragVelX = 0;
    };

    const onScroll = () => {
      const heroEl = heroRef.current;
      if (!heroEl) return;
      const rect = heroEl.getBoundingClientRect();
      const total = Math.max(1, rect.height);
      scrollProgress = Math.max(0, Math.min(1, -rect.top / total));
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    onScroll();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!hostEl) return;
            const w = Math.max(1, hostEl.clientWidth);
            const h = Math.max(1, hostEl.clientHeight);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
          })
        : null;
    resizeObserver?.observe(hostEl);

    const heroEl = heroRef.current;
    const heroObserver =
      typeof IntersectionObserver !== 'undefined' && heroEl
        ? new IntersectionObserver(
            (entries) => {
              const visible = entries[0]?.isIntersecting ?? true;
              heroVisible = visible;
              if (visible && !rafId && !cancelled) {
                clock.getDelta(); // reset dt spike
                rafId = requestAnimationFrame(renderLoop);
              }
            },
            { threshold: 0.01 }
          )
        : null;
    if (heroObserver && heroEl) heroObserver.observe(heroEl);

    const clock = new THREE.Clock();

    function renderLoop() {
      if (cancelled || !heroVisible) {
        rafId = 0;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, clock.getDelta()));
      const elapsed = clock.elapsedTime;
      const now = performance.now();

      if (modelLoaded) {
        // Dramatic smooth entrance glide from slightly turned profile to commanding front bust
        if (entranceProgress < 1) {
          entranceProgress = Math.min(1, entranceProgress + (reducedMotion ? 1 : dt * 0.95));
        }
        const easeOutExpo =
          entranceProgress === 1 ? 1 : 1 - Math.pow(2, -9 * entranceProgress);

        // Apply momentum spin when released from dragging
        if (!dragging) {
          dragYawOffset += dragVelY * (dt * 60);
          dragPitchOffset = Math.max(
            -0.32,
            Math.min(0.32, dragPitchOffset + dragVelX * (dt * 60))
          );
          const friction = Math.pow(0.92, dt * 60);
          dragVelY *= friction;
          dragVelX *= friction;

          // Gently return to facing visitor after 3.2s idle
          if (now - lastInteractionTime > 3200) {
            const returnEase = 1 - Math.exp(-1.6 * dt);
            dragYawOffset *= 1 - returnEase;
            dragPitchOffset *= 1 - returnEase;
          }
        }

        // Scroll-driven cinematic dolly zoom & subtle dramatic turn
        const scrollDolly = reducedMotion ? 0 : scrollProgress * 0.55;
        const scrollYaw = reducedMotion ? 0 : scrollProgress * 0.32;
        const scrollRise = reducedMotion ? 0 : scrollProgress * 0.14;

        // Ambient breathing motion (subtle, sculptural)
        const breathY = reducedMotion ? 0 : Math.sin(elapsed * 1.15) * 0.022;
        const idleYaw = reducedMotion ? 0 : Math.sin(elapsed * 0.42) * 0.045;

        const targetRotY =
          (1 - easeOutExpo) * -0.45 +
          pointerNormX * 0.36 +
          dragYawOffset +
          scrollYaw +
          idleYaw;
        const targetRotX =
          (1 - easeOutExpo) * 0.06 +
          pointerNormY * 0.13 +
          dragPitchOffset -
          scrollProgress * 0.08;

        const follow = 1 - Math.exp(-(dragging ? 18 : 7.5) * dt);
        currentRotY += (targetRotY - currentRotY) * follow;
        currentRotX += (targetRotX - currentRotX) * follow;

        pivot.rotation.y = currentRotY;
        pivot.rotation.x = currentRotX;
        pivot.position.y = (1 - easeOutExpo) * -0.22 + breathY + scrollRise;

        // Camera smooth entrance zoom + scroll dolly push-in
        const targetCamZ = baseCameraZ + (1 - easeOutExpo) * 0.6 - scrollDolly;
        camera.position.z += (targetCamZ - camera.position.z) * (1 - Math.exp(-8 * dt));
        camera.position.y = baseCameraY + scrollProgress * 0.16;
        camera.lookAt(0, -0.08, 0);

        // Sweep the electric-blue rim light dynamically with the user's cursor
        const lightTargetX = pointerNormX * 2.1;
        const lightTargetY = -pointerNormY * 0.9 + 0.55;
        const lightFollow = 1 - Math.exp(-6 * dt);
        cursorLight.position.x += (lightTargetX - cursorLight.position.x) * lightFollow;
        cursorLight.position.y += (lightTargetY - cursorLight.position.y) * lightFollow;
        cursorLight.position.z = 1.65 + Math.cos(pointerNormX * 1.1) * 0.45;

        // Opposite soft ice-blue counter-accent
        accentLight.position.x += (-lightTargetX * 0.75 - accentLight.position.x) * lightFollow;
        accentLight.position.y += (-lightTargetY * 0.35 + 0.2 - accentLight.position.y) * lightFollow;
      }

      renderer.render(scene, camera);
      rafId = requestAnimationFrame(renderLoop);
    }

    rafId = requestAnimationFrame(renderLoop);

    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('scroll', onScroll);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      resizeObserver?.disconnect();
      heroObserver?.disconnect();
      dracoLoader.dispose();
      envTarget.dispose();

      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!mat) continue;
            for (const key of Object.keys(mat)) {
              const val = (mat as unknown as Record<string, unknown>)[key];
              if (val instanceof THREE.Texture) val.dispose();
            }
            mat.dispose();
          }
        }
      });

      renderer.dispose();
      canvasHostEl.innerHTML = '';
    };
  }, [heroRef]);

  if (status === 'fallback') {
    return null;
  }

  return (
    <div
      ref={hostRef}
      aria-label="Interactive 3D upper-body hero sculpture"
      className="pointer-events-auto absolute top-0 bottom-0 left-1/2 -translate-x-1/2 z-[8]"
      style={{
        width: 'clamp(460px, 84vw, 1180px)',
        maxWidth: '100%',
        height: '100%',
      }}
    >
      <div ref={canvasHostRef} className="absolute inset-0" />
      {status === 'ready' && (
        <div
          aria-hidden="true"
          className={`hidden md:flex items-center gap-2 pointer-events-none absolute bottom-[84px] left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/70 backdrop-blur-md border border-black/10 font-mono text-[10px] uppercase tracking-[0.1em] text-black/65 transition-opacity duration-700 ${
            showHint ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <span className="w-1.5 h-1.5 bg-[#0052FF]" />
          <span>Drag to spin 360° · Double-click to reset</span>
        </div>
      )}
    </div>
  );
}
