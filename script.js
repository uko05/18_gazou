// script.js
// 画像切り抜き連番保存ツール。
// 指定したW×Hに画像を切り抜いて、フォルダを選択してあれば連番ファイル名で
// 直接そこへ書き込み(File System Access API)、対応ブラウザでなければ
// 通常のダウンロードにフォールバックする。

const targetWidthInput  = document.getElementById('target-width');
const targetHeightInput = document.getElementById('target-height');

const fileInput   = document.getElementById('file-input');
const loadBtn      = document.getElementById('load-btn');
const noImageHint = document.getElementById('no-image-hint');

const cropSection  = document.getElementById('crop-section');
const cropStage    = document.getElementById('crop-stage');
const cropFrame    = document.getElementById('crop-frame');
const cropImg      = document.getElementById('crop-img');
const cropGhostImg = document.getElementById('crop-ghost-img');
const zoomSlider   = document.getElementById('zoom-slider');

const pickFolderBtn      = document.getElementById('pick-folder-btn');
const folderNameDisplay  = document.getElementById('folder-name-display');
const folderMsg          = document.getElementById('folder-msg');
const fsapiWarning       = document.getElementById('fsapi-warning');
const filenameInput      = document.getElementById('filename-input');
const extSelect          = document.getElementById('ext-select');
const nextFilenamePreview = document.getElementById('next-filename-preview');
const saveBtn      = document.getElementById('save-btn');
const saveMsg      = document.getElementById('save-msg');

const clampToggle    = document.getElementById('clamp-toggle');
const fillGapToggle  = document.getElementById('fill-gap-toggle');
// 連番を付けるか(2026-12-12 追加)。オフなら「入力した名前.拡張子」で保存する
const seqToggle      = document.getElementById('seq-toggle');
const fillGapRow     = document.getElementById('fill-gap-row');
const filenameLabel  = document.getElementById('filename-label');
const sizeHistoryRow = document.getElementById('size-history-row');
const folderHistoryRow   = document.getElementById('folder-history-row');
const filenameHistoryRow = document.getElementById('filename-history-row');

// ===== 画像の状態 =====
let nativeImg = null;
let scale = 1, offsetX = 0, offsetY = 0, minScale = 0.01;
let frameW = 0, frameH = 0, peek = 0;

// ===== 画像の回転(2026-11-05追加) =====
// angleDeg: 時計回りの角度。offsetX/offsetY は「回転した画像がすっぽり入る四角(外接矩形)」の左上の位置。
// 回転していない時(0°)は外接矩形 = 画像そのものなので、これまでの計算と全く同じになる。
let angleDeg = 0;
const rotateToggle = document.getElementById('rotate-toggle');
const rotateBox    = document.getElementById('rotate-box');
const rotateSlider = document.getElementById('rotate-slider');
const rotateNumber = document.getElementById('rotate-number');

function angleRad() { return angleDeg * Math.PI / 180; }
// 回転した画像の外接矩形の大きさ(元画像のピクセル単位)
function rotatedBox() {
  const c = Math.abs(Math.cos(angleRad())), s = Math.abs(Math.sin(angleRad()));
  const w = nativeImg.width, h = nativeImg.height;
  return { bw: w * c + h * s, bh: w * s + h * c };
}
// 枠が回転した画像の内側にすっぽり収まる最小のズーム(0°なら今まで通り「画像が枠を覆う」最小ズーム)
function computeMinScale() {
  const c = Math.abs(Math.cos(angleRad())), s = Math.abs(Math.sin(angleRad()));
  return Math.max((frameW * c + frameH * s) / nativeImg.width, (frameW * s + frameH * c) / nativeImg.height);
}
function updateZoomSliderRange() {
  zoomSlider.min   = minScale.toFixed(4);
  zoomSlider.max   = (minScale * MAX_ZOOM).toFixed(4);
  zoomSlider.step  = (minScale / 100).toFixed(6);
  zoomSlider.value = scale;
}

// ===== フォルダ保存(File System Access API)の状態 =====
let dirHandle = null;
const HAS_FS_API = 'showDirectoryPicker' in window;
// フォルダを選べないブラウザ向けの、このページを開いている間だけのフォールバック連番
// (テンプレート名+拡張子の組み合わせごとに別カウントを持つ)
const fallbackCounts = new Map();

if (!HAS_FS_API) {
  pickFolderBtn.disabled = true;
  pickFolderBtn.textContent = 'フォルダへの直接保存は非対応（ダウンロードで保存されます）';
  fsapiWarning.classList.remove('hidden');
}

// ===== 入力値の保持(localStorage) =====
// フォルダ選択(dirHandle)は別途IndexedDBで扱う(後述)。ここでは単純な文字列項目のみ。
// 履歴(サイズ・保存先フォルダ・ファイル名)を残す件数(2026-11-16に3→10)
const HISTORY_MAX = 10;

const LS_KEYS = {
  targetW:  'gazouTool_targetW',
  targetH:  'gazouTool_targetH',
  filename: 'gazouTool_filename',
  ext:      'gazouTool_ext',
  clamp:    'gazouTool_clampEnabled',
  fillGap:  'gazouTool_fillGap',
  seqOff:   'gazouTool_seqOff',
  previewSize: 'gazouTool_previewSize',
  sizeHistory: 'gazouTool_sizeHistory',
  filenameHistory: 'gazouTool_filenameHistory',
};

// 範囲外(画像が無い部分)を選べないようにするかどうか。デフォルトはON
// (これまでの挙動のまま)。OFFにすると、枠内に画像の無い透明な部分が
// 入る位置まで自由にドラッグ/ズームできるようになる。
let clampEnabled = true;

