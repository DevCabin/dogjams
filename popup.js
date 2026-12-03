// popup.js — talks to content.js for scraped data, then POSTs it to DogJams.
// The OpenAI key used to live here; AI copy now comes from /api/ai-description
// so no API key is ever stored in the browser.

const DEFAULT_ENDPOINT = 'https://dogjams.com/api/product';

const SESSION_KEY = 'dogjamsOwnerSession';

function checkedEndpoint(value) {
  const url = new URL(value);
  const production = url.origin === 'https://dogjams.com';
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((!production && !local) || url.username || url.password || url.search || url.hash ||
      !/^\/api\/product\/?$/.test(url.pathname)) {
    throw new Error('Use a DogJams HTTPS endpoint or your local development API.');
  }
  return url.origin + '/api/product';
}

function getEndpoint() {
  try { return checkedEndpoint(localStorage.getItem('dogjams_endpoint') || DEFAULT_ENDPOINT); }
  catch { return DEFAULT_ENDPOINT; }
}

function urlFor(endpoint, route) {
  return new URL('/api/' + route, checkedEndpoint(endpoint)).href;
}

async function post(url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(body),
    redirect: 'error', credentials: 'omit', cache: 'no-store',
    signal: AbortSignal.timeout(25000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status === 429 ? 'Too many unlock attempts. Try again later.' :
      data.error || 'Request failed (' + response.status + ').');
    error.status = response.status;
    throw error;
  }
  return data;
}

