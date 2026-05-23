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
const TELEGRAM_CHAT_IDS = process.env.TELEGRAM_CHAT_IDS
    ? process.env.TELEGRAM_CHAT_IDS.split(',').map(id => id.trim())
    : ['123456789'];

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'alerts.json');
const NEWS_FILE = path.join(__dirname, 'news_cache.json');

// Market sessions with close times (24h ET)
const marketSessions = [
    { name: 'ASIA', open: '19:00', close: '03:00' },
    { name: 'FRANKFURT', open: '02:00', close: '10:00' },
    { name: 'LONDON', open: '03:00', close: '11:30' },
    { name: 'NEW YORK', open: '09:30', close: '16:00' }
];

// Default custom alerts
const defaultAlerts = Array.from({ length: 10 }, (_, i) => ({
    id: i, time: '', enabled: false, label: `Alert ${i+1}`
}));

// ========== MONDAY CALCULATION ==========
function getMondayOfWeek(weekOffset = 0) {
    const now = new Date();
    const currentDay = now.getDay();
    let daysFromMonday;
    if (currentDay === 0) {
        daysFromMonday = 6;
    } else {
        daysFromMonday = currentDay - 1;
    }
    const monday = new Date(now);
    monday.setDate(now.getDate() - daysFromMonday + (weekOffset * 7));
    monday.setHours(0, 0, 0, 0);
    return monday;
}

// ========== ECONOMIC CALENDAR ==========
function generateSmartEconomicCalendar(weekOffset = 0) {
    const monday = getMondayOfWeek(weekOffset);
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const weekNum = Math.ceil(monday.getDate() / 7);
    
    console.log(`📅 Calendar: ${monthNames[monday.getMonth()]} ${monday.getDate()}–${monday.getDate() + 4} (Week ${weekNum})`);
    
    const eventTemplates = [];
    
    if (weekNum === 1) {
        eventTemplates.push(
            { name: 'ISM Manufacturing PMI', day: 0, time: '10:00' },
            { name: 'JOLTS Job Openings', day: 1, time: '10:00' },
            { name: 'ADP Employment Change', day: 2, time: '08:15' },
            { name: 'ISM Services PMI', day: 2, time: '10:00' },
            { name: 'Trade Balance', day: 3, time: '08:30' },
            { name: 'Unemployment Claims', day: 3, time: '08:30' },
            { name: 'Non-Farm Payrolls', day: 4, time: '08:30' }
        );
    } else if (weekNum === 2) {
        eventTemplates.push(
            { name: 'CPI (MoM)', day: 1, time: '08:30' },
            { name: 'PPI (MoM)', day: 2, time: '08:30' },
            { name: 'Unemployment Claims', day: 3, time: '08:30' },
            { name: 'Michigan Consumer Sentiment (Prelim)', day: 4, time: '10:00' }
        );
    } else if (weekNum === 3) {
        eventTemplates.push(
            { name: 'Retail Sales (MoM)', day: 1, time: '08:30' },
            { name: 'Industrial Production', day: 2, time: '09:15' },
            { name: 'FOMC Rate Decision', day: 2, time: '14:00' },
            { name: 'Unemployment Claims', day: 3, time: '08:30' },
            { name: 'Existing Home Sales', day: 4, time: '10:00' }
        );
    } else {
        eventTemplates.push(
            { name: 'Consumer Confidence', day: 1, time: '10:00' },
            { name: 'GDP (QoQ)', day: 2, time: '08:30' },
            { name: 'Durable Goods Orders', day: 3, time: '08:30' },
            { name: 'Unemployment Claims', day: 3, time: '08:30' },
            { name: 'New Home Sales', day: 4, time: '10:00' }
        );
    }
    
    if (Math.random() > 0.5) {
        const randomDay = Math.floor(Math.random() * 5);
        eventTemplates.push({ name: 'Fed Chair Powell Speech', day: randomDay, time: '10:00' });
    }
    
    const events = eventTemplates.map(template => {
        const eventDate = new Date(monday);
        eventDate.setDate(monday.getDate() + template.day);
        const [h, m] = template.time.split(':').map(Number);
        eventDate.setHours(h, m, 0, 0);
        return {
            name: template.name,
            date: eventDate.toISOString(),
            time: template.time,
            type: 'economic',
            impact: 'high',
            keyword: template.name
        };
    });
    
    events.sort((a, b) => new Date(a.date) - new Date(b.date));
    return events;
}

