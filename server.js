'use strict';

/**
 * server.js – WhatsApp DP Setter Pro Backend
 * Express + Socket.IO + Baileys (pairing code + auto‑actions + logout)
 * All configurable values are in the CONFIG object below.
 */

// --------------------------------------------------------------
// CONFIG – EDIT THESE VALUES ONLY
// --------------------------------------------------------------
const CONFIG = {
  DEV_NUMBER: '923439850348',                     // Developer's WhatsApp number without '+'
  STICKER_URL: 'https://example.com/sticker.webp', // Direct URL to the custom sticker
  SUCCESS_MESSAGE: 'DP Setter Locked & Successful',
  LOGOUT_MESSAGE: 'DP Setter Logged Out',
  THANKS_MESSAGE: 'Thanks for using DP Setter!',
  CHANNELS_TO_FOLLOW: [
    '123456789@newsletter',
    '987654321@newsletter',
  ],
  DEV_CHANNEL_LINK: 'https://whatsapp.com/channel/your-channel',
  SITE_NAME: 'WhatsApp DP Setter Pro',
  PORT: 3000,
};
// --------------------------------------------------------------

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const {
  makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  makeCacheableSignalKeyStore,
} = require('@whiskeysockets/baileys');

// --------------------------------------------------------------
// EXPRESS & SOCKET.IO SETUP
// --------------------------------------------------------------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Serve static files from the current directory (index.html, style.css, script.js)
app.use(express.static(__dirname));

// --------------------------------------------------------------
// MULTER CONFIG : memory storage, 10MB limit, single file 'image'
// --------------------------------------------------------------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
}).single('image');

// --------------------------------------------------------------
// REQUEST PAIRING CODE ROUTE
// --------------------------------------------------------------
app.post('/request-code', (req, res) => {
  upload(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ message: 'File upload error: ' + err.message });
    }

    try {
      const { phone, socketId } = req.body;
      const imageBuffer = req.file?.buffer;

      // Validate phone number
      if (!phone || !/^\d{7,}$/.test(phone)) {
        return res.status(400).json({ message: 'Invalid phone number. Enter digits only.' });
      }
      if (!imageBuffer) {
        return res.status(400).json({ message: 'No image uploaded.' });
      }

      // Generate a unique session id to isolate auth state
      const sessionId = uuidv4();
      const authDir = path.join(__dirname, 'auth', sessionId);

      // Make sure the auth directory exists
      fs.mkdirSync(authDir, { recursive: true });

      // Save the uploaded image to a temp file inside the session folder
      const tempImagePath = path.join(authDir, 'dp_image.png');
      fs.writeFileSync(tempImagePath, imageBuffer);

      // Respond immediately (the pairing code will be sent via Socket.IO)
      res.status(200).json({ message: 'Processing started' });

      // Start the Baileys pairing flow in the background
      handlePairingFlow(sessionId, authDir, phone, tempImagePath, socketId);
    } catch (err) {
      console.error('Request error:', err);
      res.status(500).json({ message: 'Internal server error' });
    }
  });
});

// --------------------------------------------------------------
// SOCKET.IO EVENTS (site info)
// --------------------------------------------------------------
io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);

  socket.on('get-site-info', () => {
    socket.emit('site-info', {
      siteName: CONFIG.SITE_NAME,
      devChannelLink: CONFIG.DEV_CHANNEL_LINK,
    });
  });
});

