/*
 * Landing-page hero: a 3D "mission control" scene rendered with Three.js.
 *
 * Scrolling neon grid, a ringed wireframe planet on the horizon, starfield, rockets launching
 * from pads on the grid with exhaust plumes, airliners crossing with contrails and nav lights,
 * orbiting satellites and the occasional shooting star. Telemetry from the active rocket feeds
 * the HUD in the corner.
 *
 * Progressive enhancement: if WebGL or this module fails, the hero keeps its CSS gradient.
 * Respects prefers-reduced-motion (renders one still frame) and pauses when off-screen.
 */
import * as THREE from 'three';

const hero = document.querySelector('.hero');
const canvas = document.getElementById('hero-canvas');

if (hero && canvas) {
    try {
        init();
    } catch (err) {
        console.warn('3D hero disabled:', err);
    }
}

function init() {
    // Write colours straight through (no linear/sRGB conversion) so the hex values below are
    // exactly what lands on screen, for both the custom shaders and the standard materials.
    THREE.ColorManagement.enabled = false;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const small = window.matchMedia('(max-width: 820px)').matches;

    const C = {
        space: 0x040916,
        skyTop: 0x02050d,
        horizon: 0x1a4c9c,
        gridBase: 0x050c1d,
        gridHaze: 0x0f2c5e,
        gridLine: 0x2f7dff,
        gridMajor: 0x8fd0ff,
        cyan: 0x6fd3ff,
        gold: 0xe0a64a,
        flame: 0xffa040,
    };

    const DRIFT = 6; // world units / second the ground scrolls toward the camera
    const rand = (a, b) => a + Math.random() * (b - a);

    // ---------------------------------------------------------------- renderer / camera
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75));
    renderer.setClearColor(C.space, 1);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 4000);
    const camBase = new THREE.Vector3(0, 11, 36);
    const lookBase = new THREE.Vector3(14, 38, -100);

    scene.add(new THREE.HemisphereLight(0xa8ccff, 0x0a1430, 1.6));
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.position.set(-80, 120, 60);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0x4d9dff, 1.4);
    rim.position.set(60, 20, -120);
    scene.add(rim);

    const glowTex = makeGlowTexture();

    // ================================================================ classes (closures over scene state)

    function Particles(max) {
        this.max = max;
        this.cursor = 0;
        this.pos = new Float32Array(max * 3);
        this.vel = new Float32Array(max * 3);
        this.col = new Float32Array(max * 3);
        this.size = new Float32Array(max);
        this.alpha = new Float32Array(max);
        this.age = new Float32Array(max);
        this.life = new Float32Array(max);
        this.grow = new Float32Array(max);
        this.a0 = new Float32Array(max);
        this.drag = new Float32Array(max);

        const geo = new THREE.BufferGeometry();
        this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
        this.aCol = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
        this.aSize = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
        this.aAlpha = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', this.aPos);
        geo.setAttribute('aColor', this.aCol);
        geo.setAttribute('aSize', this.aSize);
        geo.setAttribute('aAlpha', this.aAlpha);

        this.mat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: { uScale: { value: 500 } },
            vertexShader: /* glsl */ `
                attribute vec3 aColor;
                attribute float aSize;
                attribute float aAlpha;
                uniform float uScale;
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    vec4 mv = modelViewMatrix * vec4(position, 1.0);
                    gl_Position = projectionMatrix * mv;
                    gl_PointSize = min(aSize * uScale / max(-mv.z, 0.1), 256.0);
                    vColor = aColor;
                    vAlpha = aAlpha;
                }`,
            fragmentShader: /* glsl */ `
                varying vec3 vColor;
                varying float vAlpha;
                void main() {
                    float d = length(gl_PointCoord - 0.5);
                    float a = smoothstep(0.5, 0.0, d);
                    gl_FragColor = vec4(vColor, a * a * vAlpha);
                }`,
        });
        this.points = new THREE.Points(geo, this.mat);
        this.points.frustumCulled = false;
        this.points.renderOrder = 2;
    }
    Particles.prototype.setScale = function (s) {
        this.mat.uniforms.uScale.value = s;
    };
    Particles.prototype.emit = function (p, v, color, size, grow, life, alpha, drag) {
        const i = this.cursor;
        this.cursor = (i + 1) % this.max;
        const j = i * 3;
        this.pos[j] = p.x; this.pos[j + 1] = p.y; this.pos[j + 2] = p.z;
        this.vel[j] = v.x; this.vel[j + 1] = v.y; this.vel[j + 2] = v.z;
        this.col[j] = color[0]; this.col[j + 1] = color[1]; this.col[j + 2] = color[2];
        this.size[i] = size;
        this.grow[i] = grow;
        this.life[i] = life;
        this.age[i] = 0;
        this.a0[i] = alpha;
        this.alpha[i] = 0;
        this.drag[i] = drag || 0;
    };
    Particles.prototype.update = function (dt, drift) {
        for (let i = 0; i < this.max; i++) {
            const life = this.life[i];
            if (life <= 0) continue;
            const age = (this.age[i] += dt);
            if (age >= life) {
                this.life[i] = 0;
                this.alpha[i] = 0;
                this.size[i] = 0;
                continue;
            }
            const j = i * 3;
            const k = Math.max(0, 1 - this.drag[i] * dt);
            this.vel[j] *= k; this.vel[j + 1] *= k; this.vel[j + 2] *= k;
            this.pos[j] += this.vel[j] * dt;
            this.pos[j + 1] += this.vel[j + 1] * dt;
            this.pos[j + 2] += (this.vel[j + 2] + drift) * dt;
            this.size[i] += this.grow[i] * dt;
            const t = age / life;
            this.alpha[i] = this.a0[i] * Math.min(1, t * 10) * (1 - t) * (1 - t);
        }
        this.aPos.needsUpdate = true;
        this.aCol.needsUpdate = true;
        this.aSize.needsUpdate = true;
        this.aAlpha.needsUpdate = true;
    };

    function Rocket() {
        this.obj = buildRocket();
        this.obj.visible = false;
        scene.add(this.obj);
        this.flame = this.obj.userData.flame;
        this.core = this.obj.userData.core;
        this.glow = this.obj.userData.glow;

        this.pad = new THREE.Group();
        const padRing = new THREE.Mesh(
            new THREE.RingGeometry(4.2, 5, 48),
            new THREE.MeshBasicMaterial({ color: C.cyan, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        padRing.rotation.x = -Math.PI / 2;
        padRing.position.y = 0.05;
        const padGlow = new THREE.Sprite(new THREE.SpriteMaterial({
            map: glowTex, color: C.flame, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        padGlow.scale.set(40, 14, 1);
        padGlow.position.y = 1;
        this.pad.add(padRing, padGlow);
        this.padRing = padRing;
        this.padGlow = padGlow;
        this.pad.visible = false;
        scene.add(this.pad);

        this.pos = new THREE.Vector3();
        this.dir = new THREE.Vector3(0, 1, 0);
        this.heading = new THREE.Vector3();
        this.speed = 0;
        this.t = 0;
        this.timer = 0;
        this.state = 'wait';
        this.emitHot = 0;
        this.emitSmoke = 0;
        this.emitGround = 0;
    }
    Rocket.IGNITION = 1.6;
    Rocket.prototype.reset = function (delay) {
        this.state = 'wait';
        this.timer = delay;
        this.obj.visible = false;
    };
    Rocket.prototype.launch = function () {
        this.state = 'fly';
        this.t = 0;
        this.speed = 0;
        this.pos.set(rand(50, 190), 0, rand(-280, -170));
        this.heading.set(rand(-0.2, 0.9), 0, -1).normalize();
        this.pitchRate = rand(0.05, 0.08);
        this.accel = rand(3.2, 4.6);
        this.dir.set(0, 1, 0);
        this.obj.visible = true;
        this.pad.visible = true;
        this.pad.position.set(this.pos.x, 0, this.pos.z);
    };
    const UP = new THREE.Vector3(0, 1, 0);
    const nozzle = new THREE.Vector3();
    const v = new THREE.Vector3();
    const p = new THREE.Vector3();
    Rocket.prototype.update = function (dt) {
        // the pad scrolls with the ground and fades out after launch
        if (this.pad.visible) {
            this.pad.position.z += DRIFT * dt;
            const fade = this.state === 'fly' ? Math.max(0, 1 - Math.max(0, this.t - 4) / 6) : 0;
            this.padRing.material.opacity = 0.9 * fade;
            const burn = this.state === 'fly' ? Math.max(0, 1 - Math.max(0, this.t - Rocket.IGNITION) / 5) : 0;
            this.padGlow.material.opacity = Math.min(1, this.t / 0.6) * burn;
            if (fade <= 0) this.pad.visible = false;
        }

        if (this.state === 'wait') {
            this.timer -= dt;
            if (this.timer <= 0) this.launch();
            return;
        }

        this.t += dt;
        const ign = Math.min(1, this.t / Rocket.IGNITION);
        const flying = this.t > Rocket.IGNITION;
        if (flying) {
            this.speed += this.accel * dt * (1 + (this.t - Rocket.IGNITION) * 0.05);
            const pitch = Math.min((this.t - Rocket.IGNITION) * this.pitchRate, 1.15);
            this.dir.copy(UP).multiplyScalar(Math.cos(pitch)).addScaledVector(this.heading, Math.sin(pitch)).normalize();
            this.pos.addScaledVector(this.dir, this.speed * dt);
        }
        this.pos.z += DRIFT * dt;

        this.obj.position.copy(this.pos);
        this.obj.quaternion.setFromUnitVectors(UP, this.dir);
        this.obj.updateMatrixWorld();

        // flame flicker; grows through ignition
        const f = 0.85 + Math.random() * 0.3;
        this.flame.scale.set(0.9 + Math.random() * 0.15, ign * f * (flying ? 1.25 : 0.7), 0.9 + Math.random() * 0.15);
        this.core.scale.set(1, ign * (0.8 + Math.random() * 0.3), 1);
        this.glow.material.opacity = ign * (0.75 + Math.random() * 0.25);

        nozzle.set(0, -0.6, 0);
        this.obj.localToWorld(nozzle);

        // hot exhaust
        this.emitHot += dt * 140 * ign;
        while (this.emitHot >= 1) {
            this.emitHot -= 1;
            p.copy(nozzle).add(v.set(rand(-0.4, 0.4), rand(-0.4, 0.4), rand(-0.4, 0.4)));
            v.copy(this.dir).multiplyScalar(-(14 + this.speed * 0.25)).add(p.clone().sub(nozzle).multiplyScalar(3));
            particles.emit(p, v, [1.0, 0.62 + Math.random() * 0.2, 0.25], rand(1.6, 2.6), 3.5, rand(0.25, 0.45), 0.9, 1.5);
        }
        // smoke trail that lingers in the sky
        if (flying) {
            this.emitSmoke += dt * 60;
            while (this.emitSmoke >= 1) {
                this.emitSmoke -= 1;
                p.copy(nozzle).addScaledVector(this.dir, -rand(1, 4));
                v.set(rand(-1.2, 1.2), rand(-0.6, 1.0), rand(-1.2, 1.2)).addScaledVector(this.dir, -3);
                const shade = rand(0.75, 1);
                particles.emit(p, v, [0.36 * shade, 0.48 * shade, 0.7 * shade], rand(3, 4.4), rand(2.6, 3.8), rand(7, 10), 0.5, 0.4);
            }
        }
        // ground cloud billowing out from the pad during ignition and liftoff
        if (this.pos.y < 30) {
            this.emitGround += dt * 70 * ign;
            while (this.emitGround >= 1) {
                this.emitGround -= 1;
                const a = Math.random() * Math.PI * 2;
                const s = rand(10, 22);
                p.set(this.pad.position.x + Math.cos(a) * 2, rand(0.5, 2), this.pad.position.z + Math.sin(a) * 2);
                v.set(Math.cos(a) * s, rand(0.5, 3), Math.sin(a) * s);
                particles.emit(p, v, [0.45, 0.52, 0.66], rand(3, 5), 4, rand(2.5, 4), 0.35, 0.9);
            }
        }

        if (this.pos.y > 520 || this.t > 45) this.reset(rand(3, 8));
    };

    function Plane() {
        this.obj = buildPlane();
        this.obj.visible = false;
        scene.add(this.obj);
        this.ud = this.obj.userData;
        this.pos = new THREE.Vector3();
        this.vel = new THREE.Vector3();
        this.timer = 0;
        this.t = 0;
        this.state = 'wait';
        this.emit = 0;
    }
    Plane.prototype.reset = function (delay, midway) {
        this.state = 'wait';
        this.timer = delay;
        this.midway = !!midway;
        this.obj.visible = false;
    };
    Plane.prototype.start = function () {
        const dirX = Math.random() < 0.5 ? 1 : -1;
        const z = rand(-240, -110);
        const span = 120 + Math.abs(z) * 0.95;
        this.span = span;
        this.pos.set(this.midway ? dirX * span * 0.15 : -dirX * span, rand(70, 130), z);
        this.vel.set(dirX * rand(24, 34), rand(-0.6, 0.8), rand(-3, 3));
        this.obj.rotation.set(0, dirX > 0 ? 0 : Math.PI, 0);
        this.yaw = this.obj.rotation.y - Math.atan2(this.vel.z, Math.abs(this.vel.x)) * dirX;
        this.state = 'fly';
        this.t = 0;
        this.obj.visible = true;
        this.midway = false;
    };
    const engL = new THREE.Vector3();
    Plane.prototype.update = function (dt) {
        if (this.state === 'wait') {
            this.timer -= dt;
            if (this.timer <= 0) this.start();
            return;
        }
        this.t += dt;
        this.pos.addScaledVector(this.vel, dt);
        this.obj.position.copy(this.pos);
        this.obj.rotation.set(Math.sin(this.t * 0.4) * 0.06, this.yaw, Math.sin(this.t * 0.25) * 0.03);
        this.obj.updateMatrixWorld();

        // nav lights: steady red/green, white tail strobe double-flash
        const ph = this.t % 1.4;
        this.ud.strobe.material.opacity = ph < 0.06 || (ph > 0.16 && ph < 0.22) ? 1 : 0;
        this.ud.beacon.material.opacity = (this.t + 0.7) % 1.1 < 0.12 ? 1 : 0.1;

        // contrails from both engines
        this.emit += dt * 55;
        while (this.emit >= 1) {
            this.emit -= 1;
            for (const e of this.ud.engines) {
                engL.copy(e);
                this.obj.localToWorld(engL);
                v.set(rand(-0.3, 0.3), rand(-0.3, 0.3), rand(-0.3, 0.3));
                particles.emit(engL, v, [0.7, 0.82, 1.0], rand(0.7, 1.1), rand(0.9, 1.5), rand(5, 7), 0.3, 0.2);
            }
        }

        if (Math.abs(this.pos.x) > this.span + 20) this.reset(rand(4, 10));
    };

    // ================================================================ models

    function buildRocket() {
        const g = new THREE.Group();
        const white = new THREE.MeshStandardMaterial({ color: 0xf4efe4, metalness: 0.15, roughness: 0.45 });
        const dark = new THREE.MeshStandardMaterial({ color: 0x18253d, metalness: 0.5, roughness: 0.4, side: THREE.DoubleSide });
        const gold = new THREE.MeshStandardMaterial({ color: 0xc9953f, metalness: 0.6, roughness: 0.35 });
        const glass = new THREE.MeshBasicMaterial({ color: C.cyan });

        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 7.5, 32), white);
        body.position.y = 3.75;
        const interstage = new THREE.Mesh(new THREE.CylinderGeometry(0.615, 0.615, 0.4, 32), dark);
        interstage.position.y = 5.4;
        const goldBand = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.18, 32), gold);
        goldBand.position.y = 1.3;
        const fairing = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.6, 1.4, 32), white);
        fairing.position.y = 7.5 + 0.7;
        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.72, 2.6, 32), white);
        nose.position.y = 7.5 + 1.4 + 1.3;
        const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.605, 0.605, 2.2, 32, 1, true, -0.25, 0.5), glass);
        stripe.position.y = 3.2;
        const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.56, 0.8, 24, 1, true), dark);
        bell.position.y = -0.4;
        g.add(body, interstage, goldBand, fairing, nose, stripe, bell);

        const finShape = new THREE.Shape();
        finShape.moveTo(0, 0);
        finShape.lineTo(1.1, -0.35);
        finShape.lineTo(1.1, 0.25);
        finShape.lineTo(0, 2.1);
        finShape.closePath();
        const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: 0.08, bevelEnabled: false });
        finGeo.translate(0, 0, -0.04);
        for (let i = 0; i < 4; i++) {
            const pivot = new THREE.Object3D();
            pivot.rotation.y = (i * Math.PI) / 2 + Math.PI / 4;
            const fin = new THREE.Mesh(finGeo, dark);
            fin.position.x = 0.55;
            pivot.add(fin);
            g.add(pivot);
        }

        const flame = new THREE.Mesh(
            new THREE.ConeGeometry(0.52, 3.6, 20, 1, true),
            new THREE.MeshBasicMaterial({ color: C.flame, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        flame.geometry.rotateX(Math.PI); // apex down
        flame.geometry.translate(0, -1.8, 0); // base at the nozzle, so scaling y stretches the plume
        flame.position.y = -0.75;
        const core = new THREE.Mesh(
            new THREE.ConeGeometry(0.3, 1.9, 16, 1, true),
            new THREE.MeshBasicMaterial({ color: 0xfff2c8, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })
        );
        core.geometry.rotateX(Math.PI);
        core.geometry.translate(0, -0.95, 0);
        core.position.y = -0.75;
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({
            map: glowTex, color: 0xffb050, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        glow.scale.setScalar(9);
        glow.position.y = -1.6;
        g.add(flame, core, glow);

        g.userData = { flame, core, glow };
        g.scale.setScalar(2.6);
        return g;
    }

    function buildPlane() {
        const g = new THREE.Group(); // nose points +x, right wing +z
        const hull = new THREE.MeshStandardMaterial({ color: 0xe3e9f2, metalness: 0.25, roughness: 0.45, side: THREE.DoubleSide });
        const dark = new THREE.MeshStandardMaterial({ color: 0x24324d, metalness: 0.5, roughness: 0.4 });
        const accent = new THREE.MeshStandardMaterial({ color: 0x2f6fd6, metalness: 0.3, roughness: 0.4, side: THREE.DoubleSide });

        const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 7.2, 20), hull);
        fuselage.rotation.z = Math.PI / 2;
        const nose = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), hull);
        nose.scale.set(1, 2.2, 1);
        nose.rotation.z = -Math.PI / 2;
        nose.position.x = 3.6;
        const tail = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.8, 20), hull);
        tail.rotation.z = Math.PI / 2;
        tail.position.set(-3.6 - 0.9, 0.12, 0);
        g.add(fuselage, nose, tail);

        const flat = (pts, depth) => {
            const s = new THREE.Shape();
            s.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
            s.closePath();
            const geo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
            geo.translate(0, 0, -depth / 2);
            return geo;
        };

        // swept main wing (shape drawn in x/z, then laid flat)
        const wingGeo = flat([[1.3, 0], [-1.4, 6.2], [-2.3, 6.2], [-1.5, 0], [-2.3, -6.2], [-1.4, -6.2]], 0.12);
        wingGeo.rotateX(Math.PI / 2);
        const wing = new THREE.Mesh(wingGeo, hull);
        wing.position.y = -0.18;
        const stabGeo = flat([[-3.4, 0], [-4.7, 2.4], [-5.2, 2.4], [-4.7, 0], [-5.2, -2.4], [-4.7, -2.4]], 0.08);
        stabGeo.rotateX(Math.PI / 2);
        const stab = new THREE.Mesh(stabGeo, hull);
        stab.position.y = 0.15;
        const finGeo = flat([[-3.3, 0.3], [-4.8, 2.7], [-5.4, 2.7], [-5.0, 0.3]], 0.1);
        const fin = new THREE.Mesh(finGeo, accent);
        g.add(wing, stab, fin);

        const engines = [];
        for (const z of [-2.3, 2.3]) {
            const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.28, 1.7, 16), dark);
            eng.rotation.z = Math.PI / 2;
            eng.position.set(0.2, -0.6, z);
            g.add(eng);
            engines.push(new THREE.Vector3(-0.8, -0.6, z));
        }

        const light = (color, x, y, z, scale) => {
            const s = new THREE.Sprite(new THREE.SpriteMaterial({
                map: glowTex, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
            }));
            s.position.set(x, y, z);
            s.scale.setScalar(scale);
            g.add(s);
            return s;
        };
        light(0xff3344, -1.85, -0.15, -6.2, 2.6); // left wingtip: red
        light(0x33ff88, -1.85, -0.15, 6.2, 2.6); // right wingtip: green
        const strobe = light(0xffffff, -5.2, 2.7, 0, 4);
        const beacon = light(0xff4040, 0.4, 0.55, 0, 2.2);

        g.userData = { engines, strobe, beacon };
        g.scale.setScalar(2.8);
        return g;
    }

    // ---------------------------------------------------------------- sky + stars
    const skyGroup = new THREE.Group(); // follows the camera so the sky is "infinitely" far
    scene.add(skyGroup);

    const sky = new THREE.Mesh(
        new THREE.SphereGeometry(2000, 48, 24),
        new THREE.ShaderMaterial({
            side: THREE.BackSide,
            depthWrite: false,
            uniforms: {
                uTop: { value: new THREE.Color(C.skyTop) },
                uHorizon: { value: new THREE.Color(C.horizon) },
                uBottom: { value: new THREE.Color(C.gridBase) },
            },
            vertexShader: /* glsl */ `
                varying vec3 vDir;
                void main() {
                    vDir = normalize(position);
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }`,
            fragmentShader: /* glsl */ `
                uniform vec3 uTop, uHorizon, uBottom;
                varying vec3 vDir;
                void main() {
                    float h = vDir.y;
                    vec3 col = mix(uHorizon * 0.55, uTop, smoothstep(0.0, 0.5, h));
                    col += uHorizon * 0.55 * exp(-abs(h) * 30.0);
                    col = mix(col, uBottom, smoothstep(0.0, -0.05, h));
                    gl_FragColor = vec4(col, 1.0);
                }`,
        })
    );
    sky.renderOrder = -2;
    skyGroup.add(sky);

    const STAR_COUNT = small ? 1400 : 2600;
    const starPos = new Float32Array(STAR_COUNT * 3);
    const starSize = new Float32Array(STAR_COUNT);
    const starPhase = new Float32Array(STAR_COUNT);
    for (let i = 0; i < STAR_COUNT; i++) {
        // random direction biased to the upper hemisphere
        const u = Math.random() * Math.PI * 2;
        const v = rand(-0.05, 1);
        const r = Math.sqrt(1 - v * v);
        starPos.set([Math.cos(u) * r * 1800, v * 1800, Math.sin(u) * r * 1800], i * 3);
        starSize[i] = Math.random() < 0.06 ? rand(2.4, 3.4) : rand(0.8, 1.9);
        starPhase[i] = Math.random() * 100;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhase, 1));
    const starMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uPR: { value: renderer.getPixelRatio() } },
        vertexShader: /* glsl */ `
            attribute float aSize;
            attribute float aPhase;
            uniform float uTime;
            uniform float uPR;
            varying float vTw;
            void main() {
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                vTw = 0.55 + 0.45 * sin(uTime * (0.8 + fract(aPhase) * 2.0) + aPhase);
                gl_PointSize = aSize * uPR;
            }`,
        fragmentShader: /* glsl */ `
            varying float vTw;
            void main() {
                float d = length(gl_PointCoord - 0.5);
                float a = smoothstep(0.5, 0.0, d) * vTw;
                gl_FragColor = vec4(vec3(0.82, 0.9, 1.0), a);
            }`,
    });
    const stars = new THREE.Points(starGeo, starMat);
    stars.renderOrder = -1;
    skyGroup.add(stars);

    // ---------------------------------------------------------------- grid floor
    const gridMat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uDrift: { value: DRIFT },
            uBase: { value: new THREE.Color(C.gridBase) },
            uHaze: { value: new THREE.Color(C.gridHaze) },
            uLine: { value: new THREE.Color(C.gridLine) },
            uMajor: { value: new THREE.Color(C.gridMajor) },
        },
        vertexShader: /* glsl */ `
            varying vec3 vWorld;
            void main() {
                vec4 w = modelMatrix * vec4(position, 1.0);
                vWorld = w.xyz;
                gl_Position = projectionMatrix * viewMatrix * w;
            }`,
        fragmentShader: /* glsl */ `
            uniform float uTime, uDrift;
            uniform vec3 uBase, uHaze, uLine, uMajor;
            varying vec3 vWorld;
            float grid(vec2 p, float s, float w) {
                vec2 c = p / s;
                vec2 f = abs(fract(c - 0.5) - 0.5) / (fwidth(c) * w);
                return 1.0 - min(min(f.x, f.y), 1.0);
            }
            void main() {
                vec2 p = vec2(vWorld.x, vWorld.z - uTime * uDrift);
                float d = distance(vWorld.xz, cameraPosition.xz);
                float minor = grid(p, 6.0, 1.0) * (1.0 - smoothstep(30.0, 380.0, d));
                float major = grid(p, 30.0, 1.7) * (1.0 - smoothstep(80.0, 1000.0, d));
                float haze = smoothstep(120.0, 1050.0, d);
                // a soft pulse that rolls toward the viewer along the grid
                float pulse = smoothstep(0.92, 1.0, sin((vWorld.z - uTime * 40.0) * 0.012)) * (1.0 - haze);
                vec3 col = mix(uBase, uHaze, haze);
                col += uLine * minor * (0.55 + pulse * 0.8);
                col += uMajor * major * (1.05 + pulse);
                gl_FragColor = vec4(col, 1.0);
            }`,
    });
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(2400, 1300), gridMat);
    grid.rotation.x = -Math.PI / 2;
    grid.position.z = -540;
    scene.add(grid);

    // ---------------------------------------------------------------- planet, ring, satellites
    const PLANET_R = 230;
    const planet = new THREE.Group();
    planet.position.set(560, 95, -1080);
    scene.add(planet);

    const planetMat = new THREE.ShaderMaterial({
        uniforms: {
            uBase: { value: new THREE.Color(0x07142c) },
            uLine: { value: new THREE.Color(0x4f9bff) },
            uRim: { value: new THREE.Color(0x6fc4ff) },
        },
        vertexShader: /* glsl */ `
            varying vec3 vN;
            varying vec3 vView;
            varying vec2 vUv;
            void main() {
                vUv = uv;
                vec4 mv = modelViewMatrix * vec4(position, 1.0);
                vN = normalize(normalMatrix * normal);
                vView = normalize(-mv.xyz);
                gl_Position = projectionMatrix * mv;
            }`,
        fragmentShader: /* glsl */ `
            uniform vec3 uBase, uLine, uRim;
            varying vec3 vN;
            varying vec3 vView;
            varying vec2 vUv;
            float line(float x, float n) {
                float c = x * n;
                float f = abs(fract(c - 0.5) - 0.5) / fwidth(c);
                return 1.0 - min(f, 1.0);
            }
            void main() {
                float facing = max(dot(vN, vView), 0.0);
                float fres = pow(1.0 - facing, 2.2);
                float g = max(line(vUv.x, 40.0), line(vUv.y, 20.0));
                float lit = 0.35 + 0.65 * smoothstep(-0.4, 0.8, dot(vN, normalize(vec3(-0.7, 0.5, 0.5))));
                vec3 col = uBase * lit + uLine * g * 0.75 * lit + uRim * fres * 1.6;
                gl_FragColor = vec4(col, 1.0);
            }`,
    });
    const planetMesh = new THREE.Mesh(new THREE.SphereGeometry(PLANET_R, 96, 48), planetMat);
    planetMesh.rotation.z = 0.25;
    planet.add(planetMesh);

    const atmo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color: 0x2f7dff, transparent: true, opacity: 0.55,
        blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    atmo.scale.setScalar(PLANET_R * 3.4);
    atmo.position.z = -40;
    atmo.renderOrder = -1;
    planet.add(atmo);

    const ringTilt = new THREE.Group();
    ringTilt.rotation.set(-Math.PI / 2 + 0.32, 0.0, 0.32);
    planet.add(ringTilt);
    const ring = new THREE.Mesh(
        new THREE.RingGeometry(PLANET_R * 1.35, PLANET_R * 2.05, 160, 1),
        new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            uniforms: { uColor: { value: new THREE.Color(C.gold) }, uR0: { value: PLANET_R * 1.35 }, uR1: { value: PLANET_R * 2.05 } },
            vertexShader: /* glsl */ `
                varying float vR;
                void main() {
                    vR = length(position.xy);
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                }`,
            fragmentShader: /* glsl */ `
                uniform vec3 uColor;
                uniform float uR0, uR1;
                varying float vR;
                void main() {
                    float t = (vR - uR0) / (uR1 - uR0);
                    float bands = 0.55 + 0.45 * sin(t * 70.0) * sin(t * 23.0 + 1.3);
                    float edge = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.82, t);
                    float gap = 1.0 - 0.85 * smoothstep(0.015, 0.0, abs(t - 0.62));
                    gl_FragColor = vec4(uColor, 0.32 * bands * edge * gap);
                }`,
        })
    );
    ringTilt.add(ring);

    const satellites = [];
    for (let i = 0; i < 3; i++) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({
            map: glowTex, color: i === 1 ? C.gold : C.cyan, transparent: true,
            blending: THREE.AdditiveBlending, depthWrite: false,
        }));
        s.scale.setScalar(14);
        planet.add(s);
        satellites.push({
            sprite: s,
            radius: PLANET_R * rand(1.15, 1.6),
            speed: rand(0.18, 0.32) * (i % 2 ? -1 : 1),
            angle: Math.random() * Math.PI * 2,
            tilt: new THREE.Euler(rand(-0.9, 0.9), rand(0, Math.PI), rand(-0.5, 0.5)),
        });
    }

    // ---------------------------------------------------------------- particles (exhaust, smoke, contrails)
    const particles = new Particles(small ? 4000 : 7000);
    scene.add(particles.points);

    // ---------------------------------------------------------------- rockets
    const ROCKET_COUNT = small ? 2 : 3;
    const rockets = [];
    for (let i = 0; i < ROCKET_COUNT; i++) {
        const r = new Rocket();
        r.reset(i === 0 ? 0 : rand(3, 7) + i * 6);
        rockets.push(r);
    }

    // ---------------------------------------------------------------- planes
    const planes = [];
    for (let i = 0; i < 2; i++) {
        const p = new Plane();
        p.reset(i * 9 + rand(0, 2), i === 0);
        planes.push(p);
    }

    // ---------------------------------------------------------------- shooting stars
    const meteorGeo = new THREE.BufferGeometry();
    meteorGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    meteorGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array([1, 1, 1, 0, 0, 0]), 3));
    const meteor = new THREE.Line(meteorGeo, new THREE.LineBasicMaterial({
        vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    meteor.frustumCulled = false;
    meteor.visible = false;
    skyGroup.add(meteor);
    const meteorState = { wait: rand(2, 5), t: 0, dur: 1, head: new THREE.Vector3(), dir: new THREE.Vector3() };

    // ---------------------------------------------------------------- HUD
    const hud = {
        status: document.getElementById('hud-status'),
        t: document.getElementById('hud-t'),
        alt: document.getElementById('hud-alt'),
        vel: document.getElementById('hud-vel'),
        next: 0,
    };

    // ---------------------------------------------------------------- input
    const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
    window.addEventListener('pointermove', (e) => {
        pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });

    // ---------------------------------------------------------------- simulation
    let time = 0;
    const tmp = new THREE.Vector3();

    function step(dt) {
        time += dt;
        gridMat.uniforms.uTime.value = time;
        starMat.uniforms.uTime.value = time;

        planetMesh.rotation.y += dt * 0.02;
        ring.rotation.z += dt * 0.01;
        for (const s of satellites) {
            s.angle += s.speed * dt;
            tmp.set(Math.cos(s.angle) * s.radius, 0, Math.sin(s.angle) * s.radius).applyEuler(s.tilt);
            s.sprite.position.copy(tmp);
        }

        for (const r of rockets) r.update(dt);
        for (const p of planes) p.update(dt);
        particles.update(dt, DRIFT);
        updateMeteor(dt);

        // camera: gentle idle sway + pointer parallax
        pointer.sx += (pointer.x - pointer.sx) * Math.min(1, dt * 2.5);
        pointer.sy += (pointer.y - pointer.sy) * Math.min(1, dt * 2.5);
        camera.position.set(
            camBase.x + pointer.sx * 5 + Math.sin(time * 0.11) * 2,
            camBase.y - pointer.sy * 2.5 + Math.sin(time * 0.17) * 0.8,
            camBase.z
        );
        camera.lookAt(lookBase.x + pointer.sx * 2, lookBase.y - pointer.sy, lookBase.z);
        skyGroup.position.copy(camera.position);

        updateHud();
    }

    function updateMeteor(dt) {
        const m = meteorState;
        if (!meteor.visible) {
            m.wait -= dt;
            if (m.wait > 0) return;
            const az = rand(-0.9, 0.6);
            m.head.set(Math.sin(az) * 1500, rand(500, 900), -Math.cos(az) * 1500);
            m.dir.set(rand(-1, 1), rand(-0.7, -0.35), rand(-0.2, 0.2)).normalize();
            m.t = 0;
            m.dur = rand(0.6, 1.1);
            meteor.visible = true;
        }
        m.t += dt;
        const k = m.t / m.dur;
        if (k >= 1) {
            meteor.visible = false;
            m.wait = rand(3, 8);
            return;
        }
        m.head.addScaledVector(m.dir, dt * 900);
        const len = 160 * Math.sin(Math.PI * k);
        const pos = meteorGeo.attributes.position.array;
        pos[0] = m.head.x; pos[1] = m.head.y; pos[2] = m.head.z;
        pos[3] = m.head.x - m.dir.x * len; pos[4] = m.head.y - m.dir.y * len; pos[5] = m.head.z - m.dir.z * len;
        meteorGeo.attributes.position.needsUpdate = true;
        const b = Math.sin(Math.PI * k);
        const col = meteorGeo.attributes.color.array;
        col[0] = b; col[1] = b; col[2] = b;
        meteorGeo.attributes.color.needsUpdate = true;
    }

    function updateHud() {
        if (!hud.status || time < hud.next) return;
        hud.next = time + 0.12;
        // track the rocket that has been flying longest
        let tracked = null;
        for (const r of rockets) if (r.state === 'fly' && (!tracked || r.t > tracked.t)) tracked = r;
        if (!tracked) {
            const soonest = rockets.reduce((a, b) => (a.timer < b.timer ? a : b));
            hud.status.textContent = 'STANDBY';
            hud.t.textContent = 'T−' + fmtTime(Math.max(0, soonest.timer));
            hud.alt.textContent = '0.0 km';
            hud.vel.textContent = '0.00 km/s';
            return;
        }
        const t = tracked.t - Rocket.IGNITION;
        const altKm = Math.max(0, tracked.pos.y) * 0.25;
        hud.status.textContent = t < 0 ? 'IGNITION' : altKm < 6 ? 'LIFTOFF' : altKm < 18 ? 'MAX-Q' : altKm < 60 ? 'ASCENT' : 'STAGING';
        hud.t.textContent = (t < 0 ? 'T−' : 'T+') + fmtTime(Math.abs(t));
        hud.alt.textContent = altKm.toFixed(1) + ' km';
        hud.vel.textContent = (tracked.speed * 0.045).toFixed(2) + ' km/s';
    }

    function fmtTime(s) {
        const m = Math.floor(s / 60);
        const ss = Math.floor(s % 60);
        return String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
    }

    // ---------------------------------------------------------------- sizing + loop
    function resize() {
        const w = Math.max(1, hero.clientWidth);
        const h = Math.max(1, hero.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.fov = camera.aspect < 1 ? 72 : camera.aspect < 1.4 ? 62 : 55;
        camera.updateProjectionMatrix();
        const pr = renderer.getPixelRatio();
        particles.setScale((h * pr) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)));
        starMat.uniforms.uPR.value = pr;
        if (reduceMotion) render();
    }

    let ready = false;
    function render() {
        renderer.render(scene, camera);
        if (!ready) {
            ready = true;
            canvas.classList.add('is-ready');
        }
    }

    let last = performance.now();
    function frame(now) {
        const dt = Math.min((now - last) / 1000, 0.05);
        last = now;
        step(dt);
        render();
    }

    let running = false;
    let onScreen = true;
    function updateRunning() {
        const shouldRun = !reduceMotion && onScreen && !document.hidden;
        if (shouldRun === running) return;
        running = shouldRun;
        if (running) {
            last = performance.now();
            renderer.setAnimationLoop(frame);
        } else {
            renderer.setAnimationLoop(null);
        }
    }

    new ResizeObserver(resize).observe(hero);
    new IntersectionObserver((entries) => {
        onScreen = entries[0].isIntersecting;
        updateRunning();
    }).observe(hero);
    document.addEventListener('visibilitychange', updateRunning);

    // Pre-roll the simulation so the first frame already has a rocket climbing and a plane in the sky.
    resize();
    for (let i = 0; i < (reduceMotion ? 300 : 270); i++) step(1 / 30);
    render();
    updateRunning();

}

function makeGlowTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const grd = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.18, 'rgba(255,255,255,0.75)');
    grd.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
}
