// skills.js — 《矩陣獵魔人》線性代數變形與空間基底對齊系統（修復 Boss 隱形 Bug 完整版）

import {
  isStage2MapActive,
  getStage2MapState,
  applyPlayerMatrixTransform,
  resetPlayerMatrixB
} from './stage2_map.js';

const DEG2RAD = Math.PI / 180;
const FLATTEN_ROOT_DURATION = 2.5; // 降維型態與定身完全同步持續時間（秒）

const SKILL_CONFIG = {
  KeyQ: {
    id: 'ROTATION',
    key: 'Q',
    name: '空間旋風',
    mathTag: 'Rotation Ry(90°)',
    symbol: 'M_rot',
    cooldown: 2.5,
    range: 26,
    halfAngleDeg: 75,
    damage: 0,
    knockback: 14,
    color: 0x38bdf8
  },
  KeyE: {
    id: 'SHEAR',
    key: 'E',
    name: '空間撕裂',
    mathTag: 'Shear (k=0.75)',
    symbol: 'M_shear',
    cooldown: 3.0,
    range: 28,
    halfAngleDeg: 75,
    damage: 0,
    knockback: 3,
    color: 0xc084fc
  },
  KeyR: {
    id: 'REFLECTION',
    key: 'R',
    name: '鏡像反轉',
    mathTag: 'Reflection ĵ → -ĵ',
    symbol: 'M_refl',
    cooldown: 5.0,
    range: 26,
    halfAngleDeg: 75,
    damage: 0,
    knockback: 5,
    color: 0xf43f5e
  },
  KeyF: {
    id: 'PROJECTION',
    key: 'F',
    name: '降維重擊',
    mathTag: 'Projection ε=0.03',
    symbol: 'M_proj',
    cooldown: 6.0,
    range: 28,
    halfAngleDeg: 78,
    damage: 0,
    knockback: 4,
    color: 0xfbbf24
  }
};

// Stage 2：控制藍線基底 B，使藍線與紫線 A 完全同向重疊（B = A）
const STAGE2_SKILL_CONFIG = {
  KeyQ: {
    key: 'Q',
    name: '藍線左傾',
    mathTag: 'Shear(-0.4)',
    cooldown: 0.35,
    color: 0x38bdf8,
    matrix2x2: [1, -0.4, 0, 1]
  },
  KeyE: {
    key: 'E',
    name: '藍線右傾',
    mathTag: 'Shear(+0.4)',
    cooldown: 0.35,
    color: 0x34d399,
    matrix2x2: [1, 0.4, 0, 1]
  },
  KeyR: {
    key: 'R',
    name: '藍線旋轉',
    mathTag: 'Rot(+45°)',
    cooldown: 0.45,
    color: 0xc084fc,
    matrix2x2: [0.70710678, -0.70710678, 0.70710678, 0.70710678]
  },
  KeyF: {
    key: 'F',
    name: '基底對齊',
    mathTag: 'B = A',
    cooldown: 5.0,
    color: 0xfbbf24,
    matrix2x2: null
  }
};

const cooldowns = { KeyQ: 0, KeyE: 0, KeyR: 0, KeyF: 0 };
const activeVfx = [];

const _forward = new THREE.Vector3();
const _toEnemy = new THREE.Vector3();
const _corner = new THREE.Vector3();
const _tempBox = new THREE.Box3();
const _tempCenter = new THREE.Vector3();
const _tempSize = new THREE.Vector3();

let matrixHudEl = null;
let skillSlotEls = {};
let resetCardEl = null;
let inspectedTarget = null;
let lastSkillBarMode = 'STAGE1';
let stage2HudTimer = 0;

// 供 lolo.js / enemies.js / boss_battle.js 讀取旋轉變形後的實際攻擊朝向
export function getDeformedAttackYaw(entity, baseYaw) {
  const offset = entity?.userData?.deformYawOffset || 0;
  return baseYaw + offset;
}

