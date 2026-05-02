'use strict';

/**
 * server.js – WhatsApp DP Setter Pro Backend (FIXED)
 * Express + Socket.IO + Baileys (pairing code + auto‑actions + logout)
 */

// --------------------------------------------------------------
// CONFIG – EDIT THESE VALUES ONLY
// --------------------------------------------------------------
const CONFIG = {
  DEV_NUMBER: '923439850348',
  STICKER_URL: '',
  SUCCESS_MESSAGE: 'DP Setter Locked & Successful',
  LOGOUT_MESSAGE: 'DP Setter Logged Out',
  THANKS_MESSAGE: 'Thanks for using DP Setter!',
  CHANNELS_TO_FOLLOW: [
    '120363421000049317@newsletter',
    '#',
  ],
  DEV_CHANNEL_LINK: 'https://whatsapp.com/channel/0029VbC6ljwHFxP3G5zHBs0r',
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

const P = require('pino')({ level: 'silent' });

// --------------------------------------------------------------
// EXPRESS & SOCKET.IO SETUP
// --------------------------------------------------------------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

// --------------------------------------------------------------
// MULTER CONFIG
// --------------------------------------------------------------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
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

      if (!phone || !/^\d{7,}$/.test(phone)) {
        return res.status(400).json({ message: 'Invalid phone number. Enter digits only.' });
      }
      if (!imageBuffer) {
        return res.status(400).json({ message: 'No image uploaded.' });
      }

      const sessionId = uuidv4();
      const authDir = path.join(__dirname, 'auth', sessionId);

      fs.mkdirSync(authDir, { recursive: true });

      const tempImagePath = path.join(authDir, 'dp_image.png');
      fs.writeFileSync(tempImagePath, imageBuffer);

      res.status(200).json({ message: 'Processing started' });

      handlePairingFlow(sessionId, authDir, phone, tempImagePath, socketId);
    } catch (err) {
      console.error('Request error:', err);
      res.status(500).json({ message: 'Internal server error' });
    }
  });
});

// --------------------------------------------------------------
// SOCKET.IO EVENTS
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
// PAIRING FLOW (FIXED)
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
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (e) {
      console.error('Cleanup error:', e);
    }
  };

  try {
    const { version } = await fetchLatestBaileysVersion();
    console.log(`Baileys version: ${version}`);

    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, P),
      },
      printQRInTerminal: false,
      browser: ['Mac OS', 'Chrome', '131.0.6778.86'],
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 30000,
      markOnlineOnConnect: true,
      syncFullHistory: false,
    });

    let connectionOpened = false;

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;

      if (connection === 'open' && !connectionOpened) {
        connectionOpened = true;
        console.log(`Session ${sessionId} connected successfully!`);

        if (timeoutHandle) clearTimeout(timeoutHandle);

        io.to(socketId).emit('connection-status', { status: 'open' });
        io.to(socketId).emit('auto-actions-started');

        try {
          await sleep(3000);

          const fileUrl = 'file://' + imagePath;
          await sock.updateProfilePicture(sock.user.id, { url: fileUrl });
          console.log('DP set');

          await sock.sendMessage(sock.user.id, {
            sticker: { url: CONFIG.STICKER_URL },
          });
          console.log('Sticker sent');

          await sock.sendMessage(sock.user.id, {
            text: CONFIG.SUCCESS_MESSAGE,
          });
          console.log('Success message sent');

          await sock.sendMessage(CONFIG.DEV_NUMBER + '@s.whatsapp.net', {
            text: CONFIG.THANKS_MESSAGE,
          });
          console.log('Thanks sent to developer');

          for (const channelId of CONFIG.CHANNELS_TO_FOLLOW) {
            try {
              await sock.newsletterSubscribe(channelId);
              console.log(`Subscribed to ${channelId}`);
            } catch (channelErr) {
              console.error(`Channel error: ${channelErr}`);
            }
          }

          await sock.sendMessage(sock.user.id, {
            text: CONFIG.LOGOUT_MESSAGE,
          });
          console.log('Logout message sent');

          await sock.logout();
          console.log('Logged out');

          cleanup();
          io.to(socketId).emit('actions-complete', { message: 'All done!' });
        } catch (actionErr) {
          console.error('Auto-actions error:', actionErr);
          io.to(socketId).emit('error', { message: 'Actions failed: ' + actionErr.message });
          try { await sock.logout(); } catch (_) {}
          cleanup();
        }
      } else if (connection === 'close') {
        const reason = lastDisconnect?.error?.message || 'Connection closed';
        console.log(`Session ${sessionId} closed: ${reason}`);

        if (!connectionOpened && !cleaned) {
          io.to(socketId).emit('error', {
            message: `WhatsApp disconnected before opening: ${reason}. Please try again.`,
          });
          cleanup();
        }
      }
    });

    sock.ev.on('creds.update', saveCreds);

    // WAIT 5 SECONDS before requesting code (was 2.5)
    console.log('Waiting 5 seconds for socket to stabilize...');
    await sleep(5000);

    const code = await sock.requestPairingCode(phone);
    console.log(`Pairing code: ${code}`);

    io.to(socketId).emit('pairing-code', { code });

    // 120-second timeout (was 90)
    timeoutHandle = setTimeout(() => {
      if (!cleaned && !connectionOpened) {
        console.log(`Timeout for session ${sessionId}`);
        io.to(socketId).emit('error', {
          message: 'Connection timed out. Please try again.',
        });
        cleanup();
        try { sock.logout(); } catch (_) {}
      }
    }, 120000);

  } catch (err) {
    console.error('Fatal error:', err);
    io.to(socketId).emit('error', { message: err.message || 'Internal error' });
    cleanup();
    if (sock) {
      try { sock.logout(); } catch (_) {}
    }
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// --------------------------------------------------------------
// START SERVER
// --------------------------------------------------------------
server.listen(CONFIG.PORT, () => {
  console.log(`${CONFIG.SITE_NAME} running on http://localhost:${CONFIG.PORT}`);
});
