// Connect to Socket.IO
const socket = io();

// DOM Elements
const qrPlaceholder = document.getElementById('qrPlaceholder');
const qrImage = document.getElementById('qrImage');
const statusDot = document.querySelector('.status-dot');
const statusText = document.getElementById('statusText');
const viewCount = document.getElementById('viewCount');
const botStatus = document.getElementById('botStatus');

let viewedCounter = 0;

// Socket event handlers
socket.on('connect', () => {
    console.log('Connected to server');
});

socket.on('qr', (qrDataUrl) => {
    // Hide placeholder, show QR
    qrPlaceholder.classList.add('hidden');
    qrImage.classList.remove('hidden');
    qrImage.src = qrDataUrl;
    
    // Update status
    statusDot.className = 'status-dot pending';
    statusText.textContent = 'Scan QR code with WhatsApp';
});

socket.on('status', (status) => {
    switch(status) {
        case 'awaiting_scan':
            statusDot.className = 'status-dot pending';
            statusText.textContent = 'Waiting for scan...';
            botStatus.textContent = 'Awaiting Scan';
            break;
            
        case 'authenticated':
            statusDot.className = 'status-dot pending';
            statusText.textContent = 'Authenticated! Logging in...';
            botStatus.textContent = 'Authenticated';
            break;
            
        case 'ready':
            statusDot.className = 'status-dot ready';
            statusText.textContent = 'Bot is online and viewing statuses';
            botStatus.textContent = 'Online';
            
            // Hide QR after successful login
            qrImage.classList.add('hidden');
            qrPlaceholder.classList.remove('hidden');
            qrPlaceholder.innerHTML = '<div class="loader"></div><p>Bot is running...</p>';
            break;
            
        case 'disconnected':
            statusDot.className = 'status-dot error';
            statusText.textContent = 'Disconnected';
            botStatus.textContent = 'Offline';
            break;
            
        case 'auth_failure':
            statusDot.className = 'status-dot error';
            statusText.textContent = 'Authentication failed';
            botStatus.textContent = 'Error';
            break;
    }
});

socket.on('status-viewed', (data) => {
    // Increment counter
    viewedCounter++;
    viewCount.textContent = viewedCounter;
    
    // Optional: Show notification
    if (viewedCounter % 10 === 0) {
        showNotification(`Viewed ${viewedCounter} statuses so far!`);
    }
});

socket.on('message', (msg) => {
    // Show temporary message
    const msgDiv = document.createElement('div');
    msgDiv.className = 'temporary-message';
    msgDiv.textContent = msg;
    document.querySelector('.card').appendChild(msgDiv);
    
    setTimeout(() => {
        msgDiv.remove();
    }, 3000);
});

// Helper function for notifications
function showNotification(text) {
    if (Notification.permission === 'granted') {
        new Notification('Status Viewer', { body: text });
    }
}

// Request notification permission
if (Notification.permission === 'default') {
    Notification.requestPermission();
}

// Fetch initial stats
fetch('/api/status')
    .then(res => res.json())
    .then(data => {
        if (data.status === 'connected') {
            botStatus.textContent = 'Connected';
        }
    });

// Add some interactive effects
document.querySelectorAll('.rotating-text').forEach(el => {
    el.addEventListener('mouseover', () => {
        el.style.animation = 'none';
        el.style.transform = 'scale(1.5)';
        el.style.color = 'rgba(255, 255, 255, 0.3)';
        el.style.transition = 'all 0.3s ease';
    });
    
    el.addEventListener('mouseout', () => {
        el.style.animation = 'rotate 10s linear infinite';
        el.style.transform = 'scale(1)';
        el.style.color = 'rgba(255, 255, 255, 0.1)';
    });
}); 