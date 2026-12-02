/* =========================================================
   🧊 오피스맵 3D (Three.js r160)
   ---------------------------------------------------------
   · 2D SVG 맵과 **같은 데이터**를 쓴다 — 캐릭터 위치는 mapLayer.nodes 의
     x/y(걷기·배치·속도·움직임 설정 포함)를 그대로 3D 좌표로 옮기고,
     구역(room)은 app.js 의 decideRoom() 결과를 그대로 받는다.
   · 말풍선·이름·이모지는 3D 좌표를 화면에 투영한 HTML 오버레이라 한글이
     선명하고, ⚙️ 설정(말풍선 크기·표시·움직임·속도·맵 높이)이 그대로 먹는다.
   · Three.js 는 저장소 사본(vendor/)에서만 읽고,
     실패하거나 WebGL 이 없으면 app.js 가 2D SVG 로 되돌린다.
   ========================================================= */
(function(){
  'use strict';

  const SOURCES = [
    './vendor/three.module.min.js',   /* 상대 경로는 './' 가 있어야 동적 import 가 해석된다 */
    /* 2026-12-03 1차 보안 패치: cdn.jsdelivr.net 폴백 제거 — 저장소 사본만 쓴다(M-4 공급망 위험). */
  ];

  /* SVG 1px → world 1/20 unit (720x400 → 36x20) */
  const PX = 20, OX = 360, OZ = 200;
  const wx = (sx) => (sx - OX) / PX;
  const wz = (sy) => (sy - OZ) / PX;
  const wl = (len) => len / PX;

  /* 2D SVG 의 4개 구역 사각형 그대로 */
  const ROOMS = [
    { key:'meeting', name:'회의실', x1:16,  y1:16,  x2:256, y2:196, floor:0xdcefe4, edge:0xb9d9c8, wall:0xc4e0d1 },
    { key:'desk',    name:'작업실', x1:268, y1:16,  x2:704, y2:196, floor:0xdde2f6, edge:0xbcc5e6, wall:0xc9d1ee },
    { key:'lounge',  name:'라운지', x1:16,  y1:208, x2:356, y2:384, floor:0xfbe1eb, edge:0xefbfd3, wall:0xf3cbdb },
    { key:'cafe',    name:'카페',   x1:368, y1:208, x2:704, y2:384, floor:0xf2e6cd, edge:0xdfcba6, wall:0xe8d8b8 },
  ];

  const C = {
    slab: 0xeadbc4, slabEdge: 0xdcc7a8,
    wood: 0xdfbd93, woodDark: 0xc9a273, woodLight: 0xeccfae,
    white: 0xfdfaf5, paper: 0xffffff,
    metal: 0xcfc9c2, dark: 0x5b5266,
    mint: 0xbfe0cd, lilac: 0xd6d2ef, pink: 0xf5d3e0, cream: 0xf8e9d2,
    screen: 0x8fb7dd, leaf: 0x9ecfa5, pot: 0xdcb79a,
    lampWarm: 0xffcf94,
  };

  const S = {
    THREE: null, loadPromise: null, ready: false, failed: false, error: '',
    renderer: null, scene: null, camera: null, root: null,
    canvas: null, labels: null, hooks: null,
    figures: new Map(), figOrder: [],
    cam: { th: 0, ph: 0.62, r: 30, tth: 0, tph: 0.62, tr: 30, target: null, user: false },
    active: false, raf: 0, clock: 0, lastT: 0, labelAt: 0,
    drag: null, pinch: null, ro: null, w: 1, h: 1,
  };

  /* ---------- 작은 도우미 ---------- */
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function supported(){
    try{
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    }catch(e){ return false; }
  }

  function load(){
    if (S.ready) return Promise.resolve(true);
    if (S.failed) return Promise.resolve(false);
    if (S.loadPromise) return S.loadPromise;

    S.loadPromise = (async () => {
      let mod = null, err = null;
      for (const url of SOURCES){
        try{
          mod = await import(url);
          if (mod && mod.WebGLRenderer) break;
          mod = null;
        }catch(e){ err = e; mod = null; }
      }
      if (!mod){
        S.failed = true;
        S.error = (err && err.message) || 'three.js 를 불러오지 못했어요';
        console.warn('[office3d] three.js 로드 실패', err);
        return false;
      }
      S.THREE = mod;
      try{
        build();
        S.ready = true;
        return true;
      }catch(e){
        S.failed = true;
        S.error = (e && e.message) || '3D 장면을 만들지 못했어요';
        console.warn('[office3d] 장면 생성 실패', e);
        return false;
      }
    })();
    return S.loadPromise;
  }

  function attach(hooks){
    S.hooks = hooks;
    S.canvas = hooks.canvas;
    S.labels = hooks.labels;
    if (S.canvas) bindInput();
  }

  /* =========================================================
     장면 만들기
     ========================================================= */
  function build(){
    const T = S.THREE;
    const renderer = new T.WebGLRenderer({ canvas: S.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.97;
    S.renderer = renderer;

    const scene = new T.Scene();
    S.scene = scene;

    const camera = new T.PerspectiveCamera(42, 1.7, 0.1, 500);
    S.camera = camera;
    S.cam.target = new T.Vector3(0, 0.7, 0.4);
    S.cam.goal = S.cam.target.clone();

    /* 조명 — 창가 햇살 + 실내 온기 */
    scene.add(new T.HemisphereLight(0xfff4e6, 0xd6d0e8, 0.55));
    scene.add(new T.AmbientLight(0xfff2e2, 0.16));
    const sun = new T.DirectionalLight(0xffeccd, 2.5);
    sun.position.set(15, 27, 14);
    sun.castShadow = true;
    const mobile = (navigator.maxTouchPoints || 0) > 0 && window.innerWidth < 820;
    sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048);
    sun.shadow.camera.left = -25; sun.shadow.camera.right = 25;
    sun.shadow.camera.top = 20; sun.shadow.camera.bottom = -20;
    sun.shadow.camera.near = 2; sun.shadow.camera.far = 90;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);

    const warm = new T.PointLight(0xffcf9a, 10, 26, 2);
    warm.position.set(-11, 8, -5);
    scene.add(warm);
    const cool = new T.PointLight(0xd6dcff, 7, 26, 2);
    cool.position.set(11, 8, 3);
    scene.add(cool);

    /* ---------- 재질·도우미 ---------- */
    const matCache = new Map();
    function mat(color, opts){
      const o = opts || {};
      const key = [color, o.rough, o.metal, o.emissive, o.ei, o.opacity].join('|');
      if (!o.unique && matCache.has(key)) return matCache.get(key);
      const m = new T.MeshStandardMaterial({
        color, roughness: o.rough == null ? 0.82 : o.rough, metalness: o.metal == null ? 0 : o.metal,
        emissive: o.emissive == null ? 0x000000 : o.emissive,
        emissiveIntensity: o.ei == null ? 1 : o.ei,
      });
      if (o.opacity != null){ m.transparent = true; m.opacity = o.opacity; }
      if (!o.unique) matCache.set(key, m);
      return m;
    }
    S.mat = mat;

    const root = new T.Group();
    scene.add(root);
    S.root = root;

    function addMesh(geo, material, x, y, z, parent){
      const m = new T.Mesh(geo, material);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      (parent || root).add(m);
      return m;
    }
    S.addMesh = addMesh;

    const box = (w, h, d, color, x, y, z, parent, opts) =>
      addMesh(new T.BoxGeometry(w, h, d), typeof color === 'number' || typeof color === 'string' ? mat(color, opts) : color, x, y, z, parent);
    const cyl = (rt, rb, h, color, x, y, z, parent, seg) =>
      addMesh(new T.CylinderGeometry(rt, rb, h, seg || 20), mat(color), x, y, z, parent);
    const ball = (r, color, x, y, z, parent, seg) =>
      addMesh(new T.SphereGeometry(r, seg || 16, (seg || 16) / 2), mat(color), x, y, z, parent);
    S.box = box; S.cyl = cyl; S.ball = ball;

    /* 둥근 판(바닥 타일·기단) — 위가 y, 아래로 depth */
    function slab(w, d, r, depth, color, x, y, z, parent, edgeColor, bevel){
      const bv = bevel !== false;
      const bt = bv ? 0.035 : 0;
      const sh = new T.Shape();
      const hw = w / 2, hd = d / 2, rr = Math.min(r, hw, hd);
      sh.moveTo(-hw + rr, -hd);
      sh.lineTo(hw - rr, -hd); sh.quadraticCurveTo(hw, -hd, hw, -hd + rr);
      sh.lineTo(hw, hd - rr);  sh.quadraticCurveTo(hw, hd, hw - rr, hd);
      sh.lineTo(-hw + rr, hd); sh.quadraticCurveTo(-hw, hd, -hw, hd - rr);
      sh.lineTo(-hw, -hd + rr); sh.quadraticCurveTo(-hw, -hd, -hw + rr, -hd);
      const geo = new T.ExtrudeGeometry(sh, { depth, bevelEnabled: bv, bevelSize: 0.035, bevelThickness: 0.035, bevelSegments: 1, curveSegments: 6 });
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, y - depth - bt, 0);
      const m = addMesh(geo, mat(color), x, 0, z, parent);
      if (edgeColor != null){
        const geo2 = new T.ExtrudeGeometry(sh, { depth: depth * 0.85, bevelEnabled: bv, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 1, curveSegments: 6 });
        geo2.rotateX(-Math.PI / 2);
        geo2.translate(0, y - 0.02 - depth * 0.85 - bt, 0);
        const rim = addMesh(geo2, mat(edgeColor), x, 0, z, parent);
        rim.scale.set(1.008, 1, 1.008);
      }
      return m;
    }
    S.slab = slab;

    /* =========================================================
       바닥 기단
       ========================================================= */
    slab(37.8, 21.4, 1.6, 0.8, C.slab, 0, 0, 0, root, C.slabEdge);
    /* 살짝 깔린 그림자 접지면 */
    const shadowCatcher = addMesh(new T.PlaneGeometry(60, 40), new T.ShadowMaterial({ opacity: 0.14 }), 0, 0.002, 0, root);
    shadowCatcher.receiveShadow = true;
    shadowCatcher.castShadow = false;

    /* =========================================================
       4개 구역 — 바닥 타일 + 낮은 칸막이 + 바닥 라벨
       ========================================================= */
    ROOMS.forEach(r => {
      const x1 = wx(r.x1), x2 = wx(r.x2), z1 = wz(r.y1), z2 = wz(r.y2);
      const cx = (x1 + x2) / 2, cz = (z1 + z2) / 2;
      const w = x2 - x1, d = z2 - z1;
      const g = new T.Group();
      root.add(g);

      slab(w - 0.1, d - 0.1, 0.55, 0.06, r.floor, cx, 0.02, cz, g, r.edge, false);
      r.center = { x: cx, z: cz, x1, x2, z1, z2 };
      r.group = g;

      /* 칸막이 벽 — 안쪽 두 면에는 출입구를 낸다 */
      const inner = { right: false, left: false, top: false, bottom: false };
      if (r.key === 'meeting'){ inner.right = true; inner.bottom = true; }
      if (r.key === 'desk'){ inner.left = true; inner.bottom = true; }
      if (r.key === 'lounge'){ inner.right = true; inner.top = true; }
      if (r.key === 'cafe'){ inner.left = true; inner.top = true; }

      const H = 0.95, TH = 0.17, BASE = 0.02;   // BASE = 구역 바닥 윗면
      const FH = 0.34;              // 카메라 쪽(남쪽) 칸막이는 낮은 턱으로
      const wallMat = mat(r.wall, { rough: 0.9 });
      const capMat = mat(0xfbf6ee, { rough: 0.7 });
      function wallX(z, xa, xb, door, h){
        const H2 = h || H;
        const parts = door ? [[xa, door - 1.6], [door + 1.6, xb]] : [[xa, xb]];
        parts.forEach(([a, b]) => {
          if (b - a < 0.15) return;
          addMesh(new T.BoxGeometry(b - a, H2, TH), wallMat, (a + b) / 2, H2 / 2 + BASE, z, g);
          addMesh(new T.BoxGeometry(b - a, 0.07, TH + 0.06), capMat, (a + b) / 2, H2 + BASE + 0.035, z, g);
        });
      }
      function wallZ(x, za, zb, door, h){
        const H2 = h || H;
        const parts = door ? [[za, door - 1.6], [door + 1.6, zb]] : [[za, zb]];
        parts.forEach(([a, b]) => {
          if (b - a < 0.15) return;
          addMesh(new T.BoxGeometry(TH, H2, b - a), wallMat, x, H2 / 2 + BASE, (a + b) / 2, g);
          addMesh(new T.BoxGeometry(TH + 0.06, 0.07, b - a), capMat, x, H2 + BASE + 0.035, (a + b) / 2, g);
        });
      }

      wallX(z1, x1, x2, inner.top ? cx : null);
      wallX(z2, x1, x2, inner.bottom ? cx : null, FH);
      wallZ(x1, z1, z2, inner.left ? cz : null);
      wallZ(x2, z1, z2, inner.right ? cz : null);

      /* 구역 바닥 라벨 — 앞쪽(카메라 쪽) 가장자리 */
      const label = new T.Mesh(new T.PlaneGeometry(6.2, 1.55), new T.MeshBasicMaterial({
        map: roomLabelTexture(r.name), transparent: true, depthWrite: false, opacity: 0.95,
      }));
      label.rotation.x = -Math.PI / 2;
      label.position.set(cx, 0.045, z2 - 1.5);
      label.renderOrder = 2;
      g.add(label);
    });

    buildMeeting(0);
    buildWorking(0);
    buildLounge(0);
    buildCafe(0);

    /* 초기 구도 */
    fitView(true);
  }

  /* ---------- 구역 바닥 글자 ---------- */
  function roomLabelTexture(text){
    const T = S.THREE;
    const c = document.createElement('canvas');
    c.width = 512; c.height = 128;
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    g.font = '800 68px "Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",system-ui,sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(92,78,108,0.96)';
    g.fillText(text, c.width / 2, c.height / 2 + 4);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  /* =========================================================
     가구 — 회의실
     ========================================================= */
  function buildMeeting(){
    const T = S.THREE, root = S.root;
    const x1 = wx(16), x2 = wx(256), z1 = wz(16), z2 = wz(196);
    const cx = (x1 + x2) / 2;

    /* 회의 테이블 — 두 줄 캐릭터 사이에 놓이도록 깊이 1.2 */
    const tz = -3.5, tw = 8.2, td = 1.25, th = 0.72;
    const g = new T.Group(); root.add(g);
    S.box(tw, 0.16, td, C.white, cx, th, tz, g);
    S.box(tw - 0.3, 0.06, td - 0.2, 0xf3ece1, cx, th + 0.11, tz, g);
    [[-tw / 2 + 0.45, -td / 2 + 0.3], [tw / 2 - 0.45, -td / 2 + 0.3], [-tw / 2 + 0.45, td / 2 - 0.3], [tw / 2 - 0.45, td / 2 - 0.3]].forEach(([dx, dz]) => {
      S.cyl(0.075, 0.075, th, C.woodDark, cx + dx, th / 2, tz + dz, g, 10);
    });
    /* 테이블 위 — 노트북·서류·머그 */
    S.box(1.0, 0.05, 0.7, C.paper, cx - 2.0, th + 0.16, tz, g);
    S.box(0.9, 0.03, 0.62, 0xf0ece2, cx - 0.4, th + 0.15, tz + 0.1, g);
    S.cyl(0.14, 0.12, 0.24, 0xffffff, cx + 1.7, th + 0.2, tz - 0.1, g, 14);
    S.cyl(0.14, 0.12, 0.24, 0xf4d9c4, cx + 2.6, th + 0.2, tz + 0.2, g, 14);
    S.ball(0.16, C.mint, cx + 0.9, th + 0.2, tz - 0.15, g, 12);

    /* 의자 — 두 줄 바깥쪽 */
    [-4.35, -2.65].forEach(z => {
      [-14.5, -10.2, -6.0].forEach(x => {
        const c = new T.Group(); root.add(c);
        c.position.set(x, 0, z);
        const face = z < tz ? 0 : Math.PI;
        c.rotation.y = face;
        S.cyl(0.38, 0.34, 0.1, C.lilac, 0, 0.44, 0, c, 16);
        S.box(0.66, 0.5, 0.1, 0xcfc9ea, 0, 0.68, -0.32, c);
        S.cyl(0.06, 0.06, 0.42, C.metal, 0, 0.21, 0, c, 8);
        S.cyl(0.26, 0.26, 0.05, C.metal, 0, 0.04, 0, c, 12);
      });
    });

    /* 화이트보드 + 마커 */
    const wb = new T.Group(); root.add(wb);
    wb.position.set(cx - 0.6, 0, z1 + 0.5);
    S.box(4.9, 2.25, 0.12, 0xe9e3d8, 0, 1.32, 0, wb);
    S.box(4.6, 2.0, 0.06, 0xffffff, 0, 1.32, 0.08, wb, { rough: 0.5 });
    S.box(1.5, 0.05, 0.05, 0xd9b4c4, -0.9, 1.7, 0.13, wb);
    S.box(1.1, 0.05, 0.05, 0xa9c8de, 0.2, 1.35, 0.13, wb);
    S.box(1.9, 0.05, 0.05, 0xc7d9a8, 0.55, 1.0, 0.13, wb);
    S.box(1.2, 0.07, 0.22, 0xdcd3c6, 0, 0.24, 0.12, wb);

    /* 화분 */
    plant(cx + 5.2, z1 + 0.9);
  }

  /* =========================================================
     가구 — 작업실
     ========================================================= */
  function buildWorking(){
    const T = S.THREE, root = S.root;
    const z1 = wz(16);

    /* 4개 책상 — 위아래 두 줄 캐릭터가 마주 앉는 짝 책상 */
    const dz = -3.1;
    [-1.5, 3.0, 7.5, 12.0].forEach((x, i) => {
      const g = new T.Group(); root.add(g);
      S.box(3.0, 0.13, 1.4, C.woodLight, x, 0.76, dz, g);
      S.box(2.86, 0.03, 1.26, 0xf7ead7, x, 0.835, dz, g);
      [[-1.3, -0.55], [1.3, -0.55], [-1.3, 0.55], [1.3, 0.55]].forEach(([dx, ddz]) => {
        S.box(0.11, 0.76, 0.11, C.woodDark, x + dx, 0.38, dz + ddz, g);
      });
      /* 모니터 두 대(마주 보게) */
      [1, -1].forEach(side => {
        const mx = x, mz = dz + side * 0.28;
        S.box(0.5, 0.06, 0.34, 0x8f97a6, mx, 0.86, mz, g, { metal: 0.4, rough: 0.5 });
        S.box(0.09, 0.34, 0.09, 0x8f97a6, mx, 1.02, mz, g, { metal: 0.4, rough: 0.5 });
        const scr = S.box(1.55, 0.95, 0.09, 0x4c5364, mx, 1.62, mz, g, { unique: true, rough: 0.5 });
        scr.rotation.x = -side * 0.07;
        const glow = S.box(1.4, 0.82, 0.03, 0xb9dcff, mx, 1.62, mz + side * 0.06, g, { unique: true, rough: 0.3, emissive: 0x7db4e8, ei: 0.85 });
        glow.rotation.x = -side * 0.07;
      });
      /* 키보드·컵 */
      S.box(0.62, 0.05, 0.24, 0xdfe3ea, x, 0.86, dz + 0.62, g);
      S.cyl(0.09, 0.08, 0.16, 0xffffff, x + 0.9, 0.9, dz + 0.5, g, 12);
      /* 서류 트레이 */
      S.box(0.5, 0.12, 0.36, 0xf6efe2, x - 1.05, 0.9, dz - 0.42, g);
    });

    /* 벽면 선반 + 책 */
    const shelf = new T.Group(); root.add(shelf);
    shelf.position.set(15.6, 0, z1 + 1.6);
    S.box(0.4, 2.1, 3.4, 0xe3d9c9, 0, 1.15, 0, shelf);
    [0.8, 1.5, 2.1].forEach((y, i) => {
      S.box(0.5, 0.06, 3.2, 0xd6c9b5, 0.05, y, 0, shelf);
      for (let k = 0; k < 4; k++){
        const col = [0xe4a9a1, 0xa9c6de, 0xc7d9a8, 0xe8d5a3][(k + i) % 4];
        S.box(0.36, 0.26, 0.16, col, 0.05, y + 0.16, -1.2 + k * 0.32, shelf);
      }
    });

    plant(15.7, 6.4);
    plant(-3.4, z1 + 0.8);
  }

  /* =========================================================
     가구 — 라운지
     ========================================================= */
  function buildLounge(){
    const T = S.THREE, root = S.root;
    const x1 = wx(16), x2 = wx(356), z1 = wz(208), z2 = wz(384);
    const cx = (x1 + x2) / 2;

    /* 러그 */
    const rug = new T.Mesh(new T.CircleGeometry(5.6, 40), S.mat(0xf7e2ec, { rough: 1 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(cx, 0.04, 5.2);
    rug.receiveShadow = true;
    root.add(rug);

    /* 긴 소파 — 아래쪽 벽을 따라 */
    const sofaZ = 8.15, sofaW = 10.6, sofaX = cx - 0.6;
    const sofa = new T.Group(); root.add(sofa);
    S.box(sofaW, 0.34, 1.5, 0xe9b8c9, sofaX, 0.42, sofaZ, sofa);          // 시트
    S.box(sofaW, 0.85, 0.36, 0xf3c8d7, sofaX, 0.86, sofaZ + 0.62, sofa);  // 등받이
    S.box(0.34, 0.62, 1.5, 0xf3c8d7, sofaX - sofaW / 2 + 0.17, 0.72, sofaZ, sofa);  // 팔걸이
    S.box(0.34, 0.62, 1.5, 0xf3c8d7, sofaX + sofaW / 2 - 0.17, 0.72, sofaZ, sofa);
    [-3.1, -1.0, 1.0, 3.1].forEach(dx => S.box(2.0, 0.14, 1.3, 0xf7d8e3, sofaX + dx, 0.62, sofaZ - 0.02, sofa));
    [-2.6, 2.6].forEach(dx => S.box(0.5, 0.34, 0.5, 0xfbe6ee, sofaX + dx, 0.9, sofaZ + 0.45, sofa));
    [[-sofaW / 2 + 0.3, -0.55], [sofaW / 2 - 0.3, -0.55], [-sofaW / 2 + 0.3, 0.55], [sofaW / 2 - 0.3, 0.55]].forEach(([dx, dz]) =>
      S.cyl(0.07, 0.06, 0.26, C.woodDark, sofaX + dx, 0.13, sofaZ + dz, sofa, 8));

    /* 커피 테이블 */
    const tab = new T.Group(); root.add(tab);
    tab.position.set(cx - 0.4, 0, 3.05);
    S.cyl(1.15, 1.15, 0.12, C.woodLight, 0, 0.46, 0, tab, 28);
    S.cyl(0.16, 0.2, 0.44, C.woodDark, 0, 0.24, 0, tab, 12);
    S.cyl(0.6, 0.6, 0.04, C.woodDark, 0, 0.02, 0, tab, 20);
    S.box(0.34, 0.05, 0.24, 0xe2a8b8, -0.24, 0.55, 0.1, tab);
    S.cyl(0.11, 0.09, 0.16, 0xffffff, 0.34, 0.59, -0.05, tab, 12);
    S.cyl(0.11, 0.09, 0.16, 0xf6e0c8, 0.05, 0.59, 0.42, tab, 12);

    /* 화분·조명 */
    plant(x1 + 1.0, z2 - 1.0);
    plant(x2 - 1.2, z1 + 1.1);
    floorLamp(cx + 4.6, 2.2);
    floorLamp(x1 + 1.2, 2.0);
  }

  /* =========================================================
     가구 — 카페
     ========================================================= */
  function buildCafe(){
    const T = S.THREE, root = S.root;
    const x1 = wx(368), z1 = wz(208);

    /* 카운터 + 에스프레소 머신 */
    const counter = new T.Group(); root.add(counter);
    const cz = z1 + 1.15, cwid = 7.4;
    S.box(cwid, 1.02, 1.15, 0xe5d6bd, x1 + 4.5, 0.51, cz, counter);
    S.box(cwid + 0.16, 0.12, 1.3, 0xf3e8d6, x1 + 4.5, 1.09, cz, counter);
    S.box(cwid - 0.5, 0.5, 0.06, 0xd8c6a8, x1 + 4.5, 0.62, cz - 0.6, counter);
    /* 머신 */
    const em = new T.Group(); counter.add(em);
    em.position.set(x1 + 2.5, 1.16, cz - 0.05);
    S.box(1.25, 0.72, 0.85, 0xcfd3da, 0, 0.36, 0, em, { metal: 0.5, rough: 0.35 });
    S.box(1.05, 0.14, 0.7, 0xb9bfc8, 0, 0.78, 0, em, { metal: 0.5, rough: 0.3 });
    S.cyl(0.1, 0.1, 0.12, 0x8f959f, -0.3, 0.06, 0.47, em, 12);
    S.cyl(0.1, 0.1, 0.12, 0x8f959f, 0.32, 0.06, 0.47, em, 12);
    S.box(0.22, 0.1, 0.04, 0xffe0a8, 0, 0.58, 0.44, em, { emissive: 0xffcf6a, ei: 0.8 });
    /* 컵·머그 */
    for (let i = 0; i < 5; i++){
      S.cyl(0.1, 0.085, 0.17, 0xffffff, x1 + 5.2 + i * 0.34, 1.24, cz - 0.18, counter, 12);
    }
    S.cyl(0.24, 0.2, 0.34, 0xf2e3cd, x1 + 6.9, 1.28, cz + 0.1, counter, 16);

    /* 벽 선반 + 컵 */
    const shelf = new T.Group(); root.add(shelf);
    shelf.position.set(x1 + 4.2, 0, z1 + 0.35);
    S.box(5.4, 0.08, 0.5, 0xe8dcc4, 0, 1.85, 0, shelf);
    S.box(5.4, 0.08, 0.5, 0xe8dcc4, 0, 2.35, 0, shelf);
    for (let i = 0; i < 7; i++){
      S.cyl(0.1, 0.09, 0.14, i % 2 ? 0xffffff : 0xf6e2cf, -2.3 + i * 0.72, 1.96, 0, shelf, 10);
      S.cyl(0.1, 0.09, 0.14, i % 2 ? 0xf6e2cf : 0xffffff, -2.0 + i * 0.72, 2.46, 0, shelf, 10);
    }

    /* 원형 카페 테이블 두 개 + 스툴 */
    [[6.8, 5.75], [11.4, 5.75]].forEach(([x, z]) => {
      const g = new T.Group(); root.add(g);
      g.position.set(x, 0, z);
      S.cyl(0.92, 0.92, 0.1, C.woodLight, 0, 0.7, 0, g, 26);
      S.cyl(0.1, 0.13, 0.7, C.woodDark, 0, 0.35, 0, g, 10);
      S.cyl(0.5, 0.5, 0.05, C.woodDark, 0, 0.02, 0, g, 18);
      S.cyl(0.09, 0.08, 0.14, 0xffffff, -0.24, 0.82, 0.08, g, 12);
      S.cyl(0.09, 0.08, 0.14, 0xf4d8c0, 0.26, 0.82, -0.1, g, 12);
      S.cyl(0.26, 0.24, 0.04, 0xe6d4b8, 0, 0.76, 0.38, g, 14);
    });
    [[x1 + 8.4, 2.7], [x1 + 9.4, 2.7]].forEach(([x, z]) => {
      const g = new T.Group(); root.add(g);
      g.position.set(x, 0, z);
      S.cyl(0.3, 0.28, 0.1, 0xf2c6a0, 0, 0.55, 0, g, 16);
      S.cyl(0.07, 0.07, 0.55, C.metal, 0, 0.27, 0, g, 8);
      S.cyl(0.24, 0.24, 0.04, C.metal, 0, 0.02, 0, g, 14);
    });

    plant(x1 + 1.0, wz(384) - 0.9);
    plant(x1 + 12.6, z1 + 1.0);
    floorLamp(x1 + 12.2, 7.6);
  }

  /* ---------- 공통 소품 ---------- */
  function plant(x, z, scale){
    const T = S.THREE, root = S.root;
    const s = scale || 1;
    const g = new T.Group();
    g.position.set(x, 0.03, z);
    g.scale.setScalar(s);
    root.add(g);
    S.cyl(0.34, 0.26, 0.5, C.pot, 0, 0.25, 0, g, 14);
    S.cyl(0.32, 0.32, 0.06, 0xe8c9ae, 0, 0.52, 0, g, 14);
    S.cyl(0.05, 0.05, 0.7, 0xb7d7b9, 0, 0.85, 0, g, 6);
    S.ball(0.42, C.leaf, 0, 1.22, 0, g, 12);
    S.ball(0.3, 0xb4dbb9, -0.32, 1.0, 0.12, g, 12);
    S.ball(0.27, 0x8fc499, 0.3, 1.02, -0.14, g, 12);
    S.ball(0.24, 0xa9d5ae, 0.05, 1.5, 0.08, g, 12);
    return g;
  }

  function floorLamp(x, z){
    const T = S.THREE, root = S.root;
    const g = new T.Group(); g.position.set(x, 0.03, z); root.add(g);
    S.cyl(0.28, 0.32, 0.06, C.metal, 0, 0.03, 0, g, 16);
    S.cyl(0.05, 0.05, 2.0, C.metal, 0, 1.0, 0, g, 8);
    const shade = S.cyl(0.55, 0.42, 0.5, 0xffe6c2, 0, 2.05, 0, g, 20);
    shade.material = S.mat(0xffe6c2, { unique: true, emissive: 0xffcf94, ei: 0.7, rough: 0.6 });
    const bulb = new T.PointLight(0xffd39b, 9, 8, 2);
    bulb.position.set(0, 1.95, 0);
    g.add(bulb);
    return g;
  }

  /* =========================================================
     캐릭터
     ========================================================= */
  const FIG_SCALE = 1.42;
  let GEO = null;
  function geos(){
    if (GEO) return GEO;
    const T = S.THREE;
    GEO = {
      body: new T.CapsuleGeometry(0.26, 0.3, 5, 14),
      head: new T.SphereGeometry(0.33, 22, 16),
      cap: new T.SphereGeometry(0.345, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.5),
      eye: new T.SphereGeometry(0.048, 10, 8),
      arm: new T.CapsuleGeometry(0.08, 0.16, 3, 8),
      ring: new T.TorusGeometry(0.5, 0.035, 8, 28),
      bubble: new T.SphereGeometry(0.1, 8, 6),
    };
    return GEO;
  }

  function makeFigure(n){
    const T = S.THREE, G = geos();
    const m = n.m || {};
    const g = new T.Group();
    const color = new T.Color(m.color || '#e5dcec');
    const bodyMat = new T.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0 });
    const skin = new T.MeshStandardMaterial({ color: 0xfde7d4, roughness: 0.85 });
    const eyeMat = new T.MeshStandardMaterial({ color: 0x3f3a4a, roughness: 0.4 });

    const body = new T.Mesh(G.body, bodyMat);
    body.position.y = 0.44;
    body.castShadow = true;
    g.add(body);

    const head = new T.Mesh(G.head, skin);
    head.position.y = 1.0;
    head.castShadow = true;
    g.add(head);

    const cap = new T.Mesh(G.cap, bodyMat);
    cap.position.y = 1.02;
    cap.rotation.z = 0.1;
    cap.castShadow = true;
    g.add(cap);

    [-1, 1].forEach(s => {
      const e = new T.Mesh(G.eye, eyeMat);
      e.position.set(0.11 * s, 1.0, 0.29);
      g.add(e);
      const arm = new T.Mesh(G.arm, bodyMat);
      arm.position.set(0.28 * s, 0.6, 0);
      arm.rotation.z = 0.16 * s;
      arm.castShadow = true;
      g.add(arm);
    });

    const ring = new T.Mesh(G.ring, new T.MeshStandardMaterial({ color: 0x8f63c9, emissive: 0x8f63c9, emissiveIntensity: 0.7, roughness: 0.5 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.035;
    ring.visible = false;
    g.add(ring);

    S.root.add(g);
    const fig = {
      id: n.id, n, g, ring, body, head, cap, bodyMat, skin,
      yaw: 0, py: 0, pz: 0, phase: Math.random() * 6.28, placed: false, away: false, selected: false,
    };
    g.scale.setScalar(FIG_SCALE);
    setFigureLook(fig);
    return fig;
  }

  function setFigureLook(fig){
    const T = S.THREE;
    const m = (fig.n && fig.n.m) || {};
    const color = new T.Color(m.color || '#e5dcec');
    fig.bodyMat.color.copy(color);
    fig.cap.material = fig.bodyMat;
    fig.away = !!(fig.n && fig.n.g && fig.n.g.classList && fig.n.g.classList.contains('away'));
    const op = fig.away ? 0.55 : 1;
    fig.bodyMat.transparent = fig.away;
    fig.bodyMat.opacity = op;
    fig.skin.transparent = fig.away;
    fig.skin.opacity = op;
    fig.selected = !!(S.hooks && S.hooks.selectedId && S.hooks.selectedId() === fig.id);
    fig.ring.visible = fig.selected;
  }

  /* ---------------------------------------------------------
     동기화 — 2D 노드(mapLayer.nodes)와 3D 피규어·라벨 맞추기
     --------------------------------------------------------- */
  function sync(){
    if (!S.ready) return;
    const nodes = (S.hooks && S.hooks.nodes) || new Map();
    const seen = new Set();
    nodes.forEach(n => {
      if (!n || !n.m) return;
      seen.add(n.id);
      let fig = S.figures.get(n.id);
      if (!fig){
        fig = makeFigure(n);
        S.figures.set(n.id, fig);
        if (!fig.placed){
          fig.g.position.set(wx(n.x || 360), 0, wz(n.y || 200));
          fig.px = fig.g.position.x; fig.pz = fig.g.position.z;
          fig.placed = true;
        }
      }
      fig.n = n;
      setFigureLook(fig);
    });
    Array.from(S.figures.keys()).forEach(id => {
      if (seen.has(id)) return;
      const fig = S.figures.get(id);
      if (fig) S.root.remove(fig.g);
      S.figures.delete(id);
    });
    refreshLabels(true);
  }

  /* ---------- 라벨(이름·말풍선·이모지) ---------- */
  function refreshLabels(force){
    if (!S.ready || !S.labels) return;
    const nodes = (S.hooks && S.hooks.nodes) || new Map();
    const st = (S.hooks && S.hooks.settings && S.hooks.settings()) || {};
    const bubbleOf = S.hooks && S.hooks.bubbleOf;
    const shortNameOf = S.hooks && S.hooks.shortName;
    const mode = st.bubbleMode || 'always';
    const unit = clamp(Number(st.bubble) || 1, 0.8, 1.5);
    const fsUnit = clamp((Number(st.font) || 15) / 15, 0.8, 1.34);
    const roomSeen = new Map();

    nodes.forEach(n => {
      if (!n || !n.m) return;
      let el = S.labels.querySelector(`[data-m3="${cssEsc(n.id)}"]`);
      if (!el){
        el = document.createElement('div');
        el.className = 'm3';
        el.setAttribute('data-m3', n.id);
        el.innerHTML = '<div class="m3-bubble"><span></span><em class="m3-usage"></em></div><em class="m3-u2"></em><button type="button" class="m3-name"></button>';
        const btn = el.querySelector('.m3-name');
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (S.hooks && S.hooks.onSelect) S.hooks.onSelect(n.id);
        });
        S.labels.appendChild(el);
        force = true;
      }
      const room = n.room || (S.hooks && S.hooks.roomOf ? S.hooks.roomOf(n.m) : 'lounge');
      const seen = roomSeen.get(room) || 0;
      roomSeen.set(room, seen + 1);
      el.style.setProperty('--m3-st', (seen % 3 === 0 ? 0 : seen % 3 === 1 ? 26 : 52) + 'px');
      const nameEl = el.querySelector('.m3-name');
      const rawName = shortNameOf ? shortNameOf(n.m) : (n.m.name || '이름없음');
      const label = `${n.m.emoji ? n.m.emoji + ' ' : ''}${rawName}`;
      if (nameEl.textContent !== label) nameEl.textContent = label;

      const info = bubbleOf ? bubbleOf(n.m, room) : { text: '', rest: false };
      const sel = !!(S.hooks && S.hooks.selectedId && S.hooks.selectedId() === n.id);
      const fresh = !!(S.hooks && S.hooks.fresh && S.hooks.fresh(n.m));
      /* 사람이 많은 구역은 이름표만 — 말풍선은 선택했거나 최근에 말한 비서만 */
      const crowded = (n.roomCount || 0) > 4;
      const show = (mode === 'always' && (!crowded || sel || fresh)) || (mode === 'work' && (room === 'desk' || room === 'meeting') && (!crowded || sel || fresh));
      const bubbleEl = el.querySelector('.m3-bubble');
      const spanEl = bubbleEl.querySelector('span');
      const text = show ? String(info.text || '') : '';
      if (spanEl.textContent !== text) spanEl.textContent = text;
      /* 남은 사용량 — 말풍선 두 번째 줄 🔋 배지 */
      const usageEl = bubbleEl.querySelector('.m3-usage');
      const badge = info.usage || null;
      const inBubble = !!(badge && show && text);
      if (usageEl){
        usageEl.textContent = inBubble ? badge.short : '';
        usageEl.setAttribute('class', `m3-usage${inBubble ? ' u-' + badge.level : ' is-off'}`);
      }
      /* 말풍선이 안 나오는(사람 많은 구역 등) 캐릭터는 이름표 아래 작은 🔋 칩으로 */
      const underEl = el.querySelector('.m3-u2');
      if (underEl){
        const under = !!(badge && !inBubble);
        underEl.textContent = under ? badge.short : '';
        underEl.setAttribute('class', `m3-u2${under ? ' u-' + badge.level : ' is-off'}`);
      }
      bubbleEl.classList.toggle('is-off', !text);
      bubbleEl.classList.toggle('b-rest', !!info.rest);
      bubbleEl.classList.toggle('b-meeting', room === 'meeting');
      bubbleEl.classList.toggle('b-wait', room === 'lounge');
      bubbleEl.classList.toggle('b-work', room === 'desk');
      el.classList.toggle('is-selected', !!(S.hooks && S.hooks.selectedId && S.hooks.selectedId() === n.id));
      el.classList.toggle('is-crowded', crowded);
      /* 좁은 화면(폰·폴더블 커버)에서는 이름표·말풍선을 조금 줄여 겹침을 덜어 준다 */
      const vw = S.w || 640;
      const lbl = Math.min(1, Math.max(0.74, vw / 660));
      el.style.setProperty('--m3-fs', (12 * fsUnit * lbl).toFixed(2) + 'px');
      el.style.setProperty('--m3-bfs', (Math.min(15, Math.max(10.5, 11 * fsUnit)) * unit * lbl).toFixed(2) + 'px');
      el.style.setProperty('--m3-bw', Math.round(104 * unit * (n.roomCount > 5 ? 0.88 : 1) * Math.max(0.8, lbl)) + 'px');
    });
    /* 사라진 멤버 라벨 제거 */
    Array.from(S.labels.querySelectorAll('.m3')).forEach(el => {
      if (!nodes.has(el.getAttribute('data-m3'))) el.remove();
    });
  }

  function cssEsc(s){
    return String(s).replace(/["\\]/g, '\\$&');
  }

  /* ---------- 매 프레임 ---------- */
  function frame(t){
    if (!S.active){ S.raf = 0; return; }
    S.raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.0001, (t - (S.lastT || t)) / 1000));
    S.lastT = t;
    S.clock += dt;

    const cam = S.cam;
    cam.th = lerp(cam.th, cam.tth, 0.14);
    cam.ph = lerp(cam.ph, cam.tph, 0.14);
    cam.r = lerp(cam.r, cam.tr, 0.14);
    if (cam.goal) cam.target.lerp(cam.goal, 0.12);   // 미니맵에서 고른 구역·멤버로 부드럽게 이동
    placeCamera();

    updateFigures(dt);

    if (S.clock - S.labelAt > 1.2){ S.labelAt = S.clock; refreshLabels(false); }
    positionLabels();

    S.renderer.render(S.scene, S.camera);
  }

  function placeCamera(){
    const cam = S.cam, c = S.camera;
    const r = cam.r, ph = cam.ph, th = cam.th;
    c.position.set(
      cam.target.x + r * Math.sin(ph) * Math.sin(th),
      cam.target.y + r * Math.cos(ph),
      cam.target.z + r * Math.sin(ph) * Math.cos(th)
    );
    c.lookAt(cam.target);
  }

  function updateFigures(dt){
    const T = S.THREE;
    S.figures.forEach(fig => {
      const n = fig.n;
      if (!n) return;
      const x = wx(n.x || 0), z = wz(n.y || 0);
      const dx = x - fig.g.position.x, dz = z - fig.g.position.z;
      const dist = Math.hypot(dx, dz);
      fig.g.position.x = x;
      fig.g.position.z = z;

      /* 걷는 방향으로 돌기 */
      const speed = dt > 0 ? dist / dt : 0;
      if (dist > 0.004 && speed > 0.4){
        const want = Math.atan2(dx, dz);
        let diff = want - fig.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        fig.yaw += diff * Math.min(1, dt * 9);
        fig.g.rotation.y = fig.yaw;
      }

      /* 걷기 흔들림 · 숨쉬기 */
      const walking = dist > 0.004;
      fig.phase += dt * (walking ? 11 : 2.1);
      const hop = walking ? Math.abs(Math.sin(fig.phase)) * 0.055 : 0;
      fig.g.position.y = hop;
      const breathe = 1 + Math.sin(fig.phase) * (walking ? 0.012 : 0.017);
      fig.g.scale.set(FIG_SCALE, breathe * FIG_SCALE, FIG_SCALE);
      fig.head.position.y = 1.0 + (walking ? Math.sin(fig.phase * 2) * 0.015 : 0);

      if (fig.selected) fig.ring.rotation.z += dt * 1.2;
    });
  }

  function positionLabels(){
    if (!S.labels) return;
    const cam = S.camera;
    const W = S.w, H = S.h;
    const v = new S.THREE.Vector3();
    const vh = new S.THREE.Vector3();
    S.figures.forEach(fig => {
      const el = S.labels.querySelector(`[data-m3="${cssEsc(fig.id)}"]`);
      if (!el) return;
      const p = fig.g.position;
      v.set(p.x, 0.12, p.z).project(cam);
      if (v.z > 1 || v.x < -1.35 || v.x > 1.35 || v.y < -1.35 || v.y > 1.35){
        el.style.display = 'none';
        return;
      }
      el.style.display = '';
      const x = (v.x * 0.5 + 0.5) * W;
      const y = (-v.y * 0.5 + 0.5) * H;
      el.style.zIndex = String(Math.round((1 - v.z) * 1000));
      /* 머리 위 높이 — 말풍선을 캐릭터 머리 위로 */
      vh.set(p.x, 2.0, p.z).project(cam);
      const hy = (-vh.y * 0.5 + 0.5) * H;
      el.style.setProperty('--m3-bb', Math.max(20, y - hy + 14).toFixed(1) + 'px');
      /* 멀수록 이름표를 작게 — 사람이 많은 구역에서 겹침이 줄어든다 */
      const dist = cam.position.distanceTo(p);
      const k = clamp(1.16 - (dist - 24) * 0.018, 0.68, 1.08);
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${k.toFixed(3)})`;
    });
  }

  /* =========================================================
     카메라 조작 — 드래그 회전, 휠/핀치 줌, 시점 리셋
     ========================================================= */
  function bindInput(){
    const el = S.canvas;
    if (!el || el._bound) return;
    el._bound = true;

    const down = (e) => {
      if (e.button != null && e.button !== 0 && e.pointerType === 'mouse') return;
      S.cam.user = true;
      S.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      el.classList.add('is-drag');
      try{ el.setPointerCapture(e.pointerId); }catch(err){}
    };
    const move = (e) => {
      if (!S.drag || S.drag.id !== e.pointerId) return;
      const dx = e.clientX - S.drag.x, dy = e.clientY - S.drag.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.5) return;
      S.drag.x = e.clientX; S.drag.y = e.clientY;
      S.cam.tth -= dx * 0.0075;
      S.cam.tph = clamp(S.cam.tph - dy * 0.0055, 0.16, 1.34);
      S.cam.th = S.cam.tth; S.cam.ph = S.cam.tph;
    };
    const up = (e) => {
      if (S.drag && S.drag.id === e.pointerId){ S.drag = null; el.classList.remove('is-drag'); }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', up);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      S.cam.user = true;
      S.cam.tr = clamp(S.cam.tr * Math.exp(e.deltaY * 0.0011), 7, 58);
    }, { passive: false });

    /* 두 손가락 확대 */
    el.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      S.cam.user = true;
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (S.pinch){
        const k = S.pinch / d;
        S.cam.tr = clamp(S.cam.tr * k, 7, 58);
      }
      S.pinch = d;
      S.drag = null;
    }, { passive: false });
    el.addEventListener('touchend', () => { S.pinch = null; }, { passive: true });
  }

  function fitView(reset){
    if (!S.ready) return;
    const T = S.THREE;
    const cam = S.cam;
    if (!cam.target) cam.target = new T.Vector3(0, 0.7, 0.4);
    const corners = [];
    [-18.6, 18.6].forEach(x => [-10.3, 10.3].forEach(z => [0, 1.3].forEach(y => corners.push(new T.Vector3(x, y, z)))));
    let r = 30;
    const c = S.camera;
    for (let i = 0; i < 4; i++){
      c.position.set(
        cam.target.x + r * Math.sin(cam.ph) * Math.sin(cam.th),
        cam.target.y + r * Math.cos(cam.ph),
        cam.target.z + r * Math.sin(cam.ph) * Math.cos(cam.th)
      );
      c.lookAt(cam.target);
      c.updateMatrixWorld(true);
      let worst = 0;
      const p = new T.Vector3();
      corners.forEach(corner => {
        p.copy(corner).project(c);
        worst = Math.max(worst, Math.abs(p.x), Math.abs(p.y));
      });
      if (worst <= 0.0001) break;
      r *= clamp(worst / 0.88, 0.55, 1.9);
    }
    cam.tr = clamp(r, 12, 58);
    if (reset || !cam.user){ cam.r = cam.tr; cam.th = cam.tth; cam.ph = cam.tph; }
  }

  function resetView(){
    const cam = S.cam;
    cam.user = false;
    cam.tth = 0; cam.tph = 0.62;
    if (cam.goal) cam.goal.set(0, 0.7, 0.4);
    if (cam.goal && cam.target) cam.target.copy(cam.goal);
    fitView(true);
  }

  /* =========================================================
     미니맵 연동 — SVG 좌표(720x400)로 구역·멤버를 가리킨다
     ========================================================= */
  function focusPoint(sx, sy, radius){
    if (!S.ready) return false;
    const T = S.THREE, cam = S.cam;
    if (!cam.goal) cam.goal = (cam.target || new T.Vector3(0, 0.7, 0.4)).clone();
    const x = Number(sx), y = Number(sy);
    if (!isFinite(x) || !isFinite(y)) return false;
    cam.goal.set(wx(x), 0.85, wz(y));
    cam.user = true;                       // 크기가 바뀌어도 내가 잡은 시점을 유지
    cam.tr = clamp(Number(radius) || 12, 6.5, 30);
    cam.tph = clamp(cam.tph, 0.3, 1.05);   // 너무 납작/수직인 시점은 살짝 펴 준다
    if (!S.active) setActive(true);
    return true;
  }

  function focusRoom(key){
    const r = ROOMS.find(x => x.key === key);
    if (!r) return false;
    const R = { meeting: 14.5, desk: 18, lounge: 17, cafe: 17 }[key] || 16;
    return focusPoint((r.x1 + r.x2) / 2, (r.y1 + r.y2) / 2, R);
  }

  /* =========================================================
     크기·활성 상태
     ========================================================= */
  function resize(){
    if (!S.ready) return;
    const el = S.canvas && S.canvas.parentElement;
    const w = Math.max(1, (el ? el.clientWidth : 1)), h = Math.max(1, (el ? el.clientHeight : 1));
    S.w = w; S.h = h;
    S.renderer.setSize(w, h, false);
    S.camera.aspect = w / h;
    S.camera.updateProjectionMatrix();
    if (!S.cam.user) fitView(false);
  }

  function setActive(on){
    if (on && !S.ready) return;
    S.active = !!on;
    if (on){
      if (S.canvas) S.canvas.style.display = 'block';
      resize();
      if (!S.raf){ S.lastT = 0; S.raf = requestAnimationFrame(frame); }
    } else {
      if (S.raf){ cancelAnimationFrame(S.raf); S.raf = 0; }
      if (S.labels) S.labels.style.display = 'none';
    }
    if (S.labels) S.labels.style.display = on ? '' : 'none';
  }

  function refresh(){
    refreshLabels(true);
    if (S.active) positionLabels();
  }

  window.Office3D = {
    supported, load, attach, sync, resize, refresh, setActive, resetView, fitView,
    focusPoint, focusRoom,
    isReady: () => S.ready,
    isFailed: () => S.failed,
    lastError: () => S.error,
    scene: () => S.scene,
  };
})();