function restoreSavedInputs() {
  try {
    const w   = localStorage.getItem(LS_KEYS.targetW);
    const h   = localStorage.getItem(LS_KEYS.targetH);
    const fn  = localStorage.getItem(LS_KEYS.filename);
    const ext = localStorage.getItem(LS_KEYS.ext);
    const clamp = localStorage.getItem(LS_KEYS.clamp);
    if (fillGapToggle) fillGapToggle.checked = localStorage.getItem(LS_KEYS.fillGap) === 'true';
    if (seqToggle) seqToggle.checked = localStorage.getItem(LS_KEYS.seqOff) !== 'true';
    const ps = localStorage.getItem(LS_KEYS.previewSize);
    const psRadio = ps && document.querySelector(`input[name="preview-size"][value="${ps}"]`);
    if (psRadio) psRadio.checked = true;
    if (w)  targetWidthInput.value  = w;
    if (h)  targetHeightInput.value = h;
    if (fn) filenameInput.value     = fn;
    if (ext && [...extSelect.options].some((o) => o.value === ext)) extSelect.value = ext;
    if (clamp !== null) {
      clampEnabled = clamp !== 'false';
      clampToggle.checked = clampEnabled;
    }
  } catch (e) {
    // プライベートブラウジング等でlocalStorageが使えない場合は諦めて既定値のまま
  }
}

function saveInput(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {}
}

restoreSavedInputs();
applySeqMode();

clampToggle.addEventListener('change', () => {
  clampEnabled = clampToggle.checked;
  saveInput(LS_KEYS.clamp, String(clampEnabled));
  if (nativeImg) applyTransform();
});

// ===== よく使うサイズの履歴(最大10件、重複無し、保存成功時に記録。2026-11-16に3件→10件) =====
function loadSizeHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEYS.sizeHistory) || '[]');
    return Array.isArray(raw) ? raw.filter((e) => e && Number.isFinite(e.w) && Number.isFinite(e.h)) : [];
  } catch (e) {
    return [];
  }
}
function saveSizeHistoryToStorage() {
  try { localStorage.setItem(LS_KEYS.sizeHistory, JSON.stringify(sizeHistory)); } catch (e) {}
}
let sizeHistory = loadSizeHistory();

function renderSizeHistoryButtons() {
  sizeHistoryRow.innerHTML = '';
  sizeHistory.forEach(({ w, h }) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary-btn size-history-btn';
    btn.textContent = `${w}×${h}`;
    btn.addEventListener('click', () => {
      targetWidthInput.value = w;
      targetHeightInput.value = h;
      saveInput(LS_KEYS.targetW, w);
      saveInput(LS_KEYS.targetH, h);
      if (nativeImg) initCropFrame();
    });
    sizeHistoryRow.appendChild(btn);
  });
  sizeHistoryRow.classList.toggle('hidden', sizeHistory.length === 0);
}

// 実際に保存に使ったサイズだけを「使った」記録として履歴に積む
// (入力中の値ではなく、保存成功時に呼ぶ)。同じサイズが既にあれば
// 重複させず先頭に移動するだけにする。
function recordSizeUsed(w, h) {
  sizeHistory = sizeHistory.filter((e) => !(e.w === w && e.h === h));
  sizeHistory.unshift({ w, h });
  sizeHistory = sizeHistory.slice(0, HISTORY_MAX);
  saveSizeHistoryToStorage();
  renderSizeHistoryButtons();
}

renderSizeHistoryButtons();

// ===== 出力サイズ変更 =====
[targetWidthInput, targetHeightInput].forEach((el) => {
  el.addEventListener('change', () => {
    saveInput(el === targetWidthInput ? LS_KEYS.targetW : LS_KEYS.targetH, el.value);
    if (nativeImg) initCropFrame();
  });
});

// ===== 画像読み込み =====
loadBtn.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => loadImageFromDataUrl(reader.result);
  reader.readAsDataURL(file);
  fileInput.value = '';
});

// ===== クリップボードから読み込み(2026-12-12 追加) =====
// ボタンは navigator.clipboard.read() を使う(https で動く。file:// や非対応ブラウザでは
// Ctrl+V の貼り付けを案内する)。Ctrl+V はページのどこでも受け付ける(入力欄で文字を
// 貼るときは画像が無いので邪魔しない)。
const pasteBtn = document.getElementById('paste-btn');
const pasteMsg = document.getElementById('paste-msg');

function showPasteMsg(text) {
  pasteMsg.textContent = text;
  pasteMsg.classList.toggle('hidden', !text);
}

function loadImageFromBlob(blob) {
  showPasteMsg('');
  const reader = new FileReader();
  reader.onload = () => loadImageFromDataUrl(reader.result);
  reader.readAsDataURL(blob);
}

pasteBtn.addEventListener('click', async () => {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    showPasteMsg('このブラウザではボタンから読み込めません。Ctrl+V で貼り付けてください');
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) {
        loadImageFromBlob(await item.getType(type));
        return;
      }
    }
    showPasteMsg('クリップボードに画像がありません');
  } catch (err) {
    console.error('[gazou] clipboard read failed', err);
    showPasteMsg('クリップボードを読めませんでした。ブラウザの許可を確認するか、Ctrl+V で貼り付けてください');
  }
});

document.addEventListener('paste', (e) => {
  const items = e.clipboardData ? Array.from(e.clipboardData.items) : [];
  const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
  if (!imgItem) return;
  const blob = imgItem.getAsFile();
  if (!blob) return;
  e.preventDefault();
  loadImageFromBlob(blob);
});

function loadImageFromDataUrl(dataUrl) {
  const img = new Image();
  img.onload = () => {
    nativeImg = img;
    // 前の保存の後片付けが止まっていても、新しい画像ではかならず保存できるようにする
    saveBtn.disabled = false;
    saveMsg.textContent = '';
    saveMsg.classList.remove('ok', 'error');
    noImageHint.classList.add('hidden');
    cropSection.classList.remove('hidden');
    initCropFrame();
    updateNextFilenamePreview();
  };
  img.src = dataUrl;
}