// 供遠程彈道與衝刺攻擊將方向向量依 Q 旋轉角度偏轉
export function getDeformedDirectionXZ(entity, dirX, dirZ) {
  const offset = entity?.userData?.deformYawOffset || 0;
  if (Math.abs(offset) < 0.0001) return { x: dirX, z: dirZ };
  const c = Math.cos(offset);
  const s = Math.sin(offset);
  return {
    x: dirX * c + dirZ * s,
    z: -dirX * s + dirZ * c
  };
}

function createRotationMatrix4(angleRad) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const m = new THREE.Matrix4();
  m.set(
     c, 0, s, 0,
     0, 1, 0, 0,
    -s, 0, c, 0,
     0, 0, 0, 1
  );
  return m;
}

function createProjectionMatrix4(epsilon = 0.03) {
  const m = new THREE.Matrix4();
  m.set(
    1, 0,       0, 0,
    0, epsilon, 0, 0,
    0, 0,       1, 0,
    0, 0,       0, 1
  );
  return m;
}

function createShearMatrix4(k = 0.75) {
  const m = new THREE.Matrix4();
  m.set(
    1, k, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  );
  return m;
}

function createReflectionMatrix4() {
  const m = new THREE.Matrix4();
  m.set(
    1,  0, 0, 0,
    0, -1, 0, 0,
    0,  0, 1, 0,
    0,  0, 0, 1
  );
  return m;
}

function computeDet3(mat4) {
  const e = mat4.elements;
  const m11 = e[0], m21 = e[1], m31 = e[2];
  const m12 = e[4], m22 = e[5], m32 = e[6];
  const m13 = e[8], m23 = e[9], m33 = e[10];

  return (
    m11 * (m22 * m33 - m23 * m32) -
    m12 * (m21 * m33 - m23 * m31) +
    m13 * (m21 * m32 - m22 * m31)
  );
}

function ensureDeformWrapper(entity, isBoss = false) {
  if (!entity) return null;

  let wrapper = entity.userData.deformWrapper;
  if (!wrapper) {
    wrapper = new THREE.Group();
    wrapper.name = 'MatrixDeformWrapper';
    wrapper.matrixAutoUpdate = false;

    const existingChildren = [...entity.children];
    existingChildren.forEach((child) => {
      wrapper.add(child);
    });
    entity.add(wrapper);

    entity.userData.deformWrapper = wrapper;
    entity.userData.isBoss = isBoss;
    entity.userData.currentLinear = new THREE.Matrix4();
    entity.userData.targetLinear = new THREE.Matrix4();
    entity.userData.deformTimer = 0;
    entity.userData.comboChain = [];
    entity.userData.localBounds = null;
  }

  const extraChildren = entity.children.filter((c) => c !== wrapper);
  if (extraChildren.length > 0) {
    extraChildren.forEach((c) => wrapper.add(c));
    entity.userData.localBounds = null;
  }

  if (!entity.userData.localBounds && wrapper.children.length > 0) {
    entity.updateMatrixWorld(true);
    wrapper.matrix.identity();
    wrapper.matrixWorldNeedsUpdate = true;
    wrapper.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(wrapper);
    const worldToLocal = new THREE.Matrix4().copy(entity.matrixWorld).invert();
    box.applyMatrix4(worldToLocal);

    if (isFinite(box.min.y) && isFinite(box.max.y) && box.max.y > box.min.y) {
      entity.userData.localBounds = box;
    }

    wrapper.traverse((node) => {
      if (node.isMesh) {
        node.frustumCulled = false; // 避免變形後被鏡頭誤判在畫面外而隱形
      }
      if (node.isMesh && node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach((mat) => {
          mat.side = THREE.DoubleSide;
          mat.needsUpdate = true;
        });
      }
    });
  }

  return wrapper;
}

