// popup.js — talks to content.js for scraped data, then POSTs it to DogJams.
// The OpenAI key used to live here; AI copy now comes from /api/ai-description
// so no API key is ever stored in the browser.

const DEFAULT_ENDPOINT = 'https://dogjams.com/api/product';

function getEndpoint() {
  return localStorage.getItem('dogjams_endpoint') || DEFAULT_ENDPOINT;
}

function setEndpoint(url) {
  localStorage.setItem('dogjams_endpoint', url.replace(/\/$/, ''));
}

/** /api/product -> /api/ai-description on whichever host is configured. */
function getAiEndpoint() {
  try {
    const url = new URL(getEndpoint());
    const path = url.pathname.replace(/\/product\/?$/, '/ai-description');
    url.pathname = path.endsWith('/ai-description') ? path : '/api/ai-description';
    return url.toString();
  } catch {
    return 'https://dogjams.com/api/ai-description';
  }
}

/** Custom endpoints need a runtime host permission in Manifest V3. */
function requestEndpointPermission(url, done) {
  let origin;
  try {
    origin = `${new URL(url).origin}/*`;
  } catch {
    done(false, 'Enter a full URL, e.g. https://dogjams.com/api/product');
    return;
  }

  // Must be called from the click handler so Chrome still sees a user gesture.
  chrome.permissions.request({ origins: [origin] }, (granted) => {
    if (chrome.runtime.lastError) {
      done(true);
      return;
    }
    done(granted, granted ? '' : `Permission to contact ${origin} was denied.`);
  });
}

async function generateAiDescription(title, description) {
  const res = await fetch(getAiEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, description }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `AI request failed (status ${res.status})`);
  }
  if (!data.description) {
    throw new Error('The AI endpoint returned no description.');
  }
  return data.description;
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

  let currentProduct = null;

  endpointInput.value = getEndpoint();

  saveEndpointBtn.addEventListener('click', () => {
    const url = endpointInput.value.trim();
    if (!url) {
      showStatus('Please enter a valid endpoint URL', 'error');
      return;
    }

    requestEndpointPermission(url, (granted, message) => {
      if (!granted) {
        showStatus(message || 'Permission denied for that endpoint.', 'error');
        return;
      }
      setEndpoint(url);
      endpointInput.value = getEndpoint();
      showStatus('Endpoint saved!', 'success');
    });
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    const isTemu = tab?.url?.includes('temu.com');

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
        sendBtn.style.display = 'inline-block';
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
      editDescription.value = await generateAiDescription(title, description);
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
    const strip = images
      .slice(0, 10)
      .map((url) => `<img src="${escapeHtml(url)}" alt="" style="width:34px;height:34px;object-fit:cover;border-radius:6px;border:1px solid #e5e7eb;">`)
      .join('');

    previewImageDiv.innerHTML = images.length
      ? `<img src="${escapeHtml(images[0])}" alt="" style="max-width:100%;max-height:120px;border-radius:6px;">` +
        `<div style="font-size:11px;color:#6b7280;margin-top:4px;">${images.length} image${images.length === 1 ? '' : 's'} found</div>` +
        (images.length > 1 ? `<div style="display:flex;gap:4px;overflow-x:auto;margin-top:6px;justify-content:center;">${strip}</div>` : '')
      : '';

    editTitle.value = data.title || '';
    editPrice.value = Number(data.price || 0).toFixed(2);
    editDescription.value = data.description || '';
    aiWriteBtn.style.display = 'inline-block';
  }

  function showStatus(msg, type) {
    statusDiv.textContent = msg;
    statusDiv.className = 'status ' + type;
    statusDiv.style.display = 'block';
    if (type !== 'error') {
      setTimeout(() => { statusDiv.style.display = 'none'; }, 4000);
    }
  }

  async function sendToEndpoint(productData) {
    sendBtn.disabled = true;
    const originalText = sendBtn.textContent;
    sendBtn.textContent = 'Sending...';
    showStatus('Sending to DogJams...', 'loading');

    try {
      const response = await fetch(getEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(productData),
      });

      const contentType = response.headers.get('content-type') || '';
      let result = {};
      try {
        result = contentType.includes('application/json')
          ? await response.json()
          : { error: await response.text() };
      } catch {
        result = { error: `Non-JSON response (status ${response.status})` };
      }

      if (response.status === 409) {
        showStatus('This product is already in your catalog.', 'error');
      } else if (response.ok) {
        showStatus('Product added to DogJams!', 'success');
      } else {
        showStatus(`Error: ${result.error || 'Failed to send product'}`, 'error');
      }
    } catch (err) {
      console.error('[DogJams] Network error:', err);
      showStatus('Network error. Is the API reachable and permitted for this host?', 'error');
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = originalText;
    }
  }
});

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
