const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const { Boom } = require('@hapi/boom');
const NodeCache = require('node-cache');
const P = require('pino');
require('dotenv').config();

// Baileys imports
const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { proto } = require('@whiskeysockets/baileys');

// ==================== CONFIGURATION ====================
const CONFIG = {
    port: process.env.PORT || 3000,
    viewDelay: 500,
    blacklist: [],
    logToConsole: true,
    saveViewedIds: true
};

// ==================== INITIALIZATION ====================
const app = express();
const server = http.createServer(app);
const io = socketIO(server);
const msgRetryCounterCache = new NodeCache();

// Store for viewed statuses
const viewedStatuses = new Set();
let statusCount = 0;

// Serve static files
app.use(express.static(path.join(__dirname, 'public')));

// ==================== LOAD SAVED STATUSES ====================
const VIEWED_FILE = path.join(__dirname, 'viewed-statuses.json');
if (CONFIG.saveViewedIds && fs.existsSync(VIEWED_FILE)) {
    try {
        const data = JSON.parse(fs.readFileSync(VIEWED_FILE));
        data.forEach(id => viewedStatuses.add(id));
        console.log(`📂 Loaded ${viewedStatuses.size} previously viewed statuses`);
    } catch (e) {
        console.log('No previous status data found');
    }
}

// ==================== SAVE VIEWED STATUSES ====================
function saveViewedStatuses() {
    if (!CONFIG.saveViewedIds) return;
    const data = Array.from(viewedStatuses);
    fs.writeFileSync(VIEWED_FILE, JSON.stringify(data));
    console.log(`💾 Saved ${data.length} viewed statuses`);
}

// Save every 5 minutes
setInterval(saveViewedStatuses, 5 * 60 * 1000);