document.addEventListener('DOMContentLoaded', () => {
  const sendBtn = document.getElementById('sendButton');
  const statusDiv = document.getElementById('status');
  const previewImageDiv = document.getElementById('previewImage');
  const noProductDiv = document.getElementById('noProduct');
  const endpointInput = document.getElementById('endpoint');
  const saveEndpointBtn = document.getElementById('saveEndpoint');
  const editTitle = document.getElementById('editTitle');
  const editPrice = document.getElementById('editPrice');
  const editDescription = document.getElementById('editDescription');
  const aiWriteBtn = document.getElementById('aiWriteBtn');

  const unlockForm = document.getElementById('unlockForm');
  const unlockBtn = document.getElementById('unlockButton');
  const lockBtn = document.getElementById('lockButton');
  const passwordInput = document.getElementById('ownerPassword');
  const productControls = document.getElementById('productControls');

  let currentProduct = null;
  let session = null;
  let expiryTimer;
  let statusTimer;
  let unlockInProgress = false;
  const initialEndpoint = getEndpoint();

  endpointInput.value = initialEndpoint;

  function refreshLock() {
    clearTimeout(expiryTimer);
    const active = session?.endpoint === getEndpoint() && session.expiresAt > Date.now();
    unlockForm.hidden = active;
    lockBtn.hidden = !active;
    productControls.hidden = !active;
    if (active) expiryTimer = setTimeout(() => lock('Session expired. Unlock to continue.').catch(() => {}), session.expiresAt - Date.now());
  }

  async function lock(message = 'DogJams is locked.') {
    session = null;
    refreshLock();
    await chrome.storage.session.remove(SESSION_KEY);
    showStatus(message, 'success');
  }

  async function ownerPost(route, body) {
    const current = session;
    if (!current || current.endpoint !== getEndpoint() || current.expiresAt <= Date.now()) {
      await lock('Session expired. Unlock to continue.');
      throw new Error('Unlock DogJams to continue.');
    }
    try {
      return await post(urlFor(current.endpoint, route), body, current.token);
    } catch (error) {
      if (error.status === 401 && session === current) await lock('Session expired. Unlock to continue.');
      throw error;
    }
  }

  chrome.storage.session.get(SESSION_KEY).then(data => {
    const saved = data[SESSION_KEY];
    if (saved?.endpoint === getEndpoint() && typeof saved.token === 'string' && saved.expiresAt > Date.now()) session = saved;
    refreshLock();
    unlockBtn.disabled = false;
    saveEndpointBtn.disabled = false;
  }).catch(() => showStatus('Could not open Chrome session storage.', 'error'));
  saveEndpointBtn.disabled = true;

  unlockForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (unlockInProgress || unlockBtn.disabled) return;
    unlockInProgress = true;
    unlockBtn.disabled = true;
    saveEndpointBtn.disabled = true;
    const endpoint = getEndpoint();
    let password = passwordInput.value;
    passwordInput.value = '';
    try {
      const request = post(urlFor(endpoint, 'owner-session'), { password });
      password = '';
      const data = await request;
      if (typeof data.token !== 'string' || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) {
        throw new Error('Server did not return a valid owner session.');
      }
      const next = { token: data.token, expiresAt: data.expiresAt, endpoint };
      await chrome.storage.session.set({ [SESSION_KEY]: next });
      session = next;
      refreshLock();
      showStatus('DogJams unlocked.', 'success');
    } catch (err) {
      showStatus(err.message || 'Could not unlock DogJams.', 'error');
    } finally {
      password = '';
      unlockInProgress = false;
      unlockBtn.disabled = false;
      saveEndpointBtn.disabled = false;
    }
  });

  lockBtn.addEventListener('click', () => {
    lock().catch(() => showStatus('Could not clear Chrome session storage. Restart Chrome to lock.', 'error'));
  });

  saveEndpointBtn.addEventListener('click', async () => {
    if (unlockInProgress) return;
    try {
      const url = checkedEndpoint(endpointInput.value.trim());
      if (url !== getEndpoint()) await lock('Endpoint changed. Unlock it separately.');
      else showStatus('Endpoint saved.', 'success');
      localStorage.setItem('dogjams_endpoint', url);
      endpointInput.value = url;
      refreshLock();
    } catch (err) { showStatus(err.message, 'error'); }
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    let isTemu = false;
    try { isTemu = new URL(tab?.url).origin === 'https://www.temu.com'; } catch {}

    if (!isTemu) {
      sendBtn.style.display = 'none';
      aiWriteBtn.style.display = 'none';
      noProductDiv.style.display = 'block';
      previewImageDiv.textContent = '';
      return;
    }

    noProductDiv.style.display = 'none';

    // Scraping happens in the content script — the popup cannot read the page DOM.
    chrome.tabs.sendMessage(tab.id, { action: 'scrape' }, (response) => {
      if (chrome.runtime.lastError) {
        previewImageDiv.textContent = 'Reload the page if this is a TEMU product page.';
        console.error('[DogJams] Content script error:', chrome.runtime.lastError);
        return;
      }

      if (response?.success) {
        currentProduct = response.data;
        renderForm(currentProduct);
        sendBtn.style.display = currentProduct.image_urls?.length ? 'inline-block' : 'none';
      } else {
        previewImageDiv.textContent = response?.error || 'Could not read product data.';
        console.error('[DogJams] Scraping error:', response?.error);
      }
    });
  });

  sendBtn.addEventListener('click', async () => {
    if (!currentProduct) {
      showStatus('No product data to send. Open a TEMU product page and try again.', 'error');
      return;
    }

    await sendToEndpoint({
      ...currentProduct,
      title: editTitle.value.trim() || currentProduct.title,
      price: parseFloat(editPrice.value) || currentProduct.price,
      description: editDescription.value.trim(),
    });
  });

  aiWriteBtn.addEventListener('click', async () => {
    const title = editTitle.value.trim();
    const description = editDescription.value.trim();

    if (!title) {
      showStatus('Enter a title before using Write with AI.', 'error');
      return;
    }

    aiWriteBtn.disabled = true;
    aiWriteBtn.textContent = 'Writing...';
    showStatus('');

    try {
      const data = await ownerPost('ai-description', { title, description });
      if (!data.description) throw new Error('The AI endpoint returned no description.');
      editDescription.value = data.description;
      showStatus('Description updated!', 'success');
    } catch (err) {
      showStatus('AI request failed: ' + err.message, 'error');
    } finally {
      aiWriteBtn.disabled = false;
      aiWriteBtn.textContent = '✨ Write with AI';
    }
  });

  function renderForm(data) {
    const images = data.image_urls || [];
    // Build nodes instead of treating scraped text and attributes as HTML.
    previewImageDiv.replaceChildren();
    if (!images.length) previewImageDiv.textContent = 'No confirmed product photos. Try loading the product gallery and reopening the extension.';
    for (const [index, image] of images.slice(0, 10).entries()) {
      try {
        const url = new URL(image);
        if (url.protocol !== 'https:') continue;
        const img = document.createElement('img');
        img.src = url.href;
        img.alt = index ? '' : 'Product photo';
        img.style.cssText = index ? 'width:34px;height:34px;object-fit:cover;' : 'display:block;margin:auto;max-width:100%;max-height:120px;';
        previewImageDiv.append(img);
      } catch {}
    }

    editTitle.value = data.title || '';
    editPrice.value = Number(data.price || 0).toFixed(2);
    editDescription.value = data.description || '';
    aiWriteBtn.style.display = 'inline-block';
  }

  function showStatus(msg, type) {
    clearTimeout(statusTimer);
    statusDiv.textContent = msg;
    statusDiv.className = 'status ' + (type || '');
    statusDiv.style.display = msg ? 'block' : 'none';
    if (type === 'success') statusTimer = setTimeout(() => { statusDiv.style.display = 'none'; }, 4000);
  }

  async function sendToEndpoint(productData) {
    sendBtn.disabled = true;
    const originalText = sendBtn.textContent;
    sendBtn.textContent = 'Sending...';
    showStatus('Sending to DogJams...', 'loading');

    try {
      const data = await ownerPost('product', productData);
      if (!data.success) throw new Error('The server did not confirm the import.');
      showStatus('Product saved. It appears on the site after Vercel rebuilds.', 'success');
    } catch (err) {
      showStatus(err.status === 409 ? 'This product is already in your catalog.' :
        (err.message || 'Could not reach DogJams.'), 'error');
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = originalText;
    }
  }
});
