'use strict';

/**
 * script.js – WhatsApp DP Setter Pro
 * Single‑page flow controller using Socket.IO and Fetch API.
 * No emojis – only Font Awesome icons.
 */

document.addEventListener('DOMContentLoaded', () => {
  // ------------------------------------------------------------
  // GLOBAL STATE
  // ------------------------------------------------------------
  const state = {
    socketId: null,
    currentSection: 'input',
    phoneNumber: '',
    imageFile: null,
    isLoading: false,
  };

  // ------------------------------------------------------------
  // DOM REFERENCES
  // ------------------------------------------------------------
  const inputSection = document.getElementById('input-section');
  const loadingSection = document.getElementById('loading-section');
  const codeSection = document.getElementById('code-section');
  const successSection = document.getElementById('success-section');
  const errorSection = document.getElementById('error-section');

  const phoneInput = document.getElementById('phone-input');
  const imageInput = document.getElementById('image-input');
  const generateBtn = document.getElementById('generate-btn');
  const previewContainer = document.getElementById('preview-container');
  const imagePreview = document.getElementById('image-preview');
  const removeImageBtn = document.getElementById('remove-image-btn');
  const copyBtn = document.getElementById('copy-btn');
  const infoBtn = document.getElementById('info-btn');
  const retryBtn = document.getElementById('retry-btn');
  const retryErrorBtn = document.getElementById('retry-error-btn');

  const codeDisplay = document.getElementById('code-display');
  const errorMessage = document.getElementById('error-message');

  const infoModal = document.getElementById('info-modal');
  const modalCloseBtn = document.getElementById('modal-close-btn');
  const modalGotItBtn = document.getElementById('modal-got-it-btn');

  const siteTitle = document.getElementById('site-title');
  const channelLink = document.getElementById('channel-link');

  // ------------------------------------------------------------
  // HELPER: Show a specific section and hide others
  // ------------------------------------------------------------
  const allSections = [inputSection, loadingSection, codeSection, successSection, errorSection];

  function showSection(sectionId) {
    allSections.forEach(section => {
      if (section.id === sectionId) {
        section.classList.remove('section-hidden');
        section.classList.add('section-visible');
      } else {
        section.classList.add('section-hidden');
        section.classList.remove('section-visible');
      }
    });
    state.currentSection = sectionId;
  }

  // ------------------------------------------------------------
  // SOCKET.IO CONNECTION
  // ------------------------------------------------------------
  const socket = io();

  socket.on('connect', () => {
    state.socketId = socket.id;
    // Request site info once connected
    socket.emit('get-site-info');
  });

  socket.on('site-info', ({ siteName, devChannelLink }) => {
    document.title = siteName;
    siteTitle.textContent = siteName;
    channelLink.href = devChannelLink;
    channelLink.innerHTML = '<i class="fa-solid fa-bullhorn"></i> Join WhatsApp Channel';
  });

  // ------------------------------------------------------------
  // SOCKET EVENT HANDLERS (Real‑time from server)
  // ------------------------------------------------------------
  socket.on('pairing-code', ({ code }) => {
    codeDisplay.textContent = code;
    showSection('code-section');
    // Re‑enable button in case of retry after error, but it's disabled during loading
  });

  socket.on('connection-status', ({ status }) => {
    // Optional: could show “Connecting…” but we already have loading section
    // For now we don’t change UI; keep loading section up until code or success.
  });

  socket.on('auto-actions-started', () => {
    // We stay on code section while actions run.
  });

  socket.on('actions-complete', ({ message }) => {
    showSection('success-section');
    state.isLoading = false;
    enableGenerateButton(false);
  });

  socket.on('error', (data) => {
    const msg = data.message || 'An unexpected error occurred. Please try again.';
    errorMessage.textContent = msg;
    showSection('error-section');
    state.isLoading = false;
    enableGenerateButton(true);
  });

  // ------------------------------------------------------------
  // IMAGE UPLOAD & PREVIEW
  // ------------------------------------------------------------
  imageInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;

    state.imageFile = file;

    const reader = new FileReader();
    reader.onload = (event) => {
      imagePreview.src = event.target.result;
      previewContainer.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  });

  removeImageBtn.addEventListener('click', () => {
    imageInput.value = '';
    state.imageFile = null;
    previewContainer.classList.add('hidden');
    imagePreview.src = '';
  });

  // ------------------------------------------------------------
  // BUTTON: Generate Pairing Code & Set DP
  // ------------------------------------------------------------
  function enableGenerateButton(enable) {
    if (enable) {
      generateBtn.disabled = false;
      generateBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Generate Pairing Code & Set DP';
    } else {
      generateBtn.disabled = true;
      generateBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Processing…';
    }
  }

  generateBtn.addEventListener('click', () => {
    if (state.isLoading) return;

    // Basic validation
    const phone = phoneInput.value.trim();
    if (!phone || !/^\d{7,}$/.test(phone)) {
      // Show temporary error in input section using a small injected message
      showTemporaryInputError('Please enter a valid international phone number (no "+").');
      return;
    }
    if (!state.imageFile) {
      showTemporaryInputError('Please select an image to set as your DP.');
      return;
    }

    state.phoneNumber = phone;
    state.isLoading = true;
    enableGenerateButton(false);
    showSection('loading-section');

    // Ensure socketId is ready (usually available after connect)
    if (!state.socketId) {
      // If not connected yet, wait briefly and retry
      setTimeout(() => {
        if (!state.socketId) {
          errorMessage.textContent = 'Connection to server not ready. Please refresh and try again.';
          showSection('error-section');
          state.isLoading = false;
          enableGenerateButton(true);
          return;
        }
        submitPairingRequest();
      }, 500);
    } else {
      submitPairingRequest();
    }
  });

  function submitPairingRequest() {
    const formData = new FormData();
    formData.append('phone', state.phoneNumber);
    formData.append('image', state.imageFile);
    formData.append('socketId', state.socketId);

    fetch('/request-code', {
      method: 'POST',
      body: formData,
    })
      .then(response => {
        if (!response.ok) {
          return response.json().then(err => { throw new Error(err.message || 'Server error'); });
        }
        // Response OK – the server will emit events, nothing to do here
      })
      .catch(err => {
        errorMessage.textContent = err.message || 'Failed to initiate pairing.';
        showSection('error-section');
        state.isLoading = false;
        enableGenerateButton(true);
      });
  }

  // Helper to show a quick inline error (fallback to alert for simplicity)
  function showTemporaryInputError(message) {
    // We'll use alert for simplicity; no dedicated inline error element defined.
    alert(message);
  }

  // ------------------------------------------------------------
  // COPY TO CLIPBOARD
  // ------------------------------------------------------------
  copyBtn.addEventListener('click', () => {
    const code = codeDisplay.textContent.trim();
    if (!code) return;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(() => {
        showCopyFeedback();
      }).catch(() => {
        fallbackCopy(code);
      });
    } else {
      fallbackCopy(code);
    }
  });

  function fallbackCopy(text) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      showCopyFeedback();
    } catch (err) {
      alert('Unable to copy code. Please copy it manually.');
    }
    document.body.removeChild(textarea);
  }

  function showCopyFeedback() {
    const originalHTML = copyBtn.innerHTML;
    copyBtn.innerHTML = '<i class="fa-solid fa-check"></i> <span>Copied!</span>';
    copyBtn.classList.add('btn-secondary');
    copyBtn.style.pointerEvents = 'none';
    setTimeout(() => {
      copyBtn.innerHTML = originalHTML;
      copyBtn.classList.remove('btn-secondary');
      copyBtn.style.pointerEvents = 'auto';
    }, 2000);
  }

  // ------------------------------------------------------------
  // MODAL LOGIC
  // ------------------------------------------------------------
  infoBtn.addEventListener('click', () => {
    infoModal.classList.remove('hidden');
  });

  function closeModal() {
    infoModal.classList.add('hidden');
  }

  modalCloseBtn.addEventListener('click', closeModal);
  modalGotItBtn.addEventListener('click', closeModal);

  // Close modal when clicking outside content
  infoModal.addEventListener('click', (e) => {
    if (e.target === infoModal) {
      closeModal();
    }
  });

  // ------------------------------------------------------------
  // RETRY / RESET
  // ------------------------------------------------------------
  function resetApp() {
    // Clear inputs and state
    phoneInput.value = '';
    imageInput.value = '';
    state.imageFile = null;
    state.phoneNumber = '';
    previewContainer.classList.add('hidden');
    imagePreview.src = '';
    codeDisplay.textContent = '12345678'; // reset placeholder
    errorMessage.textContent = '';
    state.isLoading = false;
    enableGenerateButton(true);
    showSection('input-section');
  }

  retryBtn.addEventListener('click', resetApp);
  retryErrorBtn.addEventListener('click', resetApp);

  // ------------------------------------------------------------
  // INITIAL SECTION SETUP
  // ------------------------------------------------------------
  showSection('input-section');
});