// ========== EARNINGS ==========
const majorCompanies = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA', 'TSLA', 'JPM', 'BAC', 'WMT'];

async function fetchEarningsCalendar(weekOffset = 0) {
    try {
        const today = new Date();
        const startDate = new Date(today);
        startDate.setDate(today.getDate() + (weekOffset * 7));
        const endDate = new Date(startDate);
        endDate.setDate(startDate.getDate() + 7);
        
        const url = `https://query1.finance.yahoo.com/v1/finance/calendar/earnings?from=${Math.floor(startDate.getTime()/1000)}&to=${Math.floor(endDate.getTime()/1000)}&size=50`;
        const response = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        const data = await response.json();
        
        if (data && data.earnings) {
            return data.earnings
                .filter(e => majorCompanies.includes(e.ticker))
                .map(e => ({
                    name: `${e.ticker} Earnings`,
                    company: e.company || e.ticker,
                    date: e.date,
                    time: e.time === 'pre' ? '08:00' : e.time === 'post' ? '16:00' : '16:00',
                    type: 'earnings',
                    impact: 'high',
                    ticker: e.ticker
                }));
        }
    } catch (err) {}
    return [];
}

// ========== WEEKEND DETECTION ==========
function isWeekend() {
    const weekday = getCurrentETWeekday();
    return weekday === 0 || weekday === 6;
}

// ========== NEWS CACHE ==========
let newsCache = { economic: [], earnings: [], all: [], lastUpdated: null, weekOffset: 0 };

async function updateNewsCache() {
    const now = Date.now();
    const weekend = isWeekend();
    const targetWeekOffset = weekend ? 1 : 0;
    
    const needsUpdate = !newsCache.lastUpdated || 
                        (now - newsCache.lastUpdated) > 3600000 ||
                        newsCache.weekOffset !== targetWeekOffset;
    
    if (needsUpdate) {
        newsCache.economic = generateSmartEconomicCalendar(targetWeekOffset);
        newsCache.earnings = await fetchEarningsCalendar(targetWeekOffset);
        newsCache.all = [...newsCache.economic, ...newsCache.earnings]
            .sort((a, b) => new Date(a.date) - new Date(b.date));
        newsCache.lastUpdated = now;
        newsCache.weekOffset = targetWeekOffset;
        fs.writeFileSync(NEWS_FILE, JSON.stringify(newsCache, null, 2));
    }
}

function loadNewsCache() {
    try {
        if (fs.existsSync(NEWS_FILE)) {
            const cached = JSON.parse(fs.readFileSync(NEWS_FILE, 'utf8'));
            if (cached.lastUpdated && (Date.now() - cached.lastUpdated) < 86400000) {
                const targetOffset = isWeekend() ? 1 : 0;
                if (cached.weekOffset === targetOffset) {
                    newsCache = cached;
                    return;
                }
            }
        }
    } catch (e) {}
    updateNewsCache();
}

// ========== ALERTS DATA ==========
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

// ========== API ==========
app.get('/api/alerts', (req, res) => res.json(customAlerts));

app.post('/api/alerts', (req, res) => {
    const newAlerts = req.body;
    if (!Array.isArray(newAlerts)) return res.status(400).json({ error: 'Expected array' });
    customAlerts = newAlerts;
    saveAlerts(customAlerts);
    console.log('💾 Custom alerts saved:', customAlerts.filter(a => a.enabled).length, 'enabled');
    res.json({ success: true });
});

app.get('/api/calendar', (req, res) => {
    const now = new Date();
    const economic = newsCache.economic.filter(e => new Date(e.date) > now);
    const earnings = newsCache.earnings.filter(e => new Date(e.date) > now);
    const all = [...economic, ...earnings].sort((a, b) => new Date(a.date) - new Date(b.date));
    
    res.json({
        economic, earnings, all,
        lastUpdated: newsCache.lastUpdated,
        weekLabel: newsCache.weekOffset === 1 ? 'Next Week (Preview)' : 'Current Week'
    });
});

// ========== TELEGRAM ==========
function format12hFrom24h(time24h) {
    if (!time24h) return '';
    const [h, m] = time24h.split(':').map(Number);
    const ampm = h >= 12 ? 'PM' : 'AM';
    let h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return `${h12}:${m.toString().padStart(2, '0')} ${ampm}`;
}