// ===== 切り抜きフレームの初期化 =====
// 調整画面(④)の大きさ。小=今までの420px、中・大はページ幅を超えて広げる(2026-10-11追加)。
// 画面の横幅に収まらない時は、収まる大きさまで自動で小さくする。
const PREVIEW_SIZES = { s: 420, m: 640, l: 900 };
function getPreviewMax() {
  const checked = document.querySelector('input[name="preview-size"]:checked');
  const want = PREVIEW_SIZES[checked?.value] || PREVIEW_SIZES.s;
  // はみ出し表示(peek、最大60px×左右)と余白の分を引いた、画面に収まる幅
  const fitW = Math.max(200, window.innerWidth - 32 - 120);
  // 縦長の出力サイズでも、枠全体が画面の高さに収まるように(はみ出し表示と少しの余白の分を引く)
  const fitH = Math.max(200, window.innerHeight - 140);
  return { want, fitW, fitH };
}

function computeFrameSize() {
  const targetW = Math.max(1, parseInt(targetWidthInput.value, 10) || 1);
  const targetH = Math.max(1, parseInt(targetHeightInput.value, 10) || 1);
  const { want, fitW, fitH } = getPreviewMax();
  // 小は今まで通り出力サイズより大きくは表示しない。中・大は小さい出力サイズでも大きく表示して調整しやすくする
  const upscaleCap = want === PREVIEW_SIZES.s ? 1 : Infinity;
  const ratio = Math.min(want / targetW, want / targetH, fitW / targetW, fitH / targetH, upscaleCap);
  frameW = Math.round(targetW * ratio);
  frameH = Math.round(targetH * ratio);
  // 枠の外側にうっすら見せる「はみ出し」の幅。枠が中央に来るよう
  // ステージのサイズを枠+この分だけ大きくする(crop-stageはflexで中央寄せ)。
  // 正方形に近い枠だとページ幅(mainのmax-width:560px)をはみ出しやすいので上限を設ける。
  peek = Math.min(60, Math.round(Math.min(frameW, frameH) * 0.2));
  cropFrame.style.width  = frameW + 'px';
  cropFrame.style.height = frameH + 'px';
  cropStage.style.width  = (frameW + peek * 2) + 'px';
  cropStage.style.height = (frameH + peek * 2) + 'px';
}

// 画像がフレームを常に埋めるように(すき間が出ないように)最小ズームを決め、
// 初期状態はその最小ズームで中央寄せする。
// ズームの上限(画像が枠にぴったり収まる大きさの何倍まで)と、ホイール1回分の拡大率。
// 2026-10-11: 実際は1〜2回分しか拡大しないので、上限を10倍→3倍に下げ、その分ホイール1回の
// 拡大を細かくした(1.09倍→1.04倍。端から端までのホイール回数はほぼ同じ)。
const MAX_ZOOM = 3;
const WHEEL_ZOOM_STEP = 1.04;

function initCropFrame() {
  computeFrameSize();
  minScale = computeMinScale();
  scale = minScale;
  const { bw, bh } = rotatedBox();
  offsetX = (frameW - bw * scale) / 2;
  offsetY = (frameH - bh * scale) / 2;
  updateZoomSliderRange();
  applyTransform();
}

// 調整画面の大きさだけを変える(ズームと位置は見た目の割合のまま引き継ぐ)
function resizeCropFrameKeepView() {
  if (!nativeImg) { computeFrameSize(); return; }
  const oldW = frameW;
  computeFrameSize();
  const f = frameW / oldW;
  if (!isFinite(f) || f === 1) { applyTransform(); return; }
  minScale = computeMinScale();
  scale *= f;
  offsetX *= f;
  offsetY *= f;
  updateZoomSliderRange();
  applyTransform();
}

document.querySelectorAll('input[name="preview-size"]').forEach((r) => {
  r.addEventListener('change', () => {
    saveInput(LS_KEYS.previewSize, r.value);
    resizeCropFrameKeepView();
  });
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(resizeCropFrameKeepView, 200);
});

// 画像の外側(透明になる領域)が枠内に入らないよう、offsetX/offsetYを
// 「画像がフレームを常に覆っている」範囲にクランプする。
// (minScaleにより画像はフレーム以上のサイズになるので、通常はimgW>=frameW/
// imgH>=frameHだが、念のため逆のケースも中央寄せで吸収しておく)
// 回転している時は、枠の4つの角がすべて回転した画像の内側に入るよう、画像の中心の位置を制限する。
// (画像の向きにそろえた座標で見ると、中心が動ける範囲はただの四角になる)
function clampOffsets() {
  if (!clampEnabled) return;
  if (angleDeg !== 0) {
    const { bw, bh } = rotatedBox();
    const cos = Math.cos(angleRad()), sin = Math.sin(angleRad());
    const W = nativeImg.width * scale, H = nativeImg.height * scale;
    const px = offsetX + bw * scale / 2, py = offsetY + bh * scale / 2;
    const toImg = (x, y) => [x * cos + y * sin, -x * sin + y * cos];
    const corners = [[0, 0], [frameW, 0], [0, frameH], [frameW, frameH]].map(([x, y]) => toImg(x, y));
    const us = corners.map((q) => q[0]), vs = corners.map((q) => q[1]);
    const clampRange = (val, lo, hi) => lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, val));
    let [u, v] = toImg(px, py);
    u = clampRange(u, Math.max(...us) - W / 2, Math.min(...us) + W / 2);
    v = clampRange(v, Math.max(...vs) - H / 2, Math.min(...vs) + H / 2);
    const nx = u * cos - v * sin, ny = u * sin + v * cos;
    offsetX = nx - bw * scale / 2;
    offsetY = ny - bh * scale / 2;
    return;
  }
  const imgW = nativeImg.width  * scale;
  const imgH = nativeImg.height * scale;
  offsetX = imgW <= frameW ? (frameW - imgW) / 2 : Math.min(0, Math.max(frameW - imgW, offsetX));
  offsetY = imgH <= frameH ? (frameH - imgH) / 2 : Math.min(0, Math.max(frameH - imgH, offsetY));
}