// ==================== BAALEYS WHATSAPP CLIENT ====================
async function startBot() {
    console.log('🚀 Initializing Baileys WhatsApp client...');
    
    // Delete corrupted session if this keeps happening
    const sessionPath = path.join(__dirname, 'session-data');
    
    try {
        // Load authentication state
        const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

        // Create socket connection with PROPER CONFIGURATION
        const sock = makeWASocket({
            auth: state,
            msgRetryCounterCache,
            logger: P({ level: 'error' }), // Only show errors
            printQRInTerminal: false,
            browser: ['Musty Status Viewer', 'Chrome', '120.0.0'], // Fixed version
            syncFullHistory: false,
            markOnlineOnConnect: false,
            generateHighQualityLinkPreview: false,
            
            // CRITICAL: Add these connection options [citation:1]
            connectTimeoutMs: 60000, // 60 seconds timeout
            keepAliveIntervalMs: 25000, // 25 seconds keep-alive
            retryRequestDelayMs: 250,
            defaultQueryTimeoutMs: 60000,
            
            // FIX: Set a stable WhatsApp version [citation:6]
            version: [2, 3000, 1015013647] // Stable version
        });

        // Handle connection updates properly [citation:7]
        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            // QR Code received
            if (qr) {
                console.log('📱 QR Code generated - scan with WhatsApp');
                try {
                    const qrDataUrl = await QRCode.toDataURL(qr);
                    io.emit('qr', qrDataUrl);
                    io.emit('status', 'awaiting_scan');
                } catch (err) {
                    console.error('QR generation error:', err);
                }
            }

            // Connection status changes
            if (connection === 'close') {
                const statusCode = (lastDisconnect?.error instanceof Boom)?.output?.statusCode;
                
                console.log('❌ Connection closed with code:', statusCode);
                
                // Handle different disconnect reasons [citation:1]
                if (statusCode === DisconnectReason.loggedOut) {
                    console.log('🚫 Logged out - delete session folder and restart');
                    io.emit('status', 'auth_failure');
                    io.emit('message', 'Logged out - Please restart and scan QR again');
                    
                    // Don't auto-reconnect if logged out
                    return;
                } 
                else if (statusCode === DisconnectReason.restartRequired) {
                    console.log('🔄 Restart required - reconnecting...');
                    // Reconnect for restart required [citation:7]
                    setTimeout(() => startBot(), 1000);
                }
                else if (statusCode === 405) {
                    console.log('⚠️ Method Not Allowed - version issue, retrying...');
                    // Try again with different version
                    setTimeout(() => startBot(), 3000);
                }
                else {
                    console.log('🔄 Reconnecting in 5 seconds...');
                    io.emit('status', 'disconnected');
                    io.emit('message', 'Disconnected. Reconnecting...');
                    
                    // Reconnect for other errors
                    setTimeout(() => startBot(), 5000);
                }
            } 
            else if (connection === 'open') {
                console.log('✅ Bot is connected and ready!');
                io.emit('status', 'ready');
                io.emit('message', 'Bot is online and viewing statuses');
                
                // Get user info
                if (sock.user) {
                    console.log(`📱 Logged in as: ${sock.user.name || sock.user.id}`);
                }
            }
            else if (connection === 'connecting') {
                console.log('⏳ Connecting to WhatsApp...');
            }
        });

        // Save authentication credentials
        sock.ev.on('creds.update', saveCreds);

        // ==================== MAIN FEATURE: VIEW STATUS UPDATES ====================
        sock.ev.on('messages.upsert', async ({ messages, type }) => {
            // Only process new messages
            if (type !== 'notify' && type !== 'append') return;

            for (const msg of messages) {
                try {
                    // Check if this is a status update
                    const isStatus = msg.key?.remoteJid === 'status@broadcast';
                    
                    if (!isStatus) continue;

                    // Get message ID for deduplication
                    const msgId = msg.key?.id;
                    if (!msgId) continue;

                    // Skip if already viewed
                    if (viewedStatuses.has(msgId)) {
                        continue;
                    }

                    // Mark as viewed
                    viewedStatuses.add(msgId);
                    statusCount++;

                    // Mark status as read (viewed)
                    await sock.readMessages([msg.key]);

                    // Get sender info
                    const senderName = msg.pushName || 'Unknown';
                    
                    // Get status type
                    let statusType = 'text';
                    if (msg.message?.imageMessage) statusType = 'image';
                    else if (msg.message?.videoMessage) statusType = 'video';
                    else if (msg.message?.audioMessage) statusType = 'audio';
                    
                    const emoji = statusType === 'image' ? '🖼️' : 
                                 statusType === 'video' ? '🎥' : 
                                 statusType === 'audio' ? '🎵' : '📝';

                    // Log to console
                    if (CONFIG.logToConsole) {
                        const time = new Date().toLocaleTimeString();
                        console.log(`[${time}] ${emoji} Viewed ${statusType} from ${senderName} (Total: ${statusCount})`);
                    }

                    // Emit to dashboard
                    io.emit('status-viewed', {
                        contact: senderName,
                        type: statusType,
                        time: new Date().toISOString(),
                        total: statusCount
                    });

                    // Small delay to avoid overwhelming
                    await new Promise(resolve => setTimeout(resolve, CONFIG.viewDelay));

                    // Clean up old entries periodically
                    if (viewedStatuses.size > 2000) {
                        const iterator = viewedStatuses.values();
                        for (let i = 0; i < 500; i++) {
                            viewedStatuses.delete(iterator.next().value);
                        }
                    }

                } catch (error) {
                    console.error('❌ Error viewing status:', error.message);
                }
            }
        });

        return sock;

    } catch (error) {
        console.error('❌ Fatal error starting bot:', error);
        console.log('🔄 Retrying in 10 seconds...');
        setTimeout(() => startBot(), 10000);
    }
}

// ==================== EXPRESS ROUTES ====================
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// API endpoint to get bot status
app.get('/api/status', (req, res) => {
    res.json({
        status: 'running',
        viewedCount: statusCount,
        uptime: process.uptime()
    });
});

// API endpoint to reset session
app.post('/api/reset', (req, res) => {
    const sessionPath = path.join(__dirname, 'session-data');
    try {
        fs.rmSync(sessionPath, { recursive: true, force: true });
        console.log('🗑️ Session deleted - restart to scan new QR');
        res.json({ success: true, message: 'Session reset. Restart bot.' });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// ==================== START SERVER ====================
server.listen(CONFIG.port, () => {
    console.log(`🌐 Web server running at http://localhost:${CONFIG.port}`);
    console.log(`🎨 Rotating "MUSTY" design active!`);
    
    // Add small delay before starting bot
    setTimeout(() => {
        startBot().catch(err => {
            console.error('Failed to start bot:', err);
        });
    }, 1000);
});

// Handle graceful shutdown
process.on('SIGINT', async () => {
    console.log('\n📴 Shutting down...');
    saveViewedStatuses();
    process.exit(0);
});