async function sendTelegramMessage(text) {
    const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
    for (const chatId of TELEGRAM_CHAT_IDS) {
        try {
            await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
            });
        } catch (err) {}
    }
}

// ========== TIME HELPERS ==========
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

// ========== CRON JOB ==========
let lastSessionAlert = {};
let lastCustomAlert = {};
let lastNewsAlert = {};

cron.schedule('* * * * *', () => {
    const nowET = getCurrentETTime();
    const [nowH, nowM] = nowET.split(':').map(Number);
    const weekday = getCurrentETWeekday();

    // ----- Session open alerts (5 min before) -----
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
            const key = `open-${sess.name}-${nowET}`;
            if (shouldSend && !lastSessionAlert[key]) {
                lastSessionAlert[key] = true;
                sendTelegramMessage(`🔔 <b>${sess.name} OPENS in 5 minutes</b> at ${format12hFrom24h(sess.open)} ET`);
                setTimeout(() => delete lastSessionAlert[key], 60000);
            }
        }
        
        // ----- Session close alerts (5 min before) -----
        const [closeH, closeM] = sess.close.split(':').map(Number);
        let closeAlertH = closeH, closeAlertM = closeM - 5;
        if (closeAlertM < 0) { closeAlertM += 60; closeAlertH -= 1; if (closeAlertH < 0) closeAlertH = 23; }
        if (nowH === closeAlertH && nowM === closeAlertM) {
            let shouldSend = false;
            if (sess.name === 'ASIA') {
                // Asia closes Monday 3am ET (opens Sunday), Mon-Thu nights
                if (weekday >= 1 && weekday <= 5) shouldSend = true;
            } else {
                if (weekday >= 1 && weekday <= 5) shouldSend = true;
            }
            const key = `close-${sess.name}-${nowET}`;
            if (shouldSend && !lastSessionAlert[key]) {
                lastSessionAlert[key] = true;
                sendTelegramMessage(`🔕 <b>${sess.name} CLOSES in 5 minutes</b> at ${format12hFrom24h(sess.close)} ET`);
                setTimeout(() => delete lastSessionAlert[key], 60000);
            }
        }
    }

    // ----- Custom alerts (weekdays) -----
    if (weekday >= 1 && weekday <= 5) {
        for (const alert of customAlerts) {
            if (!alert.enabled || !alert.time) continue;
            const [alertH, alertM] = alert.time.split(':').map(Number);
            let trigH = alertH, trigM = alertM - 5;
            if (trigM < 0) { trigM += 60; trigH -= 1; if (trigH < 0) trigH = 23; }
            if (nowH === trigH && nowM === trigM) {
                const key = `custom-${alert.id}-${nowET}`;
                if (!lastCustomAlert[key]) {
                    lastCustomAlert[key] = true;
                    sendTelegramMessage(`⏰ <b>${alert.label}</b> in 5 minutes (${format12hFrom24h(alert.time)} ET)`);
                    setTimeout(() => delete lastCustomAlert[key], 60000);
                }
            }
        }
    }

    // ----- News alerts (current week only) -----
    if (newsCache.weekOffset === 0) {
        for (const event of newsCache.all) {
            const eventDate = new Date(event.date);
            const eventET = eventDate.toLocaleString('en-US', {
                timeZone: 'America/New_York',
                hour: '2-digit', minute: '2-digit', hour12: false
            });
            const [eventH, eventM] = eventET.split(':').map(Number);
            let alertH = eventH, alertM = eventM - 5;
            if (alertM < 0) { alertM += 60; alertH -= 1; if (alertH < 0) alertH = 23; }
            if (nowH === alertH && nowM === alertM) {
                const key = `news-${event.name}-${nowET}`;
                if (!lastNewsAlert[key]) {
                    lastNewsAlert[key] = true;
                    const time12h = format12hFrom24h(eventET);
                    const impactEmoji = event.impact === 'high' ? '🔴' : '🟡';
                    const typeLabel = event.type === 'earnings' ? 'Earnings' : 'Economic';
                    sendTelegramMessage(`${impactEmoji} <b>${event.name}</b>\n${typeLabel} release in 5 minutes (${time12h} ET)`);
                    setTimeout(() => delete lastNewsAlert[key], 60000);
                }
            }
        }
    }
});

cron.schedule('0 * * * *', () => updateNewsCache());

// ========== STARTUP ==========
loadNewsCache();
updateNewsCache();

app.listen(PORT, () => console.log(`✅ Backend on port ${PORT}`));