function applyTransform() {
  clampOffsets();
  // 画像は中心を軸に回転させて表示する。外接矩形の左上(offsetX/Y)から、画像の左上の位置を出す
  const { bw, bh } = rotatedBox();
  const imgLeft = offsetX + (bw - nativeImg.width)  * scale / 2;
  const imgTop  = offsetY + (bh - nativeImg.height) * scale / 2;
  const rot = angleDeg ? `rotate(${angleDeg}deg)` : '';
  cropImg.src = nativeImg.src;
  cropImg.style.width  = (nativeImg.width  * scale) + 'px';
  cropImg.style.height = (nativeImg.height * scale) + 'px';
  cropImg.style.left   = imgLeft + 'px';
  cropImg.style.top    = imgTop + 'px';
  cropImg.style.transformOrigin = '50% 50%';
  cropImg.style.transform = rot;

  // ゴースト画像はcrop-imgと全く同じ拡大率・位置だが、crop-stage基準
  // (枠の左上はステージから常にpeek分オフセットしている)で配置する。
  cropGhostImg.src = nativeImg.src;
  cropGhostImg.style.width  = (nativeImg.width  * scale) + 'px';
  cropGhostImg.style.height = (nativeImg.height * scale) + 'px';
  cropGhostImg.style.left   = (peek + imgLeft) + 'px';
  cropGhostImg.style.top    = (peek + imgTop) + 'px';
  cropGhostImg.style.transformOrigin = '50% 50%';
  cropGhostImg.style.transform = rot;
}

// 角度を変える。画像の中心の位置と、ズームの「最小からの倍率」はそのまま引き継ぐ
function setAngle(deg) {
  deg = Math.round(Math.max(-180, Math.min(180, deg)) * 10) / 10;
  if (!nativeImg) { angleDeg = deg; return; }
  const old = rotatedBox();
  const cx = offsetX + old.bw * scale / 2, cy = offsetY + old.bh * scale / 2;
  const zoomRatio = scale / minScale;
  angleDeg = deg;
  minScale = computeMinScale();
  scale = minScale * zoomRatio;
  const now = rotatedBox();
  offsetX = cx - now.bw * scale / 2;
  offsetY = cy - now.bh * scale / 2;
  updateZoomSliderRange();
  applyTransform();
}

function showAngle(deg) {
  rotateSlider.value = deg;
  rotateNumber.value = deg;
}
// チェックを外すと 0° で表示する(角度の値は残しておき、もう一度チェックすると戻る)
rotateToggle.addEventListener('change', () => {
  rotateBox.classList.toggle('hidden', !rotateToggle.checked);
  setAngle(rotateToggle.checked ? (parseFloat(rotateSlider.value) || 0) : 0);
});
rotateSlider.addEventListener('input', () => {
  rotateNumber.value = rotateSlider.value;
  setAngle(+rotateSlider.value);
});
rotateNumber.addEventListener('change', () => {
  const deg = Math.max(-180, Math.min(180, parseFloat(rotateNumber.value) || 0));
  showAngle(deg);
  setAngle(deg);
});
document.querySelectorAll('.rotate-step-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    let deg = (parseFloat(rotateSlider.value) || 0) + Number(btn.dataset.step);
    // -180〜180 の範囲に回り込ませる(例: 170° から右に90° → -100°)
    deg = ((deg + 180) % 360 + 360) % 360 - 180;
    deg = Math.round(deg * 10) / 10;
    showAngle(deg);
    setAngle(deg);
  });
});
document.getElementById('rotate-reset-btn').addEventListener('click', () => {
  showAngle(0);
  setAngle(0);
});

function setScale(newScale) {
  const maxScale = +zoomSlider.max || minScale * MAX_ZOOM;
  newScale = Math.max(minScale, Math.min(maxScale, newScale));
  const cx = frameW / 2, cy = frameH / 2;
  offsetX = cx - (cx - offsetX) * (newScale / scale);
  offsetY = cy - (cy - offsetY) * (newScale / scale);
  scale = newScale;
  zoomSlider.value = scale;
  applyTransform();
}

// ===== ドラッグで位置移動 =====
let dragging = false, dragStart = null;
cropFrame.addEventListener('pointerdown', (e) => {
  if (!nativeImg) return;
  dragging = true;
  dragStart = { x: e.clientX - offsetX, y: e.clientY - offsetY };
  cropFrame.setPointerCapture(e.pointerId);
});
cropFrame.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  offsetX = e.clientX - dragStart.x;
  offsetY = e.clientY - dragStart.y;
  applyTransform();
});
cropFrame.addEventListener('pointerup', () => { dragging = false; });
cropFrame.addEventListener('pointercancel', () => { dragging = false; });

// ===== ホイール/スライダーでズーム =====
cropFrame.addEventListener('wheel', (e) => {
  if (!nativeImg) return;
  e.preventDefault();
  const factor = e.deltaY > 0 ? 1 / WHEEL_ZOOM_STEP : WHEEL_ZOOM_STEP;
  setScale(scale * factor);
}, { passive: false });

zoomSlider.addEventListener('input', () => setScale(+zoomSlider.value));