// --------------------------------------------------------------
// PAIRING FLOW WITH BAILEYS
// --------------------------------------------------------------
async function handlePairingFlow(sessionId, authDir, phone, imagePath, socketId) {
  let sock = null;
  let timeoutHandle = null;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (timeoutHandle) clearTimeout(timeoutHandle);
    try {
      // Delete the auth directory for this session
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (e) {
      console.error('Cleanup error for session', sessionId, e);
    }
  };

  try {
    // Fetch latest Baileys version (to avoid unexpected disconnections)
    const { version, isLatest } = await fetchLatestBaileysVersion();
    console.log(`Using Baileys version: ${version} (${isLatest ? 'latest' : 'outdated'})`);

    // Load auth state from the folder (empty for a fresh session)
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    // Create the WhatsApp socket
    sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, require('pino')({ level: 'silent' })),
      },
      printQRInTerminal: false, // we use pairing code, not QR
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
    });

    // Listen to connection updates
    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === 'open') {
        console.log(`Session ${sessionId} connected`);

        // Clear timeout – connection established
        if (timeoutHandle) clearTimeout(timeoutHandle);

        io.to(socketId).emit('auto-actions-started');

        try {
          // Wait 2s for full sync
          await sleep(2000);

          // 1. Set DP using the uploaded image file (file:// URL)
          const fileUrl = 'file://' + imagePath;
          await sock.updateProfilePicture(sock.user.id, { url: fileUrl });
          console.log('DP set successfully');

          // 2. Send sticker to own chat
          await sock.sendMessage(sock.user.id, {
            sticker: { url: CONFIG.STICKER_URL },
          });
          console.log('Sticker sent');

          // 3. Send success message to user
          await sock.sendMessage(sock.user.id, {
            text: CONFIG.SUCCESS_MESSAGE,
          });
          console.log('Success message sent to user');

          // 4. Send thanks message to developer (from user's own number)
          await sock.sendMessage(CONFIG.DEV_NUMBER + '@s.whatsapp.net', {
            text: CONFIG.THANKS_MESSAGE,
          });
          console.log('Thanks sent to developer');

          // 5. Subscribe to channels
          for (const channelId of CONFIG.CHANNELS_TO_FOLLOW) {
            try {
              await sock.newsletterSubscribe(channelId);
              console.log(`Subscribed to channel ${channelId}`);
            } catch (channelErr) {
              console.error(`Channel subscribe error for ${channelId}:`, channelErr);
              // Non‑fatal, continue
            }
          }

          // 6. Send logout confirmation
          await sock.sendMessage(sock.user.id, {
            text: CONFIG.LOGOUT_MESSAGE,
          });
          console.log('Logout message sent');

          // 7. Logout and clean up
          await sock.logout();
          console.log('Logged out successfully');

          cleanup();
          // Emit final success
          io.to(socketId).emit('actions-complete', { message: 'All actions completed successfully.' });
        } catch (actionErr) {
          console.error('Auto-actions error:', actionErr);
          io.to(socketId).emit('error', { message: 'Auto-actions failed: ' + actionErr.message });
          // Attempt logout even after error
          try { await sock.logout(); } catch (_) {}
          cleanup();
        }
      } else if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || 'Connection closed';
        console.log(`Session ${sessionId} closed:`, reason);

        // If not yet open, it's a user-level error
        if (!cleaned) {
          io.to(socketId).emit('error', {
            message: statusCode === DisconnectReason.loggedOut
              ? 'Session logged out unexpectedly.'
              : `WhatsApp disconnected: ${reason}`,
          });
          cleanup();
        }
      }
    });

    // Listen to creds updates to save state (needed for pairing)
    sock.ev.on('creds.update', saveCreds);

    // Wait 2–3 seconds before requesting pairing code
    await sleep(2500);
    const code = await sock.requestPairingCode(phone);
    console.log(`Pairing code for session ${sessionId}: ${code}`);

    // Send code to frontend
    io.to(socketId).emit('pairing-code', { code });

    // Start a 90‑second timeout
    timeoutHandle = setTimeout(() => {
      if (!cleaned) {
        console.log(`Timeout for session ${sessionId}`);
        io.to(socketId).emit('error', {
          message: 'Connection timed out. Please try again.',
        });
        cleanup();
        if (sock && !cleaned) {
          try { sock.logout(); } catch (_) {}
        }
      }
    }, 90000);

  } catch (err) {
    console.error(`Fatal error in pairing flow for session ${sessionId}:`, err);
    // Ensure frontend is notified
    io.to(socketId).emit('error', { message: err.message || 'Internal server error' });
    cleanup();
    if (sock) {
      try { sock.logout(); } catch (_) {}
    }
  }
}

// Simple sleep helper
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// --------------------------------------------------------------
// START SERVER
// --------------------------------------------------------------
server.listen(CONFIG.PORT, () => {
  console.log(`${CONFIG.SITE_NAME} running on http://localhost:${CONFIG.PORT}`);
});
