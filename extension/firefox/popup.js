/*
 * The popup for the Firefox build. It is the same page as the Chrome one but
 * talks to the promise-based browser API, which Firefox provides natively and
 * which reads better than the callback style Chrome needs.
 */

const api = typeof browser !== 'undefined' ? browser : chrome;
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

const currentEl = document.getElementById('current');
const approveBtn = document.getElementById('approve');
const statusEl = document.getElementById('status');
const listEl = document.getElementById('list');
const verEl = document.getElementById('ver');

let currentOrigin = '';
let approved = [];

function setStatus(text, kind = '') {
  statusEl.textContent = text || '';
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
}

async function loadApproved() {
  const { approvedOrigins } = await api.storage.local.get('approvedOrigins');
  approved = Array.isArray(approvedOrigins) ? approvedOrigins : [];
  return approved;
}

async function saveApproved(next) {
  approved = [...new Set(next)].sort();
  await api.storage.local.set({ approvedOrigins: approved });
  render();
}

function render() {
  listEl.replaceChildren();

  if (!approved.length) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = 'None yet. Local development is allowed automatically.';
    listEl.append(p);
  } else {
    for (const origin of approved) {
      const row = document.createElement('div');
      row.className = 'row';

      const name = document.createElement('span');
      name.className = 'origin';
      name.textContent = origin;
      name.title = origin;

      const tag = document.createElement('span');
      tag.className = 'tag ok';
      tag.textContent = 'allowed';

      const remove = document.createElement('button');
      remove.className = 'x';
      remove.type = 'button';
      remove.title = 'Remove';
      remove.setAttribute('aria-label', `Remove ${origin}`);
      remove.textContent = '\u00d7';
      remove.addEventListener('click', () => {
        saveApproved(approved.filter((o) => o !== origin)).then(() => {
          setStatus(`Removed ${origin}`, 'bad');
          syncButton();
        });
      });

      row.append(name, tag, remove);
      listEl.append(row);
    }
  }

  syncButton();
}

function syncButton() {
  if (!currentOrigin) {
    approveBtn.disabled = true;
    approveBtn.textContent = 'No site to allow';
    return;
  }
  if (LOCAL_ORIGIN.test(currentOrigin)) {
    approveBtn.disabled = true;
    approveBtn.textContent = 'Local site — already allowed';
    return;
  }
  if (approved.includes(currentOrigin)) {
    approveBtn.disabled = true;
    approveBtn.textContent = 'Already allowed';
    return;
  }
  approveBtn.disabled = false;
  approveBtn.textContent = 'Allow this site';
}

async function readCurrentTab() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) {
    currentEl.textContent = 'No active page.';
    return;
  }
  try {
    currentOrigin = new URL(tab.url).origin;
  } catch {
    currentEl.textContent = tab.url.startsWith('about:')
      ? 'Browser pages cannot use the bridge.'
      : 'This page has no usable address.';
    return;
  }
  currentEl.textContent = currentOrigin;
  syncButton();
}

approveBtn.addEventListener('click', async () => {
  if (!currentOrigin || approved.includes(currentOrigin)) return;
  await saveApproved([...approved, currentOrigin]);
  setStatus(`Allowed ${currentOrigin}`, 'ok');
});

(async () => {
  verEl.textContent = 'v' + api.runtime.getManifest().version;
  await loadApproved();
  render();
  await readCurrentTab();
})();