// ===== フォルダ選択の永続化(IndexedDB) =====
// FileSystemDirectoryHandleはstructured-cloneableなのでIndexedDBに直接保存できる。
// ただし許可(permission)はハンドルとは別にブラウザが管理しており、リロード後は
// 'granted'のままのこともあれば'prompt'に戻ることもある。'prompt'の場合は
// requestPermission()にユーザー操作(クリック)が必要なため、自動では再取得できず
// 「フォルダを選択」ボタンを押してもらうタイミングで再取得を試みる(pendingDirHandle)。
const IDB_NAME = 'gazouToolDB', IDB_STORE = 'handles', IDB_KEY = 'dirHandle', IDB_HISTORY_KEY = 'dirHistory';
let pendingDirHandle = null;

function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandleToDB(handle, key = IDB_KEY) {
  try {
    const db = await openHandleDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(handle, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.error('[gazou] save folder handle failed', e);
  }
}

async function loadDirHandleFromDB(key = IDB_KEY) {
  try {
    const db = await openHandleDB();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    console.error('[gazou] load folder handle failed', e);
    return null;
  }
}

// ページを開いた時点で前回のフォルダを復元できるか確認する。
// queryPermission()はユーザー操作なしで呼べるので、既に許可済みならボタンを押さず
// 自動復元できる。'prompt'に戻っていた場合は、ボタンを押した時に再許可を試みる。
async function restoreFolderHandle() {
  if (!HAS_FS_API) return;
  await loadFolderHistory();
  const handle = await loadDirHandleFromDB();
  if (!handle) return;
  try {
    const perm = await withTimeout(handle.queryPermission({ mode: 'readwrite' }), 1500);
    if (perm === 'granted') {
      dirHandle = handle;
      folderNameDisplay.textContent = `選択中: ${dirHandle.name}`;
    } else {
      pendingDirHandle = handle;
      folderNameDisplay.textContent = `前回のフォルダ「${handle.name}」を使うには、もう一度「フォルダを選択」を押してください`;
    }
    updateNextFilenamePreview();
  } catch (e) {
    console.error('[gazou] folder permission check failed', e);
  }
}

// ===== フォルダ選択 =====
pickFolderBtn.addEventListener('click', async () => {
  if (!HAS_FS_API) return;
  try {
    if (pendingDirHandle) {
      const perm = await pendingDirHandle.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        dirHandle = pendingDirHandle;
        pendingDirHandle = null;
        folderNameDisplay.textContent = `選択中: ${dirHandle.name}`;
        saveMsg.textContent = '';
        updateNextFilenamePreview();
        return;
      }
      // 拒否された場合: 確認を待ったあとでは選ぶ画面を出せない(押した直後の扱いが切れる)ので、
      // 次に押したときに選ぶ画面を出す
      pendingDirHandle = null;
      folderNameDisplay.textContent = '未選択（ダウンロードフォルダに保存されます）';
      showFolderMsg('前回のフォルダは使えませんでした。もう一度「フォルダを選択」を押して選んでください。', true);
      return;
    }
    showFolderMsg('');
    dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    folderNameDisplay.textContent = `選択中: ${dirHandle.name}`;
    saveMsg.textContent = '';
    await applySetForFolder(dirHandle);
    updateNextFilenamePreview();
    await saveDirHandleToDB(dirHandle);
  } catch (e) {
    // 選ぶ画面を閉じた場合は何もしない。それ以外は理由を出す
    if (!e || e.name !== 'AbortError') {
      console.warn('[gazou] pick folder failed', e);
      showFolderMsg(`フォルダを選べませんでした。もう一度押してください。（${e && e.name || 'エラー'}）`, true);
    }
  }
});

restoreFolderHandle();

// ===== よく使う保存先フォルダの履歴(最大10件、重複無し、保存成功時に記録、2026-10-09追加) =====
// フォルダのハンドルはlocalStorageに入らないので、IndexedDBに配列で保存する。
// ボタンを押した時(ユーザー操作)に許可の再取得もできるので、前回のフォルダの復元と同じ流れで使える。
// 2026-11-16: フォルダごとに「最後にそのフォルダへ保存したときの設定(ファイル名・拡張子・出力サイズ)」も
// 一緒に覚え、フォルダを選んだら(履歴のボタンでも「フォルダを選択」でも)その設定に切り替える。
// 保存形式: [{ handle, set: { filename, ext, w, h } }, ...](以前の形式=ハンドルだけの配列も読める)
let folderHistory = [];

const FOLDER_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:5px"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

async function loadFolderHistory() {
  const raw = await loadDirHandleFromDB(IDB_HISTORY_KEY);
  const list = Array.isArray(raw) ? raw : [];
  folderHistory = list
    .map((e) => (e && e.kind === 'directory' ? { handle: e, set: null } : e))
    .filter((e) => e && e.handle && e.handle.kind === 'directory');
  renderFolderHistoryButtons();
  refreshFolderPermStates();
}

function currentSaveSet() {
  return {
    filename: filenameInput.value.trim() || 'image',
    ext: extSelect.value,
    w: +targetWidthInput.value || null,
    h: +targetHeightInput.value || null,
  };
}

// フォルダに覚えておいた設定を、入力欄に入れる
function applySaveSet(set) {
  if (!set) return false;
  if (set.filename) { filenameInput.value = set.filename; saveInput(LS_KEYS.filename, set.filename); }
  if (set.ext && [...extSelect.options].some((o) => o.value === set.ext)) { extSelect.value = set.ext; saveInput(LS_KEYS.ext, set.ext); }
  let sizeChanged = false;
  if (set.w && set.h && (+targetWidthInput.value !== set.w || +targetHeightInput.value !== set.h)) {
    targetWidthInput.value = set.w; targetHeightInput.value = set.h;
    saveInput(LS_KEYS.targetW, set.w); saveInput(LS_KEYS.targetH, set.h);
    sizeChanged = true;
  }
  if (sizeChanged && nativeImg) initCropFrame();
  return true;
}

