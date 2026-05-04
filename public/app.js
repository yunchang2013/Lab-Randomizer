'use strict';

// ─── State ────────────────────────────────────────────────────────────────────

let currentUser   = null;
let config        = { rows: 4, cols: 6, startCorner: 'top-left', direction: 'horizontal' };
let seating       = {};          // tableNum (number key) -> studentNum
let disabledSet   = new Set();   // set of disabled table numbers
let rowPriorities = {};          // rowIndex -> priority 1-5
let colPriorities = {};          // colIndex -> priority 1-5

// ─── Table number math ────────────────────────────────────────────────────────

// Maps grid position (r, c) to a unique table number based on corner + direction.
function tableNum(r, c) {
  const { rows, cols, startCorner, direction } = config;
  const er = startCorner.includes('bottom') ? rows - 1 - r : r;
  const ec = startCorner.includes('right')  ? cols - 1 - c : c;
  return direction === 'horizontal' ? er * cols + ec + 1 : ec * rows + er + 1;
}

// All table numbers in the grid sorted by combined priority desc, then table num asc.
// This is the order used during randomization (highest priority gets students first).
function getPriorityOrder() {
  const { rows, cols } = config;
  const items = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const t = tableNum(r, c);
      const p = (rowPriorities[r] ?? 3) + (colPriorities[c] ?? 3);
      items.push({ t, p });
    }
  }
  items.sort((a, b) => b.p - a.p || a.t - b.t);
  return items.map(x => x.t);
}

function allTableNums() {
  const { rows, cols } = config;
  const out = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      out.push(tableNum(r, c));
  return out;
}

// ─── Lightweight API wrapper ──────────────────────────────────────────────────

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body:    body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ─── Data loaders ─────────────────────────────────────────────────────────────

async function loadAll() {
  const [cfg, seat, dis, pris] = await Promise.all([
    api('GET', '/api/config'),
    api('GET', '/api/seating'),
    api('GET', '/api/disabled'),
    api('GET', '/api/priorities')
  ]);
  config        = cfg;
  // Server returns string keys; normalize to numbers for consistent comparison
  seating       = Object.fromEntries(Object.entries(seat).map(([k, v]) => [+k, v]));
  disabledSet   = new Set(dis.map(Number));
  rowPriorities = Object.fromEntries(Object.entries(pris.rows).map(([k, v]) => [+k, v]));
  colPriorities = Object.fromEntries(Object.entries(pris.cols).map(([k, v]) => [+k, v]));
}

async function saveSeating() {
  await api('POST', '/api/seating', seating);
}

// ─── Render ───────────────────────────────────────────────────────────────────

function renderGrid() {
  const { rows, cols } = config;
  const root = document.getElementById('grid-root');
  root.innerHTML = '';

  // CSS grid: col 0 = row-priority labels (54px), cols 1..cols = 100px each
  //           row 0 = col-priority inputs (38px), rows 1..rows = 84px each
  root.style.gridTemplateColumns = `54px repeat(${cols}, 100px)`;
  root.style.gridTemplateRows    = `38px repeat(${rows}, 84px)`;

  // Top-left corner (empty)
  root.appendChild(mkEl('div', 'pri-corner'));

  // Column priority selects (top row)
  for (let c = 0; c < cols; c++) {
    const cell = mkEl('div', 'pri-cell col-pri-cell');
    cell.appendChild(mkLabel(`C${c + 1}`));
    const sel = mkPriSelect(colPriorities[c] ?? 3);
    sel.addEventListener('change', async () => {
      colPriorities[c] = +sel.value;
      sel.dataset.priority = sel.value;
      await api('POST', '/api/priorities/col', { col_index: c, priority: colPriorities[c] });
      showStatus('Priority saved');
    });
    cell.appendChild(sel);
    root.appendChild(cell);
  }

  // Row priority selects + seating cells
  for (let r = 0; r < rows; r++) {
    // Row priority cell
    const rowPriCell = mkEl('div', 'pri-cell row-pri-cell');
    rowPriCell.appendChild(mkLabel(`R${r + 1}`));
    const sel = mkPriSelect(rowPriorities[r] ?? 3);
    sel.addEventListener('change', async () => {
      rowPriorities[r] = +sel.value;
      sel.dataset.priority = sel.value;
      await api('POST', '/api/priorities/row', { row_index: r, priority: rowPriorities[r] });
      showStatus('Priority saved');
    });
    rowPriCell.appendChild(sel);
    root.appendChild(rowPriCell);

    // Seating cells for this row
    for (let c = 0; c < cols; c++) {
      root.appendChild(buildCell(r, c));
    }
  }

  updateToolbar();
}

