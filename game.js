// game.js — 總指揮官（串接 lolo.js 四波配置表 + 第 5 波 Boss 降臨與自動血月 + 三階段 Boss 戰）

import { buildGiantRuinsWorld, toggleBloodMoon, updateWorldWeather } from './world.js';
import { createByronPlayer, startByronRoll, updateByronAnimation } from './player.js';
import { updateEnemies, getBossModel, setCurrentWave, spawnWave5Boss } from './enemies.js';
import {
  initLoloSpawns,
  updateLolo,
  getWaveStatus,
  setOnAllWavesCleared,
  skipToNextLoloWave
} from './lolo.js';
import { initBulletLoader, shootBullet, updateBullets } from './weapon.js';
import { initSkills, triggerSkill, resetAllMatrices, updateSkills } from './skills.js';
import {
  initBossBattle,
  updateBossBattle,
  applySkillToBossCrystals,
  setStage3AimProvider,
  spawnStage3TestTraces,
  isBossStage3Locked,
  getBossBattleState
} from './boss_battle.js';
import { initAudio, playRollSound, playSkillSound } from './audio.js';
import { isStage2MapActive, getStage2FloorY, transformBulletDirXZ } from './stage2_map.js';

// 1. 初始化場景與高效能渲染器（初始即套用陰霾古遺跡霧氣色調）
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2d3746);
scene.fog = new THREE.FogExp2(0x2d3746, 0.0056);

const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.5, 1500);
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance'
});
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.outputEncoding = THREE.sRGBEncoding;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);

// 2. 光照系統（陰雲微光）
const hemiLight = new THREE.HemisphereLight(0x4b5c73, 0x181d22, 0.50);
scene.add(hemiLight);

const dirLight = new THREE.DirectionalLight(0x889cb8, 0.62);
dirLight.position.set(80, 140, 60);
dirLight.castShadow = true;
dirLight.shadow.mapSize.width = 1024;
dirLight.shadow.mapSize.height = 1024;
const d = 100;
dirLight.shadow.camera.left = -d;
dirLight.shadow.camera.right = d;
dirLight.shadow.camera.top = d;
dirLight.shadow.camera.bottom = -d;
dirLight.shadow.camera.near = 20;
dirLight.shadow.camera.far = 300;
scene.add(dirLight);

// 3. 左上角波次 HUD（同步讀取 lolo.js 的 1~4 波狀態，第 4 波清場後切入第 5 波 Boss）
const BOSS_WAVE = 5;
let currentWave = 1;
let waveSystemReady = false;
let isBloodMoonActive = false;

let wavePanelEl = null;
let waveTitleEl = null;
let waveSubEl = null;
let waveProgressFillEl = null;