function computeGroundCompensationY(localBounds, linearMat) {
  if (!localBounds) return 0;
  const xs = [localBounds.min.x, localBounds.max.x];
  const ys = [localBounds.min.y, localBounds.max.y];
  const zs = [localBounds.min.z, localBounds.max.z];

  let minTransformedY = Infinity;
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        _corner.set(xs[ix], ys[iy], zs[iz]).applyMatrix4(linearMat);
        if (_corner.y < minTransformedY) {
          minTransformedY = _corner.y;
        }
      }
    }
  }
  return isFinite(minTransformedY) ? -minTransformedY : 0;
}

function getTargetWorldCenterAndRadius(target, outCenter, isBoss = false) {
  if (!isBoss) {
    outCenter.copy(target.position);
    const scaleFactor = target.scale ? target.scale.x : 1.5;
    return 1.1 * scaleFactor;
  }

  _tempBox.setFromObject(target);
  if (!_tempBox.isEmpty()) {
    _tempBox.getCenter(outCenter);
    _tempBox.getSize(_tempSize);
    return Math.max(_tempSize.x, _tempSize.z) * 0.5;
  }
  outCenter.copy(target.position);
  return 1.5;
}

function interruptEnemyAttack(data) {
  if (!data) return;
  if (data.isAttacking) {
    data.isAttacking = false;
    data.hasShot = false;
    data.attackTimer = 0;
    data.attackCooldown = Math.max(data.attackCooldown || 0, 0.8);
  }
  if (data.parts) {
    if (data.parts.nockedArrow) data.parts.nockedArrow.visible = false;
    if (data.parts.chargeVfx) data.parts.chargeVfx.visible = false;
    if (data.parts.castSigil) data.parts.castSigil.visible = false;
    if (data.parts.chargeOrb) data.parts.chargeOrb.visible = false;
  }
}