function buildCell(r, c) {
  const t     = tableNum(r, c);
  const isDis = disabledSet.has(t);
  const stu   = seating[t] ?? null;

  const classes = ['seat-cell', isDis && 'is-disabled', (stu !== null && !isDis) && 'has-student']
    .filter(Boolean).join(' ');
  const cell = mkEl('div', classes);
  cell.dataset.table = t;
  cell.dataset.row   = r;
  cell.dataset.col   = c;

  // Table number label (top-right)
  const lbl = mkEl('span', 'table-number');
  lbl.textContent = `T${t}`;
  cell.appendChild(lbl);

  if (isDis) {
    const dis = mkEl('div', 'disabled-indicator');
    dis.textContent = '⊘';
    cell.appendChild(dis);
  } else {
    const input = document.createElement('input');
    input.type        = 'number';
    input.className   = 'student-input';
    input.min         = 1;
    input.max         = 24;
    input.placeholder = '–';
    if (stu !== null) input.value = stu;
    input.dataset.table = t;
    input.addEventListener('change', handleInputChange);
    cell.appendChild(input);
  }

  // Cell click: disable / relocate / enable depending on state
  cell.addEventListener('click', e => {
    if (e.target.tagName === 'INPUT') return; // let input handle its own events
    handleCellClick(t);
  });

  return cell;
}