function setLabel(set) {
  if (!set) return '';
  return `${set.filename}・${set.ext ? set.ext.toUpperCase() : ''}${set.w && set.h ? `・${set.w}×${set.h}` : ''}`;
}

function renderFolderHistoryButtons() {
  folderHistoryRow.innerHTML = '';
  folderHistory.forEach((e) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary-btn size-history-btn';
    btn.innerHTML = FOLDER_SVG;
    btn.appendChild(document.createTextNode(e.handle.name));
    if (e.set) {
      const sub = document.createElement('span');
      sub.className = 'folder-set-label';
      sub.textContent = setLabel(e.set);
      btn.appendChild(sub);
      btn.title = `このフォルダを選ぶと「${setLabel(e.set)}」に切り替わります`;
    }
    btn.addEventListener('click', () => { useFolderFromHistory(e); });
    folderHistoryRow.appendChild(btn);
  });
  folderHistoryRow.classList.toggle('hidden', !HAS_FS_API || folderHistory.length === 0);
}

async function findFolderEntry(handle) {
  for (const e of folderHistory) {
    try { if ((await withTimeout(e.handle.isSameEntry(handle), 1500)) === true) return e; } catch (err) {}
  }
  return null;
}

// 「フォルダを選択」で選んだフォルダが履歴にあれば、そのフォルダの設定に切り替える
async function applySetForFolder(handle) {
  const e = await findFolderEntry(handle);
  if (e && applySaveSet(e.set)) showFolderMsg(`このフォルダで前回使った設定（${setLabel(e.set)}）に切り替えました。`);
  if (e) e.perm = 'granted';
}

// 2026-11-23 修正: Edge で履歴のボタンを押しても「未選択」のままだった。
// 2026-11-25 再修正: まだ直っていなかった。原因は2つ。
//   1. requestPermission() の確認を待つと「ボタンを押した直後」の扱いが使い切られ、
//      そのあとの showDirectoryPicker() が SecurityError で失敗していた(選ぶ画面が出ない)。
//   2. 失敗の案内をページ下の保存ボタン付近(save-msg)に出していたので、フォルダの所では何も起きないように見えた。
// 今は、ページを開いたとき(と使ったあと)に各フォルダの許可の状態を queryPermission() で調べておき、
// 押したときは待たずに1つだけ呼ぶ: 許可済み → そのまま使う / 確認が必要 → requestPermission() /
// 断られている → そのフォルダを開いた状態で選ぶ画面。確認で断られたら、次に押したときは選ぶ画面を出す。
// 案内はフォルダのすぐ下(folder-msg)に出す。
function showFolderMsg(text, isError) {
  folderMsg.textContent = text || '';
  folderMsg.className = 'form-msg' + (text && isError ? ' error' : '');
}

// Edge では queryPermission()/requestPermission() の返事がいつまでも返ってこないことがある(2026-11-26 確認)。
// 一定時間で見切りをつけ、'hang' として扱う。
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('hang'), ms))]);
}

async function refreshFolderPermStates() {
  await Promise.all(folderHistory.map(async (e) => {
    try { e.perm = await withTimeout(e.handle.queryPermission({ mode: 'readwrite' }), 1500); } catch (err) { e.perm = 'prompt'; }
  }));
}

function adoptFolder(handle, entry) {
  dirHandle = handle;
  pendingDirHandle = null;
  if (entry) entry.perm = 'granted';
  folderNameDisplay.textContent = `選択中: ${dirHandle.name}`;
  const applied = entry && applySaveSet(entry.set);
  showFolderMsg(applied ? `このフォルダで前回使った設定（${setLabel(entry.set)}）に切り替えました。` : '');
  saveMsg.textContent = '';
  saveDirHandleToDB(dirHandle);
  updateNextFilenamePreview();
}

async function pickFolderStartingAt(entry) {
  showFolderMsg(`「${entry.handle.name}」を開いた画面で「フォルダーの選択」を押してください。`);
  let handle;
  try {
    handle = await window.showDirectoryPicker({ mode: 'readwrite', startIn: entry.handle });
  } catch (err) {
    if (err && err.name === 'AbortError') { showFolderMsg(''); return; } // 選ぶ画面を閉じた
    console.warn('[gazou] showDirectoryPicker failed', err);
    showFolderMsg(`「${entry.handle.name}」を開けませんでした。もう一度押すか、「フォルダを選択」から選んでください。（${err && err.name || 'エラー'}）`, true);
    return;
  }
  adoptFolder(handle, (await findFolderEntry(handle)) || { handle, set: null });
}

// 2026-11-26: Edge でまだ「押しても反応なし」と言われたので、押した瞬間に表示を出し、
// 途中で例外が出たら内容をそのまま表示する(原因を画面で確かめられるように)
async function useFolderFromHistory(entry) {
  showFolderMsg(`「${entry.handle.name}」を開いています…（状態: ${entry.perm || '未確認'}）`);
  try {
    await useFolderFromHistoryInner(entry);
  } catch (err) {
    console.error('[gazou] folder history failed', err);
    showFolderMsg(`「${entry.handle.name}」を開けませんでした（${err && err.name || 'エラー'}: ${err && err.message || ''}）。この文をそのまま教えてください。`, true);
  }
}