function spawnSectorVfx(scene, player, yaw, cfg) {
  const halfRad = cfg.halfAngleDeg * DEG2RAD;
  const geo = new THREE.RingGeometry(1.2, cfg.range, 28, 1, Math.PI / 2 - halfRad, halfRad * 2);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshBasicMaterial({
    color: cfg.color,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.keepInStage2 = true;
  mesh.position.set(player.position.x, player.position.y + 0.25, player.position.z);
  mesh.rotation.y = yaw;
  mesh.scale.setScalar(0.2);

  scene.add(mesh);
  activeVfx.push({ mesh, mat, geo, life: 0.38, maxLife: 0.38 });
}

function spawnCalibrationPulseVfx(scene, player, colorHex, isCalibrated = false) {
  const maxR = isCalibrated ? 16 : 9;
  const geo = new THREE.RingGeometry(0.8, maxR, 48);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshBasicMaterial({
    color: isCalibrated ? 0x38bdf8 : colorHex,
    transparent: true,
    opacity: isCalibrated ? 0.85 : 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.keepInStage2 = true;
  mesh.position.set(player.position.x, player.position.y + 0.22, player.position.z);
  mesh.scale.setScalar(0.15);

  scene.add(mesh);
  activeVfx.push({ mesh, mat, geo, life: 0.45, maxLife: 0.45 });
}

function updateVfx(scene, dt) {
  for (let i = activeVfx.length - 1; i >= 0; i--) {
    const v = activeVfx[i];
    v.life -= dt;
    const progress = 1 - Math.max(v.life, 0) / v.maxLife;
    v.mesh.scale.setScalar(0.2 + progress * 0.85);
    v.mat.opacity = 0.55 * (1 - progress);

    if (v.life <= 0) {
      scene.remove(v.mesh);
      v.geo.dispose();
      v.mat.dispose();
      activeVfx.splice(i, 1);
    }
  }
}

export function triggerSkill(keyCode, scene, player, yaw, minions, bossMonster) {
  if (isStage2MapActive()) {
    const s2Cfg = STAGE2_SKILL_CONFIG[keyCode];
    if (!s2Cfg) return false;
    if (cooldowns[keyCode] > 0) return false;

    const mapInfo = getStage2MapState();
    let opMatrix = s2Cfg.matrix2x2;

    if (keyCode === 'KeyF') {
      resetPlayerMatrixB();
      opMatrix = [...mapInfo.matrixA];
    }

    cooldowns[keyCode] = s2Cfg.cooldown;
    const becameCalibrated = applyPlayerMatrixTransform(opMatrix);
    spawnCalibrationPulseVfx(scene, player, s2Cfg.color, becameCalibrated);
    updateStage2HudDisplay();
    return true;
  }

  const cfg = SKILL_CONFIG[keyCode];
  if (!cfg) return false;
  if (cooldowns[keyCode] > 0) return false;

  cooldowns[keyCode] = cfg.cooldown;
  spawnSectorVfx(scene, player, yaw, cfg);

  _forward.set(-Math.sin(yaw), 0, -Math.cos(yaw)).normalize();

  let minionMat;
  if (keyCode === 'KeyQ') minionMat = createRotationMatrix4(Math.PI / 2);
  else if (keyCode === 'KeyE') minionMat = createShearMatrix4(0.75);
  else if (keyCode === 'KeyR') minionMat = createReflectionMatrix4();
  else if (keyCode === 'KeyF') minionMat = createProjectionMatrix4(0.03);

  let bossMat;
  if (keyCode === 'KeyQ') bossMat = createRotationMatrix4(Math.PI / 2);
  else if (keyCode === 'KeyE') bossMat = createShearMatrix4(0.65);
  else if (keyCode === 'KeyR') bossMat = createReflectionMatrix4();
  else if (keyCode === 'KeyF') bossMat = createProjectionMatrix4(0.12);

  const candidates = [...minions];
  if (bossMonster) candidates.push(bossMonster);

  let hitCount = 0;

  candidates.forEach((target) => {
    if (!target || !target.visible) return;
    const isBoss = target === bossMonster;

    ensureDeformWrapper(target, isBoss);

    const targetRadius = getTargetWorldCenterAndRadius(target, _tempCenter, isBoss);
    _toEnemy.set(
      _tempCenter.x - player.position.x,
      0,
      _tempCenter.z - player.position.z
    );
    const dist = _toEnemy.length();

    const effectiveRange = isBoss
      ? Math.max(cfg.range + 35, 65) + targetRadius
      : cfg.range + targetRadius;
    if (dist > effectiveRange || dist < 0.001) return;

    _toEnemy.normalize();
    const dot = _forward.dot(_toEnemy);
    const effectiveHalfAngle = isBoss ? Math.min(cfg.halfAngleDeg + 25, 110) : cfg.halfAngleDeg;
    const cosThreshold = Math.cos(effectiveHalfAngle * DEG2RAD);
    if (dot < cosThreshold) return;

    hitCount++;
    const appliedMat = isBoss ? bossMat : minionMat;

    // 防止連續施放 F（降維）把高度重複疊乘成 0 導致隱形
    if (keyCode === 'KeyF' && target.userData.isFlattened) {
      target.userData.deformTimer = FLATTEN_ROOT_DURATION;
      target.userData.rootTimer = FLATTEN_ROOT_DURATION;
    } else if (target.userData.deformTimer > 0) {
      target.userData.targetLinear.multiplyMatrices(appliedMat, target.userData.targetLinear);
      target.userData.comboChain.unshift(cfg.symbol);
      if (target.userData.comboChain.length > 4) target.userData.comboChain.pop();
    } else {
      target.userData.targetLinear.copy(appliedMat);
      target.userData.comboChain = [cfg.symbol];
    }

    // F（降維）的型態持續時間必須與定身完全一致；其餘技能維持 6.0 秒
    if (keyCode === 'KeyF') {
      target.userData.deformTimer = FLATTEN_ROOT_DURATION;
      target.userData.rootTimer = FLATTEN_ROOT_DURATION;
      target.userData.isFlattened = true;
    } else {
      target.userData.deformTimer = 6.0;
      if (target.userData.isFlattened) {
        target.userData.rootTimer = 6.0;
      }
    }

    inspectedTarget = target;

    // 技能不造成 HP 傷害，僅保留擊退與線性變換控場
    if (!isBoss && cfg.knockback > 0) {
      target.position.x += _toEnemy.x * cfg.knockback * 0.45;
      target.position.z += _toEnemy.z * cfg.knockback * 0.45;
    }

    if (target.userData) {
      if (keyCode === 'KeyQ') {
        target.userData.deformYawOffset =
          ((target.userData.deformYawOffset || 0) + Math.PI / 2) % (Math.PI * 2);
        if (!isBoss) {
          interruptEnemyAttack(target.userData);
          target.userData.staggerTimer = Math.max(target.userData.staggerTimer || 0, 0.65);
          target.userData.attackCooldown = Math.max(target.userData.attackCooldown || 0, 1.1);
        }
      } else if (keyCode === 'KeyE') {
        target.userData.slowTimer = Math.max(target.userData.slowTimer || 0, 1.8);
        target.userData.slowMultiplier = Math.min(target.userData.slowMultiplier || 1, 0.65);
      } else if (keyCode === 'KeyR') {
        if (!isBoss) {
          interruptEnemyAttack(target.userData);
        }
        target.userData.slowTimer = Math.max(target.userData.slowTimer || 0, 4.5);
        target.userData.slowMultiplier = 0.35;
      } else if (keyCode === 'KeyF') {
        if (!isBoss) {
          interruptEnemyAttack(target.userData);
        }
      }
    }
  });

  if (hitCount === 0) {
    updateMatrixHudDisplay(
      `${cfg.name} (${cfg.mathTag}) — 未命中目標`,
      minionMat,
      [cfg.symbol],
      false
    );
  }

  return true;
}

export function resetAllMatrices(minions, bossMonster) {
  if (isStage2MapActive()) {
    resetPlayerMatrixB();
    updateStage2HudDisplay();
    return;
  }

  const all = [...minions];
  if (bossMonster) all.push(bossMonster);
  all.forEach((entity) => {
    if (entity && entity.userData) {
      if (entity.userData.deformWrapper) {
        entity.userData.targetLinear.identity();
        entity.userData.deformTimer = 0;
        entity.userData.comboChain = [];
      }
      entity.userData.deformYawOffset = 0;
      entity.userData.staggerTimer = 0;
      entity.userData.rootTimer = 0;
      entity.userData.isFlattened = false;
      entity.userData.slowTimer = 0;
      entity.userData.slowMultiplier = 1.0;
    }
  });
  inspectedTarget = null;
  updateMatrixHudDisplay('單位矩陣 I (原始狀態)', new THREE.Matrix4(), ['I'], false);
}

export function updateSkills(scene, minions, bossMonster, dt) {
  for (const k of Object.keys(cooldowns)) {
    if (cooldowns[k] > 0) {
      cooldowns[k] = Math.max(0, cooldowns[k] - dt);
    }
  }

  updateVfx(scene, dt);

  const inStage2 = isStage2MapActive();
  const isStage3 = inStage2 && getStage2MapState().stage3Locked;

  if (matrixHudEl) matrixHudEl.style.display = isStage3 ? 'none' : 'block';
  const skillBarEl = document.getElementById('matrix-skill-bar');
  if (skillBarEl) skillBarEl.style.display = isStage3 ? 'none' : 'flex';

  syncSkillBarMode(inStage2);

  if (inStage2) {
    if (!isStage3) {
      stage2HudTimer += dt;
      if (stage2HudTimer >= 0.12) {
        stage2HudTimer = 0;
        updateStage2HudDisplay();
      }
      updateSkillBarUi();
    }
    return;
  }

  minions.forEach((m) => ensureDeformWrapper(m, false));
  if (bossMonster) ensureDeformWrapper(bossMonster, true);

  const all = [...minions];
  if (bossMonster) all.push(bossMonster);

  all.forEach((entity) => {
    const data = entity.userData;
    const wrapper = data && data.deformWrapper;
    if (!wrapper) return;

    if ((data.slowTimer || 0) <= 0) {
      data.slowMultiplier = 1.0;
    }

    if (data.deformTimer > 0) {
      data.deformTimer -= dt;

      if (data.isFlattened && ((data.rootTimer || 0) <= 0 || data.deformTimer <= 0)) {
        data.deformTimer = 0;
        data.rootTimer = 0;
        data.isFlattened = false;
      }

      if (data.deformTimer <= 0) {
        data.deformTimer = 0;
        data.targetLinear.identity();
        data.comboChain = [];
        data.deformYawOffset = 0;
        data.isFlattened = false;
      }
    } else if (data.isFlattened) {
      data.rootTimer = 0;
      data.isFlattened = false;
    }

    const curE = data.currentLinear.elements;
    const tarE = data.targetLinear.elements;
    const lerpSpeed = Math.min(dt * 10, 1);
    for (let i = 0; i < 16; i++) {
      const nextVal = curE[i] + (tarE[i] - curE[i]) * lerpSpeed;
      curE[i] = Number.isFinite(nextVal) ? nextVal : (i % 5 === 0 ? 1 : 0);
    }

    // 防止倒立（R）或旋轉（Q）插值經過 0 時模型縮成一片消失
    if (Math.abs(curE[5]) < 0.08) {
      curE[5] = curE[5] < 0 ? -0.08 : 0.08;
    }

    const compY = computeGroundCompensationY(data.localBounds, data.currentLinear);
    wrapper.matrix.copy(data.currentLinear);
    wrapper.matrix.elements[13] = Number.isFinite(compY) ? compY : 0;
    wrapper.matrixWorldNeedsUpdate = true; // 強制同步骨架與世界矩陣
  });

  if (inspectedTarget && inspectedTarget.parent && inspectedTarget.userData.deformTimer > 0) {
    const d = inspectedTarget.userData;
    const name = d.isBoss ? '巨岩 Boss' : `小怪 (${d.subtype})`;
    updateMatrixHudDisplay(
      `鎖定目標：${name} (${d.deformTimer.toFixed(1)}s)`,
      d.targetLinear,
      d.comboChain,
      d.isBoss
    );
  }

  updateSkillBarUi();
}

export function initSkills() {
  if (!document.getElementById('matrix-hud-panel')) {
    const panel = document.createElement('div');
    panel.id = 'matrix-hud-panel';
    Object.assign(panel.style, {
      position: 'fixed',
      top: '72px',
      left: '16px',
      padding: '12px 14px',
      background: 'rgba(10, 15, 28, 0.85)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      borderRadius: '10px',
      color: '#e2e8f0',
      fontFamily: 'Consolas, Monaco, monospace',
      fontSize: '13px',
      lineHeight: '1.5',
      pointerEvents: 'none',
      zIndex: '10',
      minWidth: '265px',
      boxShadow: '0 4px 20px rgba(0, 0, 0, 0.45)'
    });
    document.body.appendChild(panel);
    matrixHudEl = panel;
    updateMatrixHudDisplay('單位矩陣 I (按 Q/E/R/F 施放)', new THREE.Matrix4(), ['I'], false);
  }

  if (!document.getElementById('matrix-skill-bar')) {
    const bar = document.createElement('div');
    bar.id = 'matrix-skill-bar';
    Object.assign(bar.style, {
      position: 'fixed',
      bottom: '18px',
      left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex',
      gap: '10px',
      pointerEvents: 'none',
      zIndex: '10'
    });

    Object.entries(SKILL_CONFIG).forEach(([code, cfg]) => {
      const slot = document.createElement('div');
      Object.assign(slot.style, {
        position: 'relative',
        width: '108px',
        padding: '8px 6px',
        background: 'rgba(15, 23, 42, 0.88)',
        border: '1px solid rgba(148, 163, 184, 0.4)',
        borderRadius: '8px',
        textAlign: 'center',
        color: '#f8fafc',
        fontFamily: 'sans-serif',
        overflow: 'hidden'
      });

      const titleEl = document.createElement('div');
      Object.assign(titleEl.style, {
        fontSize: '14px',
        fontWeight: 'bold',
        color: '#38bdf8'
      });
      titleEl.textContent = `[${cfg.key}] ${cfg.name}`;

      const tagEl = document.createElement('div');
      Object.assign(tagEl.style, {
        fontSize: '11px',
        color: '#94a3b8',
        marginTop: '2px'
      });
      tagEl.textContent = cfg.mathTag;

      const cdOverlay = document.createElement('div');
      Object.assign(cdOverlay.style, {
        position: 'absolute',
        inset: '0',
        background: 'rgba(2, 6, 23, 0.78)',
        display: 'none',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: '18px',
        fontWeight: 'bold',
        color: '#38bdf8'
      });

      slot.appendChild(titleEl);
      slot.appendChild(tagEl);
      slot.appendChild(cdOverlay);
      bar.appendChild(slot);
      skillSlotEls[code] = { slot, titleEl, tagEl, cdOverlay };
    });

    const resetCard = document.createElement('div');
    Object.assign(resetCard.style, {
      padding: '8px 10px',
      background: 'rgba(15, 23, 42, 0.78)',
      border: '1px solid rgba(148, 163, 184, 0.3)',
      borderRadius: '8px',
      textAlign: 'center',
      color: '#cbd5e1',
      fontSize: '12px',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center'
    });
    resetCard.innerHTML = `<strong>[T] 重置矩陣</strong><span style="font-size:11px;color:#94a3b8;">還原為 I</span>`;
    bar.appendChild(resetCard);
    resetCardEl = resetCard;

    document.body.appendChild(bar);
  }
}

function syncSkillBarMode(inStage2) {
  const targetMode = inStage2 ? 'STAGE2' : 'STAGE1';
  if (lastSkillBarMode === targetMode) return;
  lastSkillBarMode = targetMode;

  const sourceMap = inStage2 ? STAGE2_SKILL_CONFIG : SKILL_CONFIG;
  Object.entries(sourceMap).forEach(([code, cfg]) => {
    const ui = skillSlotEls[code];
    if (!ui) return;
    ui.titleEl.textContent = `[${cfg.key}] ${cfg.name}`;
    ui.titleEl.style.color = '#38bdf8';
    ui.tagEl.textContent = cfg.mathTag;
    ui.slot.style.borderColor = inStage2
      ? 'rgba(56, 189, 248, 0.55)'
      : 'rgba(148, 163, 184, 0.4)';
  });

  if (resetCardEl) {
    resetCardEl.innerHTML = inStage2
      ? `<strong>[T] 重置藍線 B</strong><span style="font-size:11px;color:#38bdf8;">藍線歸回正交 I</span>`
      : `<strong>[T] 重置矩陣</strong><span style="font-size:11px;color:#94a3b8;">還原為 I</span>`;
  }
}

function fmt(n) {
  const clean = Math.abs(n) < 0.005 ? 0 : n;
  return (clean >= 0 ? ' ' : '') + clean.toFixed(2);
}

function updateStage2HudDisplay() {
  if (!matrixHudEl) return;
  const info = getStage2MapState();
  const A = info.matrixA;
  const B = info.matrixB;
  const net = info.matrixBA;
  const cal = info.isCalibrated;

  matrixHudEl.style.borderColor = cal
    ? 'rgba(56, 189, 248, 0.85)'
    : 'rgba(192, 132, 252, 0.65)';

  const statusHtml = cal
    ? `<span style="color:#38bdf8;font-weight:bold;">✅ 藍線已與紫線同向 (B = A)！直線破防中</span>`
    : `<span style="color:#f472b6;font-weight:bold;">⚠️ 藍線未對齊紫線 (B ≠ A)，彈道偏折中</span>`;

  matrixHudEl.innerHTML = `
    <div style="color:#e879f9;font-weight:bold;margin-bottom:4px;">🌌 Stage 2 基底對齊：紫線 A vs 藍線 B</div>
    <div style="font-size:12px;margin-bottom:6px;">${statusHtml}</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
      <div style="background:rgba(0,0,0,0.45);padding:5px 7px;border-radius:6px;border:1px solid rgba(192,132,252,0.35);">
        <div style="color:#d8b4fe;font-size:11px;">紫線網格 A (Boss)</div>
        <div style="white-space:pre;font-size:12px;">⎡${fmt(A[0])} ${fmt(A[1])}⎤\n⎣${fmt(A[2])} ${fmt(A[3])}⎦</div>
      </div>
      <div style="background:rgba(0,0,0,0.45);padding:5px 7px;border-radius:6px;border:1px solid rgba(56,189,248,0.35);">
        <div style="color:#38bdf8;font-size:11px;">藍線箭頭 B (玩家)</div>
        <div style="white-space:pre;font-size:12px;">⎡${fmt(B[0])} ${fmt(B[1])}⎤\n⎣${fmt(B[2])} ${fmt(B[3])}⎦</div>
      </div>
    </div>
    <div style="background:rgba(15,23,42,0.8);padding:6px 8px;border-radius:6px;border:1px solid ${cal ? '#38bdf8' : '#7e22ce'};">
      <div style="color:${cal ? '#38bdf8' : '#d8b4fe'};font-size:11px;">彈道抵消矩陣 B⁻¹A（目標單位矩陣 I）：</div>
      <div style="white-space:pre;font-size:13px;">⎡${fmt(net[0])}  ${fmt(net[1])}⎤   det(B⁻¹A) = ${info.det.toFixed(2)}\n⎣${fmt(net[2])}  ${fmt(net[3])}⎦</div>
    </div>
  `;
}

function updateMatrixHudDisplay(title, mat4, comboChain, isBoss) {
  if (!matrixHudEl) return;
  matrixHudEl.style.borderColor = 'rgba(56, 189, 248, 0.45)';
  const e = mat4.elements;
  const det = computeDet3(mat4);
  const formula = comboChain.length > 0 ? comboChain.join(' · ') : 'I';

  let detMeaning = '體積與定向不變';
  if (Math.abs(det) < 0.15) detMeaning = '奇異矩陣（3D 降維壓縮）';
  else if (det < 0) detMeaning = '負行列式（空間定向反轉）';
  else if (isBoss) detMeaning = 'Boss 矩陣變形生效中';

  matrixHudEl.innerHTML = `
    <div style="color:#38bdf8;font-weight:bold;margin-bottom:4px;">${title}</div>
    <div style="color:#fbbf24;font-size:12px;margin-bottom:6px;">複合運算：M_total = ${formula}</div>
    <div style="background:rgba(0,0,0,0.45);padding:6px 8px;border-radius:6px;white-space:pre;">┌ ${fmt(e[0])}  ${fmt(e[4])}  ${fmt(e[8])} ┐
│ ${fmt(e[1])}  ${fmt(e[5])}  ${fmt(e[9])} │
└ ${fmt(e[2])}  ${fmt(e[6])}  ${fmt(e[10])} ┘</div>
    <div style="margin-top:6px;font-size:12px;">
      det(M) = <span style="color:#4ade80;font-weight:bold;">${det.toFixed(2)}</span>
      <span style="color:#94a3b8;">(${detMeaning})</span>
    </div>
  `;
}

function updateSkillBarUi() {
  const inStage2 = isStage2MapActive();
  const sourceMap = inStage2 ? STAGE2_SKILL_CONFIG : SKILL_CONFIG;
  Object.entries(sourceMap).forEach(([code]) => {
    const ui = skillSlotEls[code];
    if (!ui) return;
    const cd = cooldowns[code];
    if (cd > 0) {
      ui.cdOverlay.style.display = 'flex';
      ui.cdOverlay.textContent = cd.toFixed(1) + 's';
    } else {
      ui.cdOverlay.style.display = 'none';
    }
  });
}