function mkEl(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function mkLabel(text) {
  const s = mkEl('span', 'pri-label');
  s.textContent = text;
  return s;
}

function mkPriSelect(value) {
  const sel = mkEl('select', 'pri-select');
  sel.dataset.priority = value;
  const labels = { 1: '1 ▼', 2: '2', 3: '3', 4: '4', 5: '5 ▲' };
  for (let i = 1; i <= 5; i++) {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = labels[i] || String(i);
    if (i === value) opt.selected = true;
    sel.appendChild(opt);
  }
  // Prevent click from bubbling to cell (which would trigger disable/relocate)
  sel.addEventListener('click', e => e.stopPropagation());
  return sel;
}

// Replace a single cell in the DOM without full re-render
function refreshCell(t) {
  const old = document.querySelector(`.seat-cell[data-table="${t}"]`);
  if (!old) return;
  const r = +old.dataset.row;
  const c = +old.dataset.col;
  old.replaceWith(buildCell(r, c));
}

function updateToolbar() {
  const total    = config.rows * config.cols;
  const disCount = [...disabledSet].filter(t => t >= 1 && t <= total).length;
  const avail    = total - disCount;
  const assigned = Object.keys(seating)
    .filter(k => { const n = +k; return n >= 1 && n <= total && !disabledSet.has(n); }).length;

  document.getElementById('grid-info').textContent =
    `${config.rows} × ${config.cols} grid · ${disCount} disabled · ${avail} available`;
  document.getElementById('assigned-info').textContent =
    `${assigned} / ${Math.min(avail, 24)} assigned`;
}

// ─── Cell interactions ────────────────────────────────────────────────────────

async function handleCellClick(t) {
  if (disabledSet.has(t)) {
    await toggleDisable(t);           // disabled → enable
  } else if (seating[t] != null) {
    await relocateStudent(t);         // occupied → relocate student
  } else {
    await toggleDisable(t);           // empty → disable
  }
}

async function toggleDisable(t) {
  try {
    const data = await api('POST', '/api/disabled/toggle', { table_number: t });
    if (data.disabled) {
      disabledSet.add(t);
      delete seating[t];
    } else {
      disabledSet.delete(t);
    }
    refreshCell(t);
    updateToolbar();
    showStatus(data.disabled ? 'Table disabled' : 'Table enabled');
  } catch (e) {
    showStatus(e.message, true);
  }
}

async function relocateStudent(fromTable) {
  try {
    const data = await api('POST', '/api/seating/relocate', {
      from_table: fromTable,
      all_tables: allTableNums()
    });
    delete seating[fromTable];
    seating[data.to] = data.student;
    refreshCell(fromTable);
    refreshCell(data.to);
    updateToolbar();
    showStatus(`Student ${data.student}: T${fromTable} → T${data.to}`);
  } catch (e) {
    showStatus(e.message, true);
  }
}

async function handleInputChange(e) {
  const t   = +e.target.dataset.table;
  let   val = parseInt(e.target.value, 10);

  if (isNaN(val) || val < 1) {
    val = null;
    e.target.value = '';
  } else if (val > 24) {
    val = 24;
    e.target.value = 24;
  }

  if (val !== null) seating[t] = val;
  else              delete seating[t];

  await saveSeating();
  refreshCell(t);
  updateToolbar();
  showStatus('Saved ✓');
}

// ─── Randomize & Clear ────────────────────────────────────────────────────────

async function doRandomize() {
  try {
    const order = getPriorityOrder();
    const result = await api('POST', '/api/seating/randomize', { table_order: order });
    // Normalize keys to numbers
    seating = Object.fromEntries(Object.entries(result).map(([k, v]) => [+k, v]));
    renderGrid();
    showStatus('Students randomized!');
  } catch (e) {
    showStatus(e.message, true);
  }
}

async function doClear() {
  if (!confirm('Clear all student assignments?')) return;
  seating = {};
  await saveSeating();
  renderGrid();
  showStatus('Cleared');
}

// ─── Auth UI ──────────────────────────────────────────────────────────────────

async function checkAuth() {
  try {
    currentUser = await api('GET', '/api/auth/me');
  } catch {
    window.location.href = '/login.html';
    return false;
  }

  document.getElementById('user-avatar').textContent = currentUser.username[0].toUpperCase();
  document.getElementById('user-name').textContent   = currentUser.username;
  document.getElementById('user-role').textContent   = currentUser.role;

  if (currentUser.role === 'admin') {
    document.getElementById('admin-link').style.display = '';
    document.getElementById('admin-sep').style.display  = '';
  }

  return true;
}

// ─── Change-password modal ────────────────────────────────────────────────────

function openChangePwModal() {
  ['pw-current', 'pw-new', 'pw-confirm'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('pw-error').textContent = '';
  document.getElementById('modal-overlay').classList.add('visible');
  setTimeout(() => document.getElementById('pw-current').focus(), 50);
}

function closeModal() {
  document.getElementById('modal-overlay').classList.remove('visible');
}

async function submitChangePassword() {
  const current  = document.getElementById('pw-current').value;
  const newPw    = document.getElementById('pw-new').value;
  const confirm  = document.getElementById('pw-confirm').value;
  const errEl    = document.getElementById('pw-error');
  errEl.textContent = '';

  if (!current || !newPw) { errEl.textContent = 'All fields required'; return; }
  if (newPw.length < 4)   { errEl.textContent = 'Password must be at least 4 characters'; return; }
  if (newPw !== confirm)  { errEl.textContent = 'New passwords do not match'; return; }

  try {
    await api('PUT', '/api/auth/password', { current, next: newPw });
    closeModal();
    showStatus('Password updated!');
  } catch (e) {
    errEl.textContent = e.message;
  }
}

// ─── Status bar ───────────────────────────────────────────────────────────────

function showStatus(msg, isError = false) {
  const bar = document.getElementById('status-bar');
  bar.textContent  = msg;
  bar.style.color  = isError ? '#f87171' : '#22c55e';
  clearTimeout(bar._t);
  bar._t = setTimeout(() => { bar.textContent = ''; }, 2500);
}

// ─── Sidebar controls sync ────────────────────────────────────────────────────

function syncControls() {
  document.getElementById('rows-input').value = config.rows;
  document.getElementById('cols-input').value = config.cols;
  document.querySelectorAll('.corner-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.corner === config.startCorner));
  document.querySelectorAll('.dir-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.direction === config.direction));
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function init() {
  const ok = await checkAuth();
  if (!ok) return;

  await loadAll();
  syncControls();
  renderGrid();

  // Corner buttons
  document.querySelectorAll('.corner-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.corner-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      config.startCorner = btn.dataset.corner;
    });
  });

  // Direction buttons
  document.querySelectorAll('.dir-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.dir-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      config.direction = btn.dataset.direction;
    });
  });

  // Apply changes (saves config and re-renders; existing student assignments preserved by table number)
  document.getElementById('apply-btn').addEventListener('click', async () => {
    config.rows = Math.max(1, parseInt(document.getElementById('rows-input').value) || 4);
    config.cols = Math.max(1, parseInt(document.getElementById('cols-input').value) || 6);
    await api('POST', '/api/config', config);
    renderGrid();
    showStatus('Applied ✓');
  });

  document.getElementById('randomize-btn').addEventListener('click', doRandomize);
  document.getElementById('clear-btn').addEventListener('click', doClear);

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout');
    window.location.href = '/login.html';
  });

  document.getElementById('change-pw-btn').addEventListener('click', openChangePwModal);
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('modal-confirm').addEventListener('click', submitChangePassword);
  document.getElementById('modal-overlay').addEventListener('click', e => {
    if (e.target.id === 'modal-overlay') closeModal();
  });
}

init();