async function useFolderFromHistoryInner(entry) {
  if (entry.perm === 'granted') {
    // 念のため本当に使えるか確かめる(ここは待っても選ぶ画面を出さないので問題ない)
    let ok = false;
    try { ok = (await withTimeout(entry.handle.queryPermission({ mode: 'readwrite' }), 1500)) === 'granted'; } catch (err) {}
    if (ok) { adoptFolder(entry.handle, entry); return; }
    entry.perm = 'prompt';
    showFolderMsg(`「${entry.handle.name}」を使うには、もう一度押して許可してください。`, true);
    return;
  }
  // 断られている・状態が分からない(Edgeで問い合わせが返ってこない)ときは、許可の確認をせずに
  // すぐそのフォルダを開いた状態で選ぶ画面を出す(「選択」を押すだけで使える)
  if (entry.perm !== 'prompt') { await pickFolderStartingAt(entry); return; }
  // 確認が必要(prompt)または不明 → 押した直後のうちに確認を出す
  let perm = 'denied';
  try { perm = await withTimeout(entry.handle.requestPermission({ mode: 'readwrite' }), 15000); } catch (err) { console.warn('[gazou] requestPermission failed', err); }
  if (perm === 'granted') { adoptFolder(entry.handle, entry); return; }
  entry.perm = 'denied';
  showFolderMsg(`（結果: ${perm}）「${entry.handle.name}」の使用が許可されませんでした。もう一度押すと、このフォルダを開いた状態で選ぶ画面が出ます。`, true);
}

// 同じ名前の別フォルダもあり得るので、名前ではなくisSameEntry()で重複を判定する
async function recordFolderUsed(handle) {
  const rest = [];
  for (const e of folderHistory) {
    let same = false;
    try { same = (await withTimeout(e.handle.isSameEntry(handle), 1500)) === true; } catch (err) {}
    if (!same) rest.push(e);
  }
  folderHistory = [{ handle, set: currentSaveSet() }, ...rest].slice(0, HISTORY_MAX);
  // IndexedDBには許可の状態(perm)を入れない(開き直すたびに調べ直す)
  await saveDirHandleToDB(folderHistory.map(({ handle: h, set }) => ({ handle: h, set })), IDB_HISTORY_KEY);
  folderHistory[0].perm = 'granted';
  renderFolderHistoryButtons();
}

// ===== よく使うファイル名の履歴(最大10件、重複無し、保存成功時に記録、2026-10-09追加) =====
function loadFilenameHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEYS.filenameHistory) || '[]');
    return Array.isArray(raw) ? raw.filter((t) => typeof t === 'string' && t) : [];
  } catch (e) {
    return [];
  }
}
let filenameHistory = loadFilenameHistory();

function renderFilenameHistoryButtons() {
  filenameHistoryRow.innerHTML = '';
  filenameHistory.forEach((t) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary-btn size-history-btn';
    btn.textContent = t;
    btn.addEventListener('click', () => {
      filenameInput.value = t;
      saveInput(LS_KEYS.filename, t);
      updateNextFilenamePreview();
    });
    filenameHistoryRow.appendChild(btn);
  });
  filenameHistoryRow.classList.toggle('hidden', filenameHistory.length === 0);
}

function recordFilenameUsed(t) {
  filenameHistory = [t, ...filenameHistory.filter((x) => x !== t)].slice(0, HISTORY_MAX);
  try { localStorage.setItem(LS_KEYS.filenameHistory, JSON.stringify(filenameHistory)); } catch (e) {}
  renderFilenameHistoryButtons();
}
renderFilenameHistoryButtons();

// ===== 連番ファイル名の管理 =====
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 選択済みフォルダの中を実際に見て、同じテンプレート名+拡張子の最大の番号を探す。
// (前回セッションの続きから連番を再開できるように、フォルダ内を毎回スキャンする)
// 「欠番を埋める」がオンなら、1から順に見て最初に抜けている番号を使う(2026-10-11追加)。
// オフなら今まで通り、いちばん大きい番号の次。
async function getNextSeqFromFolder(template, ext) {
  const used = new Set();
  let maxN = 0;
  const re = new RegExp(`^${escapeRegExp(template)}_(\\d+)\\.${ext}$`, 'i');
  for await (const name of dirHandle.keys()) {
    const m = name.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      used.add(n);
      maxN = Math.max(maxN, n);
    }
  }
  if (fillGapToggle && fillGapToggle.checked) {
    let n = 1;
    while (used.has(n)) n += 1;
    return n;
  }
  return maxN + 1;
}

fillGapToggle?.addEventListener('change', () => {
  saveInput(LS_KEYS.fillGap, String(fillGapToggle.checked));
  updateNextFilenamePreview();
});

function nextFallbackSeq(template, ext) {
  return fallbackCounts.get(`${template}||${ext}`) || 1;
}

function useSeq() {
  return !seqToggle || seqToggle.checked;
}

function applySeqMode() {
  const on = useSeq();
  if (fillGapRow) fillGapRow.classList.toggle('hidden', !on);
  if (filenameLabel) {
    filenameLabel.textContent = on ? 'ファイル名（連番・拡張子は自動で付きます）' : 'ファイル名（拡張子は自動で付きます）';
  }
}

seqToggle?.addEventListener('change', () => {
  saveInput(LS_KEYS.seqOff, String(!seqToggle.checked));
  applySeqMode();
  updateNextFilenamePreview();
});

// 選んだフォルダに同じ名前のファイルがあるか(連番なしのときの上書き確認用)
async function fileExistsInFolder(filename) {
  try {
    await dirHandle.getFileHandle(filename);
    return true;
  } catch (e) {
    return false;
  }
}

function padSeq(n) {
  return String(n).padStart(3, '0');
}

async function updateNextFilenamePreview() {
  const template = filenameInput.value.trim() || 'image';
  const ext = extSelect.value;
  if (!useSeq()) {
    const name = `${template}.${ext}`;
    const exists = dirHandle ? await fileExistsInFolder(name) : false;
    nextFilenamePreview.textContent = exists ? `${name}（同じ名前のファイルがあります。保存すると上書きの確認が出ます）` : name;
    return;
  }
  let n;
  if (dirHandle) {
    try {
      n = await getNextSeqFromFolder(template, ext);
    } catch (e) {
      n = 1;
    }
  } else {
    n = nextFallbackSeq(template, ext);
  }
  nextFilenamePreview.textContent = `${template}_${padSeq(n)}.${ext}`;
}