function initWaveUi() {
  if (document.getElementById('wave-hud-panel')) return;
  const panel = document.createElement('div');
  panel.id = 'wave-hud-panel';
  Object.assign(panel.style, {
    position: 'fixed',
    top: '16px',
    left: '20px',
    width: '240px',
    padding: '10px 14px',
    background: 'rgba(15, 23, 42, 0.88)',
    border: '1px solid rgba(56, 189, 248, 0.6)',
    borderRadius: '10px',
    color: '#f8fafc',
    fontFamily: 'sans-serif',
    zIndex: '12',
    pointerEvents: 'none',
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.45)'
  });
  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
      <span id="wave-hud-title" style="font-weight:bold;font-size:14px;color:#38bdf8;">WAVE 1 / ${BOSS_WAVE}</span>
      <span style="font-size:11px;color:#94a3b8;">[N] 跳波</span>
    </div>
    <div style="width:100%;height:7px;background:#1e293b;border-radius:4px;overflow:hidden;margin-bottom:6px;">
      <div id="wave-progress-fill" style="width:100%;height:100%;background:linear-gradient(90deg,#0284c7,#38bdf8);transition:width 0.2s;"></div>
    </div>
    <div id="wave-hud-sub" style="font-size:12px;color:#cbd5e1;">等待地圖載入...</div>
  `;
  document.body.appendChild(panel);
  wavePanelEl = panel;
  waveTitleEl = document.getElementById('wave-hud-title');
  waveProgressFillEl = document.getElementById('wave-progress-fill');
  waveSubEl = document.getElementById('wave-hud-sub');
}

function enterWave5Boss() {
  if (currentWave >= BOSS_WAVE) return;
  currentWave = BOSS_WAVE;
  scene.userData.wave = BOSS_WAVE;
  setCurrentWave(BOSS_WAVE);
  spawnWave5Boss();

  // 第五波自動開啟血月（若尚未開啟則自動切換）
  if (!isBloodMoonActive) {
    isBloodMoonActive = toggleBloodMoon();
  }

  updateWaveHud();
}

function updateWaveHud() {
  if (!wavePanelEl) return;

  const status = getWaveStatus();
  if (status.isBossReady && currentWave < BOSS_WAVE) {
    enterWave5Boss();
  }

  if (currentWave >= BOSS_WAVE) {
    const bossBattle = getBossBattleState();
    wavePanelEl.style.borderColor = 'rgba(239, 68, 68, 0.8)';
    waveTitleEl.style.color = '#f87171';
    waveTitleEl.textContent = `WAVE ${BOSS_WAVE} / ${BOSS_WAVE}【首領戰】`;
    waveProgressFillEl.style.background = 'linear-gradient(90deg, #991b1b, #ef4444)';
    waveProgressFillEl.style.width = `${Math.max(0, (bossBattle.hp / bossBattle.maxHp) * 100)}%`;
    waveSubEl.textContent = bossBattle.isDead
      ? '🏆 第 5 波首領已擊破！'
      : '血月降臨・矩陣巨岩領主來襲（按 B 可傳送至面前）';
    return;
  }

  const displayWave = Math.max(1, status.currentWave || currentWave);
  currentWave = displayWave;
  scene.userData.wave = currentWave;
  setCurrentWave(currentWave);

  const aliveMinions = minions.filter((m) => m?.userData && !m.userData.isDead && m.userData.hp > 0).length;

  wavePanelEl.style.borderColor = 'rgba(56, 189, 248, 0.6)';
  waveTitleEl.style.color = '#38bdf8';
  waveTitleEl.textContent = `WAVE ${displayWave} / ${BOSS_WAVE}`;
  waveProgressFillEl.style.background = 'linear-gradient(90deg, #0284c7, #38bdf8)';

  if (status.isAllWavesCleared) {
    waveProgressFillEl.style.width = '100%';
    waveSubEl.innerHTML = `<span style="color:#facc15;">四波清場！</span> 首領即將降臨...`;
  } else if (status.isWaitingNextWave) {
    waveProgressFillEl.style.width = '100%';
    waveSubEl.innerHTML = `<span style="color:#4ade80;">第 ${displayWave} 波清空！</span> 即將進入第 ${displayWave + 1} 波`;
  } else {
    waveProgressFillEl.style.width = `${Math.min(100, Math.max(8, aliveMinions * 14))}%`;
    waveSubEl.textContent =
      displayWave === 4
        ? `剩餘敵人：${aliveMinions}（清場後第 5 波 Boss 降臨）`
        : `剩餘敵人：${aliveMinions}（第 5 波首領登場）`;
  }
}

initWaveUi();

// 4. 呼叫各模組初始化
const obstacles = [];
const groundMeshes = [];
const caveSpawners = [];
const minions = [];
const arenaCenterPos = new THREE.Vector3();
const gltfLoader = new THREE.GLTFLoader();

const { player, byronRig } = createByronPlayer(scene, gltfLoader);
initBulletLoader(gltfLoader);
initSkills();
initBossBattle();
initAudio();

// 綁定第四波清場後自動進入第五波 Boss
setOnAllWavesCleared(enterWave5Boss);
window.addEventListener('lolo:bossReady', enterWave5Boss);

const bossMonster = buildGiantRuinsWorld(
  scene,
  gltfLoader,
  obstacles,
  groundMeshes,
  caveSpawners,
  (spawnPos) => {
    player.position.set(spawnPos.x, spawnPos.y, spawnPos.z);
    arenaCenterPos.copy(spawnPos);
    initLoloSpawns(spawnPos, caveSpawners, minions);
    waveSystemReady = true;
    updateWaveHud();
  }
);

// 保底啟動：若地圖未觸發回呼，1.5 秒後允許波次系統啟動
setTimeout(() => {
  if (!waveSystemReady) {
    waveSystemReady = true;
  }
}, 1500);

// 5. 鍵盤與滑鼠操作與共用向量
const keys = {};
let yaw = 0;
let pitch = 0.26;
let dashCooldown = 0;
let dashTimer = 0;

setStage3AimProvider(() => ({
  x: -Math.sin(yaw),
  z: -Math.cos(yaw)
}));

const _playerBox = new THREE.Box3();
const _boxMin = new THREE.Vector3();
const _boxMax = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _moveDir = new THREE.Vector3();
const _rollDir = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _rayOrigin = new THREE.Vector3();

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;

  if (e.code === 'Space' && dashCooldown <= 0) {
    dashTimer = 0.46;
    dashCooldown = 0.85;
    startByronRoll(byronRig, 0.46);
    playRollSound();

    _forward.set(-Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
    _right.crossVectors(_forward, _upAxis).normalize();
    _rollDir.set(0, 0, 0);

    if (keys['KeyW']) _rollDir.add(_forward);
    if (keys['KeyS']) _rollDir.sub(_forward);
    if (keys['KeyD']) _rollDir.add(_right);
    if (keys['KeyA']) _rollDir.sub(_right);

    if (_rollDir.lengthSq() > 0) {
      _rollDir.normalize();
    } else {
      _rollDir.copy(_forward);
    }
  }

  if (e.code === 'KeyM') {
    isBloodMoonActive = toggleBloodMoon();
  }

  // 按 N 跳到下一波（1 → 2 → 3 → 4 → 第 5 波 Boss + 血月）
  if (e.code === 'KeyN' && !e.repeat && currentWave < BOSS_WAVE) {
    waveSystemReady = true;
    skipToNextLoloWave(scene, caveSpawners, minions, enterWave5Boss);
    updateWaveHud();
  }

  // 按 B / P / K 直接測試 Boss 時，同步推進到第 5 波並開啟血月
  if ((e.code === 'KeyB' || e.code === 'KeyP' || e.code === 'KeyK') && currentWave < BOSS_WAVE) {
    waveSystemReady = true;
    enterWave5Boss();
  }

  if (e.code === 'KeyQ' || e.code === 'KeyE' || e.code === 'KeyR' || e.code === 'KeyF') {
    if (isBossStage3Locked()) return;

    triggerSkill(e.code, scene, player, yaw, minions, bossMonster);
    playSkillSound(e.code);
    applySkillToBossCrystals(scene, player, yaw);
  }

  if (e.code === 'KeyT') {
    if (isBossStage3Locked()) return;
    resetAllMatrices(minions, bossMonster);
    playSkillSound('KeyT');
  }
});
window.addEventListener('keyup', (e) => (keys[e.code] = false));

renderer.domElement.addEventListener('click', () => {
  if (document.pointerLockElement !== renderer.domElement) {
    renderer.domElement.requestPointerLock();
  } else {
    const fired = shootBullet(scene, player, yaw, byronRig);

    if (fired && isBossStage3Locked()) {
      const rawDirX = -Math.sin(yaw);
      const rawDirZ = -Math.cos(yaw);
      const transformed = transformBulletDirXZ(rawDirX, rawDirZ);
      spawnStage3TestTraces(
        scene,
        { x: player.position.x, y: player.position.y + 1.4, z: player.position.z },
        { x: rawDirX, z: rawDirZ },
        transformed
      );
    }
  }
});

window.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === renderer.domElement) {
    yaw -= e.movementX * 0.0025;
    pitch = Math.max(0.05, Math.min(1.1, pitch + e.movementY * 0.002));
  }
});

let wasStage2Active = false;
let savedStage1Obstacles = [];

function syncStage2CollisionState() {
  const active = isStage2MapActive();
  if (active && !wasStage2Active) {
    savedStage1Obstacles = [...obstacles];
    obstacles.length = 0;
  } else if (!active && wasStage2Active) {
    obstacles.length = 0;
    obstacles.push(...savedStage1Obstacles);
    savedStage1Obstacles = [];
  }
  wasStage2Active = active;
}

function checkCollisionAt(x, y, z) {
  if (isStage2MapActive()) return false;

  _boxMin.set(x - 0.6, y + 0.3, z - 0.6);
  _boxMax.set(x + 0.6, y + 2.2, z + 0.6);
  _playerBox.set(_boxMin, _boxMax);

  for (let i = 0; i < obstacles.length; i++) {
    if (_playerBox.intersectsBox(obstacles[i])) {
      return true;
    }
  }
  return false;
}

// 6. 主遊戲迴圈
const clock = new THREE.Clock();
const posDisplay = document.getElementById('pos-display');
const zoneDisplay = document.getElementById('zone-display');
const downRaycaster = new THREE.Raycaster();
downRaycaster.near = 0;
downRaycaster.far = 50;
const downDir = new THREE.Vector3(0, -1, 0);

let frameCount = 0;
let fpsTimer = 0;
let currentFps = 60;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.getElapsedTime();

  frameCount++;
  fpsTimer += dt;
  if (fpsTimer >= 0.5) {
    currentFps = Math.round(frameCount / fpsTimer);
    frameCount = 0;
    fpsTimer = 0;
  }

  _forward.set(-Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
  _right.crossVectors(_forward, _upAxis).normalize();
  _moveDir.set(0, 0, 0);

  if (keys['KeyW']) _moveDir.add(_forward);
  if (keys['KeyS']) _moveDir.sub(_forward);
  if (keys['KeyD']) _moveDir.add(_right);
  if (keys['KeyA']) _moveDir.sub(_right);

  const isMoving = _moveDir.lengthSq() > 0;
  if (isMoving) {
    _moveDir.normalize();
    player.rotation.y = Math.atan2(-_moveDir.x, -_moveDir.z);
  }

  const activeBoss = getBossModel();
  const isRollInvincible = dashTimer > 0.12;
  const aimDirXZ = { x: -Math.sin(yaw), z: -Math.cos(yaw) };

  updateByronAnimation(player, byronRig, isMoving, dt, elapsed);
  updateBullets(scene, minions, activeBoss, player, isRollInvincible, dt);
  updateEnemies(scene, player, minions, bossMonster, caveSpawners, dt, elapsed, currentWave);

  if (waveSystemReady && !isStage2MapActive()) {
    updateLolo(scene, player, minions, caveSpawners, dt, elapsed, enterWave5Boss);
    updateWaveHud();
  }

  updateSkills(scene, minions, bossMonster, dt);
  updateWorldWeather(scene, player, hemiLight, dirLight, dt, elapsed);

  updateBossBattle(scene, player, activeBoss, dt, elapsed, isRollInvincible, obstacles, arenaCenterPos, aimDirXZ);
  syncStage2CollisionState();

  if (dashCooldown > 0) dashCooldown -= dt;
  let speed = 15;
  if (dashTimer > 0) {
    const rollRatio = dashTimer / 0.46;
    speed = 12 + 26 * rollRatio;
    dashTimer -= dt;
    _moveDir.copy(_rollDir);
    player.rotation.y = Math.atan2(-_rollDir.x, -_rollDir.z);
  }

  const nextX = player.position.x + _moveDir.x * speed * dt;
  if (!checkCollisionAt(nextX, player.position.y, player.position.z)) {
    player.position.x = nextX;
  }

  const nextZ = player.position.z + _moveDir.z * speed * dt;
  if (!checkCollisionAt(player.position.x, player.position.y, nextZ)) {
    player.position.z = nextZ;
  }

  if (isStage2MapActive()) {
    const floorY = getStage2FloorY();
    if (player.position.y < floorY) {
      player.position.y = floorY;
    } else {
      player.position.y += (floorY - player.position.y) * 15 * dt;
    }
  } else if (groundMeshes.length > 0) {
    _rayOrigin.set(player.position.x, player.position.y + 20, player.position.z);
    downRaycaster.set(_rayOrigin, downDir);
    const hits = downRaycaster.intersectObjects(groundMeshes, true);
    if (hits.length > 0) {
      const groundY = hits[0].point.y;
      player.position.y += (groundY - player.position.y) * 15 * dt;
    }
  }

  const camDist = 9.5;
  camera.position.set(
    player.position.x + Math.sin(yaw) * camDist * Math.cos(pitch),
    player.position.y + 2.2 + Math.sin(pitch) * camDist,
    player.position.z + Math.cos(yaw) * camDist * Math.cos(pitch)
  );
  camera.lookAt(player.position.x, player.position.y + 1.6, player.position.z);

  if (posDisplay) {
    posDisplay.textContent = `FPS: ${currentFps} | 位置: (${player.position.x.toFixed(1)}, ${player.position.y.toFixed(1)}, ${player.position.z.toFixed(1)})`;
  }
  if (zoneDisplay) {
    if (isBossStage3Locked()) {
      zoneDisplay.textContent = '區域: Stage 3 特徵向量最後一擊 (左鍵測試 / 長按 F 蓄力 3 秒)';
    } else if (isStage2MapActive()) {
      zoneDisplay.textContent = '區域: Stage 2 線性變換虛空領域';
    } else if (isBloodMoonActive) {
      zoneDisplay.textContent = `第 ${currentWave}/${BOSS_WAVE} 波 | 天氣: 血月降臨 (按 M 切換)`;
    } else {
      zoneDisplay.textContent = `區域: 遺跡探索區 (第 ${currentWave}/${BOSS_WAVE} 波 | 按 M 切換血月)`;
    }
  }

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();