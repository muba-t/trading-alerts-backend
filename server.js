const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

// ========== CONFIGURATION ==========
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN || 'YOUR_BOT_TOKEN';
// Comma-separated chat IDs in env, or hardcoded array
const TELEGRAM_CHAT_IDS = process.env.TELEGRAM_CHAT_IDS
    ? process.env.TELEGRAM_CHAT_IDS.split(',').map(id => id.trim())
    : ['123456789']; // fallback – REPLACE with your actual IDs

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'alerts.json');

// Market sessions (24h ET)
const marketSessions = [
    { name: 'ASIA', open: '19:00' },      // 7:00 PM
    { name: 'FRANKFURT', open: '02:00' }, // 2:00 AM
    { name: 'LONDON', open: '03:00' },    // 3:00 AM
    { name: 'NEW YORK', open: '09:30' }   // 9:30 AM
];

// Default custom alerts (10 slots)
const defaultAlerts = Array.from({ length: 10 }, (_, i) => ({
    id: i,
    time: '',
    enabled: false,
    label: `Alert ${i+1}`
}));

// Load/save alerts
function loadAlerts() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        }
    } catch (e) {}
    return defaultAlerts;
}
function saveAlerts(alerts) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(alerts, null, 2));
}
let customAlerts = loadAlerts();

// API
app.get('/api/alerts', (req, res) => res.json(customAlerts));
app.post('/api/alerts', (req, res) => {
    const newAlerts = req.body;
    if (!Array.isArray(newAlerts)) return res.status(400).json({ error: 'Expected array' });
    customAlerts = newAlerts;
    saveAlerts(customAlerts);
    res.json({ success: true });
});

// Telegram sender
async function sendTelegramMessage(text) {
    const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
    for (const chatId of TELEGRAM_CHAT_IDS) {
        try {
            await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
            });
            console.log(`Alert sent to ${chatId}`);
        } catch (err) {
            console.error(`Failed to send to ${chatId}:`, err);
        }
    }
}

// Time helpers
function getCurrentETTime() {
    return new Date().toLocaleString('en-US', {
        timeZone: 'America/New_York',
        hour: '2-digit', minute: '2-digit', hour12: false
    });
}
function getCurrentETWeekday() {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', weekday: 'short'
    }).formatToParts(new Date());
    const w = parts.find(p => p.type === 'weekday')?.value;
    return { 'Sun':0, 'Mon':1, 'Tue':2, 'Wed':3, 'Thu':4, 'Fri':5, 'Sat':6 }[w];
}

// Alert checks
let lastSessionAlert = {};
let lastCustomAlert = {};

cron.schedule('* * * * *', () => {
    const nowET = getCurrentETTime();
    const [nowH, nowM] = nowET.split(':').map(Number);
    const weekday = getCurrentETWeekday();
    console.log(`Checking at ${nowET} ET, weekday ${weekday}`);

    // Session alerts (5 min before open)
    for (const sess of marketSessions) {
        const [openH, openM] = sess.open.split(':').map(Number);
        let alertH = openH, alertM = openM - 5;
        if (alertM < 0) { alertM += 60; alertH -= 1; if (alertH < 0) alertH = 23; }
        if (nowH === alertH && nowM === alertM) {
            let shouldSend = false;
            if (sess.name === 'ASIA') {
                if (weekday === 0 || (weekday >= 1 && weekday <= 4)) shouldSend = true;
            } else {
                if (weekday >= 1 && weekday <= 5) shouldSend = true;
            }
            const key = `${sess.name}-${nowET}`;
            if (shouldSend && !lastSessionAlert[key]) {
                lastSessionAlert[key] = true;
                sendTelegramMessage(`🔔 <b>${sess.name} opens in 5 minutes</b> at ${sess.open} ET`);
                setTimeout(() => delete lastSessionAlert[key], 60000);
            }
        }
    }

    // Custom alerts (5 min before stored time)
    for (const alert of customAlerts) {
        if (!alert.enabled || !alert.time) continue;
        const [alertH, alertM] = alert.time.split(':').map(Number);
        let trigH = alertH, trigM = alertM - 5;
        if (trigM < 0) { trigM += 60; trigH -= 1; if (trigH < 0) trigH = 23; }
        if (nowH === trigH && nowM === trigM) {
            const key = `custom-${alert.id}-${nowET}`;
            if (!lastCustomAlert[key]) {
                lastCustomAlert[key] = true;
                sendTelegramMessage(`⏰ <b>Custom Alert:</b> ${alert.label} in 5 minutes (${alert.time} ET)`);
                setTimeout(() => delete lastCustomAlert[key], 60000);
            }
        }
    }
});

app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));