filenameInput.addEventListener('input', () => {
  saveInput(LS_KEYS.filename, filenameInput.value);
  updateNextFilenamePreview();
});
extSelect.addEventListener('change', () => {
  saveInput(LS_KEYS.ext, extSelect.value);
  updateNextFilenamePreview();
});

// ===== 保存 =====
saveBtn.addEventListener('click', async () => {
  if (!nativeImg) return;
  saveBtn.disabled = true;
  saveMsg.textContent = '';
  saveMsg.classList.remove('ok', 'error');

  try {
    const template = filenameInput.value.trim() || 'image';
    const ext = extSelect.value;
    const targetW = Math.max(1, parseInt(targetWidthInput.value, 10) || 1);
    const targetH = Math.max(1, parseInt(targetHeightInput.value, 10) || 1);

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (angleDeg === 0) {
      // フレーム内に見えている領域を、そのまま指定サイズへ書き出す
      // (プレビュー用フレームの画面上のピクセルサイズとは独立して計算できる)
      const srcX = -offsetX / scale;
      const srcY = -offsetY / scale;
      const srcW = frameW / scale;
      const srcH = frameH / scale;
      ctx.drawImage(nativeImg, srcX, srcY, srcW, srcH, 0, 0, targetW, targetH);
    } else {
      // 回転している時: 画面の枠の座標を出力サイズに拡大し、画面と同じように中心で回転させて元画像から描く
      const { bw, bh } = rotatedBox();
      ctx.imageSmoothingQuality = 'high';
      ctx.setTransform(targetW / frameW, 0, 0, targetH / frameH, 0, 0);
      ctx.translate(offsetX + bw * scale / 2, offsetY + bh * scale / 2);
      ctx.rotate(angleRad());
      const W = nativeImg.width * scale, H = nativeImg.height * scale;
      ctx.drawImage(nativeImg, -W / 2, -H / 2, W, H);
    }

    const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    const quality = (ext === 'jpg' || ext === 'webp') ? 0.92 : undefined;

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
    if (!blob) throw new Error('画像の書き出しに失敗しました');

    if (!useSeq()) {
      const filename = `${template}.${ext}`;
      if (dirHandle) {
        if (await fileExistsInFolder(filename) && !confirm(`「${filename}」はもうあります。上書きしますか？`)) {
          saveMsg.textContent = '保存をやめました。';
          saveBtn.disabled = false;
          return;
        }
        const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        saveMsg.textContent = `「${filename}」を保存しました。`;
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        saveMsg.textContent = `「${filename}」としてダウンロードしました。`;
      }
      saveMsg.classList.add('ok');
    } else if (dirHandle) {
      const n = await getNextSeqFromFolder(template, ext);
      const filename = `${template}_${padSeq(n)}.${ext}`;
      const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      saveMsg.textContent = `「${filename}」を保存しました。`;
      saveMsg.classList.add('ok');
    } else {
      const key = `${template}||${ext}`;
      const n = fallbackCounts.get(key) || 1;
      const filename = `${template}_${padSeq(n)}.${ext}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      fallbackCounts.set(key, n + 1);
      saveMsg.textContent = `「${filename}」としてダウンロードしました。`;
      saveMsg.classList.add('ok');
    }
  } catch (e) {
    console.error('[save] failed', e);
    saveMsg.textContent = '保存に失敗しました。もう一度お試しください。';
    saveMsg.classList.add('error');
    saveBtn.disabled = false;
    return;
  }
  // 2026-12-01 修正: 保存のあとの履歴の記録・次の番号の確認を待ってからボタンを戻していたため、
  // Edge でフォルダの問い合わせが返ってこないと、保存ボタンがずっと押せないままになっていた。
  // ファイルを書き終えた時点でボタンを戻し、後片付けは待たずに行う(途中で止まっても保存には響かない)。
  saveBtn.disabled = false;
  try {
    const targetW = Math.max(1, parseInt(targetWidthInput.value, 10) || 1);
    const targetH = Math.max(1, parseInt(targetHeightInput.value, 10) || 1);
    recordSizeUsed(targetW, targetH);
    recordFilenameUsed(filenameInput.value.trim() || 'image');
  } catch (e) { console.warn('[save] history failed', e); }
  if (dirHandle) withTimeout(recordFolderUsed(dirHandle), 5000).catch((e) => console.warn('[save] folder history failed', e));
  withTimeout(updateNextFilenamePreview(), 5000).catch(() => {});
});

// ===== 裏面登録ボタン(管理者ロールの人だけ、2026-12-01) =====
// 共有ID(おみくじのID)の sharedUserRoles が admin なら出す。読み取りは誰でもできるので、ログインやSDKは使わずRESTで1回読む。
// ボタンは ukoback: を開くだけ。PC側で「裏面登録ボタンを設定.bat」(uko_tools)を実行すると、これで 裏面デザイン追加.bat が動く。
const cardBackBox = document.getElementById('card-back-box');
(async () => {
  if (!cardBackBox || location.protocol !== 'https:') return;
  let uid = null;
  try { uid = localStorage.getItem('genshinOmikuji_userId'); } catch (e) {}
  if (!uid || !/^u_[0-9a-f]{32}$/.test(uid)) return;
  try {
    const url = 'https://firestore.googleapis.com/v1/projects/genshin-bakatare01/databases/(default)/documents/sharedUserRoles/' + uid;
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.fields && data.fields.role && data.fields.role.stringValue === 'admin') cardBackBox.classList.remove('hidden');
  } catch (e) { /* 出さないだけ */ }
})();
