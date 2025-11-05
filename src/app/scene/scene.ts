import {
  AfterViewInit, Component, ElementRef,
  Inject, OnDestroy, PLATFORM_ID, ViewChild
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

type Collider = { box: THREE.Box3, node: THREE.Object3D };

@Component({
  selector: 'app-scene',
  standalone: true,
  template: `
    <div style="position:fixed;top:12px;left:12px;background:rgba(0,0,0,.38);color:#cfe8ff;
                padding:8px 10px;border-radius:8px;font:14px/1.3 system-ui,Arial;z-index:2">
      <b>Controls</b> — click canvas to capture mouse<br/>
      <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>←</kbd><kbd>→</kbd> strafe · mouse to look
    </div>
    <canvas #canvas style="width:100vw;height:100vh;display:block;outline:none;cursor:crosshair"></canvas>
  `,
  styles: [':host{display:block}']
})
export class SceneComponent implements AfterViewInit, OnDestroy {
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;

  private isBrowser = false;
  private raf = 0;

  // Three
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private clock!: THREE.Clock;

  // Player
  private eyeHeight = 1.7;
  private speed = 4;                 // m/s
  private playerPos = new THREE.Vector3();
  private yaw = 0; private pitch = 0;
  private keys: Record<string, boolean> = {};
  private radius = 0.45;             // player "body" radius

  // Environment
  private group!: THREE.Group;
  private bounds = new THREE.Box3();
  private spawn = new THREE.Vector3();

  // Colliders (basic AABBs)
  private colliders: Collider[] = [];

  constructor(@Inject(PLATFORM_ID) platformId: Object) {
    this.isBrowser = isPlatformBrowser(platformId);
  }

  async ngAfterViewInit() {
    if (!this.isBrowser) return;

    // renderer / scene / camera
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvasRef.nativeElement, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0e1a2a);
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 1500);
    this.scene.add(this.camera);
    this.clock = new THREE.Clock();

    // lights
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 0.85));
    const dir = new THREE.DirectionalLight(0xffffff, 1.0); dir.position.set(8,16,10);
    this.scene.add(dir);

    // input
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    this.canvasRef.nativeElement.addEventListener('click', () => this.canvasRef.nativeElement.requestPointerLock());
    document.addEventListener('pointerlockchange', this.onLock);
    window.addEventListener('mousemove', this.onMouse);
    window.addEventListener('resize', this.onResize);
    this.onResize();

    // load your GLB (scale if needed)
    await this.loadGLB('assets/glbs/city.glb', 1.0);

    // build colliders from loaded scene
    this.buildColliders(this.group);

    // place player
    this.playerPos.copy(this.spawn);
    this.camera.position.set(this.playerPos.x, this.playerPos.y, this.playerPos.z);

    // run
    this.raf = requestAnimationFrame(this.loop);
  }

  ngOnDestroy() {
    if (!this.isBrowser) return;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    window.removeEventListener('mousemove', this.onMouse);
    document.removeEventListener('pointerlockchange', this.onLock);
  }

  // ------- Load environment and compute global bounds -------
  private async loadGLB(url: string, scale = 1) {
    const loader = new GLTFLoader();
    try {
      const gltf = await loader.loadAsync(url);
      this.group = gltf.scene as THREE.Group;
      if (scale !== 1) this.group.scale.setScalar(scale);
      this.group.updateMatrixWorld(true);
      this.scene.add(this.group);

      // global bounds (outer shell)
      this.bounds.setFromObject(this.group);
      const center = new THREE.Vector3(); this.bounds.getCenter(center);

      // spawn at center, just above ground
      this.spawn.set(center.x, this.bounds.min.y + this.eyeHeight, center.z);
    } catch (e) {
      console.error('Failed to load GLB:', e);
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(40,40),
        new THREE.MeshStandardMaterial({ color: 0x445577 })
      );
      plane.rotation.x = -Math.PI/2;
      this.group = new THREE.Group();
      this.group.add(plane);
      this.scene.add(this.group);
      this.bounds.setFromObject(this.group);
      const center = new THREE.Vector3(); this.bounds.getCenter(center);
      this.spawn.set(center.x, this.bounds.min.y + this.eyeHeight, center.z);
    }
  }

  // ------- Build simple AABB colliders from meshes -------
  private buildColliders(root: THREE.Object3D) {
    this.colliders.length = 0;

    // tweak these to match your model naming
    const WALKABLE_KEYWORDS = ['road', 'street', 'ground', 'floor', 'sidewalk'];
    const isWalkable = (obj: THREE.Object3D) => {
      const name = (obj.name || '').toLowerCase();
      return WALKABLE_KEYWORDS.some(k => name.includes(k));
    };

    root.traverse(obj => {
      const mesh = obj as THREE.Mesh;
      const geom = mesh.geometry as THREE.BufferGeometry | undefined;

      if (!geom || !(mesh as any).isMesh) return;

      // Ignore obvious walkable surfaces; collide with everything else
      if (isWalkable(mesh)) return;

      // Compute world-space AABB for this mesh
      geom.computeBoundingBox();
      if (!geom.boundingBox) return;

      const box = new THREE.Box3().copy(geom.boundingBox);
      box.applyMatrix4(mesh.matrixWorld);

      // Slightly inflate height if very thin (to catch small trims)
      const size = new THREE.Vector3(); box.getSize(size);
      if (size.y < 0.2) {
        box.min.y -= 0.05;
        box.max.y += 0.05;
      }

      this.colliders.push({ box, node: mesh });
    });

    // (Optional) merge nearby boxes or cull super small ones
    this.colliders = this.colliders.filter(c => {
      const s = new THREE.Vector3(); c.box.getSize(s);
      return (s.x * s.y * s.z) > 0.005; // drop tiny debris
    });

    // Debug log
    console.log(`Built ${this.colliders.length} colliders`);
  }

  // ------- Collision test & resolution (per-axis) -------
  private resolveCollisions(next: THREE.Vector3, current: THREE.Vector3) {
    // Keep player on the ground level
    next.y = this.spawn.y;

    // Clamp within global bounds (coarse)
    const r = this.radius;
    next.x = THREE.MathUtils.clamp(next.x, this.bounds.min.x + r, this.bounds.max.x - r);
    next.z = THREE.MathUtils.clamp(next.z, this.bounds.min.z + r, this.bounds.max.z - r);

    // Try axis-separated resolution with a sphere vs AABB test
    const testSphere = (pos: THREE.Vector3) => new THREE.Sphere(pos, r);

    // first try X movement only
    const onlyX = new THREE.Vector3(next.x, next.y, current.z);
    const sx = testSphere(onlyX);
    let hitX = this.colliders.some(c => c.box.intersectsSphere(sx));
    if (hitX) onlyX.x = current.x; // cancel X

    // then try Z movement only (with updated X)
    const onlyXZ = new THREE.Vector3(onlyX.x, next.y, next.z);
    const sz = testSphere(onlyXZ);
    let hitZ = this.colliders.some(c => c.box.intersectsSphere(sz));
    if (hitZ) onlyXZ.z = current.z; // cancel Z

    // final candidate
    return onlyXZ;
  }

  // ------- Main loop: arrows + collisions -------
  private loop = () => {
    let dt = this.clock.getDelta();
    if (!isFinite(dt) || dt <= 0) dt = 0.016;
    dt = Math.min(dt, 0.033);

    const forward = new THREE.Vector3(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right   = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0,1,0)).negate();
    const input = new THREE.Vector3();
    if (this.keys['ArrowUp'])    input.add(forward);
    if (this.keys['ArrowDown'])  input.sub(forward);
    if (this.keys['ArrowLeft'])  input.sub(right);
    if (this.keys['ArrowRight']) input.add(right);
    if (input.lengthSq() > 0) input.normalize().multiplyScalar(this.speed * dt);

    const proposed = this.playerPos.clone().add(input);
    const resolved = this.resolveCollisions(proposed, this.playerPos);

    // commit
    this.playerPos.copy(resolved);

    // camera follow + look
    const head = new THREE.Vector3(this.playerPos.x, this.playerPos.y, this.playerPos.z);
    this.camera.position.copy(head);
    const look = new THREE.Vector3(
      Math.sin(this.yaw) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * Math.cos(this.pitch)
    );
    this.camera.lookAt(new THREE.Vector3().copy(head).add(look));

    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this.loop);
  };

  // ------- input / resize -------
  private onKey = (ev: KeyboardEvent) => { this.keys[ev.code] = ev.type === 'keydown'; };
  private onResize = () => {
    if (!this.renderer || !this.camera) return;
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
  };
  private onLock = () => {};
  private onMouse = (e: MouseEvent) => {
    if (document.pointerLockElement !== this.canvasRef.nativeElement) return;
    const s = 0.0025;
    this.yaw   -= e.movementX * s;
    this.pitch -= e.movementY * s;
    this.pitch = Math.max(-Math.PI/2+0.01, Math.min(Math.PI/2-0.01, this.pitch));
  };
}
