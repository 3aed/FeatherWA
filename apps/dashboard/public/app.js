/* global document, localStorage, sessionStorage, fetch, setInterval */
const getKey = () => sessionStorage.getItem('featherwa_api_key') || '';
const setKey = (k) => sessionStorage.setItem('featherwa_api_key', k);

async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      'x-api-key': getKey(),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || 'HTTP ' + res.status);
  }
  return data;
}

async function refreshHealth() {
  try {
    const h = await api('/health');
    const r = h.resources;
    document.getElementById('mRss').textContent = (r.rssBytes / 1048576).toFixed(1) + ' MB';
    document.getElementById('mHeap').textContent = (r.heapUsedBytes / 1048576).toFixed(1) + ' MB';
    document.getElementById('mLag').textContent = r.eventLoopLagMs + ' ms';
    document.getElementById('mSessions').textContent =
      r.connectedSessions + ' / ' + r.activeSessions;
  } catch {
    // ignore until connected
  }
}

async function refreshSessions() {
  const list = document.getElementById('sessionList');
  list.innerHTML = '';
  try {
    const { sessions } = await api('/v1/sessions');
    for (const s of sessions) {
      const li = document.createElement('li');
      const info = document.createElement('span');
      info.textContent = s.id + ' (' + s.status + ')';
      const actions = document.createElement('div');
      const selBtn = document.createElement('button');
      selBtn.className = 'btn';
      selBtn.textContent = 'Select';
      selBtn.onclick = () => {
        document.getElementById('activeSessionId').value = s.id;
      };
      const connBtn = document.createElement('button');
      connBtn.className = 'btn';
      connBtn.textContent = s.status === 'connected' ? 'Disconnect' : 'Connect';
      connBtn.onclick = async () => {
        await api(
          '/v1/sessions/' + s.id + '/' + (s.status === 'connected' ? 'disconnect' : 'connect'),
          { method: 'POST' },
        );
        await refreshSessions();
      };
      actions.append(selBtn, connBtn);
      li.append(info, actions);
      list.append(li);
    }
  } catch (err) {
    list.textContent = err.message;
  }
}

document.getElementById('themeToggle').onclick = () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  localStorage.setItem('featherwa_theme', next);
};

const savedTheme = localStorage.getItem('featherwa_theme');
if (savedTheme) document.documentElement.setAttribute('data-theme', savedTheme);

document.getElementById('saveKeyBtn').onclick = async () => {
  setKey(document.getElementById('apiKeyInput').value.trim());
  await refreshHealth();
  await refreshSessions();
};

document.getElementById('createSessionBtn').onclick = async () => {
  const id = document.getElementById('newSessionId').value.trim();
  if (!id) return;
  await api('/v1/sessions', { method: 'POST', body: JSON.stringify({ id }) });
  document.getElementById('activeSessionId').value = id;
  await refreshSessions();
};

document.getElementById('fetchQrBtn').onclick = async () => {
  const id = document.getElementById('activeSessionId').value.trim();
  const out = document.getElementById('qrOutput');
  try {
    const res = await api('/v1/sessions/' + id + '/qr');
    out.textContent =
      'QR Payload (expires ' + new Date(res.expiresAt).toISOString() + '):\n' + res.qr;
  } catch (err) {
    out.textContent = err.message;
  }
};

document.getElementById('pairCodeBtn').onclick = async () => {
  const id = document.getElementById('activeSessionId').value.trim();
  const phoneNumber = document.getElementById('pairPhone').value.trim();
  const out = document.getElementById('qrOutput');
  try {
    const res = await api('/v1/sessions/' + id + '/pair', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    });
    out.textContent = 'Pairing Code: ' + res.pairingCode;
  } catch (err) {
    out.textContent = err.message;
  }
};

document.getElementById('sendMsgBtn').onclick = async () => {
  const id = document.getElementById('activeSessionId').value.trim();
  const to = document.getElementById('msgTo').value.trim();
  const type = document.getElementById('msgType').value;
  const val = document.getElementById('msgBody').value.trim();
  const out = document.getElementById('msgOutput');
  try {
    const payload =
      type === 'text'
        ? { type, to, text: val }
        : { type, to, mediaUrl: val, mimeType: 'application/octet-stream' };
    const res = await api('/v1/sessions/' + id + '/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    out.textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    out.textContent = err.message;
  }
};

document.getElementById('saveWhBtn').onclick = async () => {
  const id = document.getElementById('activeSessionId').value.trim();
  const url = document.getElementById('whUrl').value.trim();
  const secret = document.getElementById('whSecret').value.trim();
  const out = document.getElementById('whOutput');
  try {
    const res = await api('/v1/sessions/' + id + '/webhook', {
      method: 'PUT',
      body: JSON.stringify({ url, secret, events: ['*'], enabled: true }),
    });
    out.textContent = JSON.stringify(res, null, 2);
  } catch (err) {
    out.textContent = err.message;
  }
};

document.getElementById('whStatsBtn').onclick = async () => {
  const id = document.getElementById('activeSessionId').value.trim();
  const out = document.getElementById('whOutput');
  try {
    const stats = await api('/v1/sessions/' + id + '/webhook/stats');
    const dlq = await api('/v1/sessions/' + id + '/webhook/dead-letters');
    out.textContent = JSON.stringify({ stats, dlq }, null, 2);
  } catch (err) {
    out.textContent = err.message;
  }
};

document.getElementById('loadOpenApiBtn').onclick = async () => {
  const out = document.getElementById('openApiOutput');
  try {
    const spec = await api('/v1/openapi.json');
    out.textContent = JSON.stringify(Object.keys(spec.paths || {}), null, 2);
  } catch (err) {
    out.textContent = err.message;
  }
};

setInterval(refreshHealth, 5000);
