'use strict';

let currentUser = null;
let editingUserId = null;

async function init() {
  const res = await fetch('/api/auth/me');
  if (!res.ok) { window.location.href = '/login.html'; return; }
  currentUser = await res.json();
  if (currentUser.role !== 'admin') { window.location.href = '/'; return; }

  document.getElementById('user-avatar').textContent = currentUser.username[0].toUpperCase();
  document.getElementById('user-name').textContent   = currentUser.username;
  document.getElementById('user-role').textContent   = currentUser.role;

  await loadUsers();

  document.getElementById('add-user-btn').addEventListener('click', addUser);
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('modal-confirm').addEventListener('click', savePassword);
  document.getElementById('modal-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('modal-overlay')) closeModal();
  });
}

async function loadUsers() {
  const users = await fetch('/api/admin/users').then(r => r.json());
  const tbody = document.getElementById('users-tbody');
  tbody.innerHTML = '';

  users.forEach(u => {
    const isSelf = u.id === currentUser.id;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="id-cell">${u.id}</td>
      <td>
        <strong>${esc(u.username)}</strong>
        ${isSelf ? '<span class="badge-you">you</span>' : ''}
      </td>
      <td><span class="role-badge ${u.role}">${u.role}</span></td>
      <td class="date-cell">${new Date(u.created_at).toLocaleDateString()}</td>
      <td class="actions-cell">
        <button class="btn-sm" onclick="openPasswordModal(${u.id},'${esc(u.username)}')">Change PW</button>
        ${!isSelf ? `<button class="btn-sm btn-sm-danger" onclick="deleteUser(${u.id},'${esc(u.username)}')">Delete</button>` : ''}
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function addUser() {
  const username = document.getElementById('new-username').value.trim();
  const password = document.getElementById('new-password').value;
  const role     = document.getElementById('new-role').value;
  const errEl    = document.getElementById('add-error');
  errEl.textContent = '';

  if (!username || !password) { errEl.textContent = 'Username and password required'; return; }

  const res  = await fetch('/api/admin/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, role })
  });
  const data = await res.json();
  if (!res.ok) { errEl.textContent = data.error; return; }

  document.getElementById('new-username').value = '';
  document.getElementById('new-password').value = '';
  showStatus(`User "${data.username}" created`);
  await loadUsers();
}

async function deleteUser(id, username) {
  if (!confirm(`Delete user "${username}"?\nThis will remove all their seating data.`)) return;
  const res  = await fetch(`/api/admin/users/${id}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) { alert(data.error); return; }
  showStatus(`User "${username}" deleted`);
  await loadUsers();
}

function openPasswordModal(userId, username) {
  editingUserId = userId;
  document.getElementById('modal-title').textContent    = `Change Password — ${username}`;
  document.getElementById('modal-password').value       = '';
  document.getElementById('modal-error').textContent    = '';
  document.getElementById('modal-overlay').classList.add('visible');
  setTimeout(() => document.getElementById('modal-password').focus(), 50);
}

function closeModal() {
  document.getElementById('modal-overlay').classList.remove('visible');
  editingUserId = null;
}

async function savePassword() {
  const password = document.getElementById('modal-password').value;
  const errEl    = document.getElementById('modal-error');
  errEl.textContent = '';
  if (!password || password.length < 4) { errEl.textContent = 'Minimum 4 characters'; return; }

  const res  = await fetch(`/api/admin/users/${editingUserId}/password`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  const data = await res.json();
  if (!res.ok) { errEl.textContent = data.error; return; }
  closeModal();
  showStatus('Password updated');
}

function showStatus(msg) {
  const bar = document.getElementById('status-bar');
  bar.textContent = msg;
  clearTimeout(bar._t);
  bar._t = setTimeout(() => { bar.textContent = ''; }, 3000);
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

init();
