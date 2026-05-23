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

// Market sessions (24h ET)
const marketSessions = [
    { name: 'ASIA', open: '19:00' },
    { name: 'FRANKFURT', open: '02:00' },
    { name: 'LONDON', open: '03:00' },
    { name: 'NEW YORK', open: '09:30' }
];

// Default custom alerts
const defaultAlerts = Array.from({ length: 10 }, (_, i) => ({
    id: i, time: '', enabled: false, label: `Alert ${i+1}`
}));

// ========== NEWS DATA ==========
const majorUSEconomicEvents = [
    { name: 'Non-Farm Payrolls', keyword: 'Nonfarm Payrolls', impact: 'high', typical: '08:30', day: 'Friday', monthly: true },
    { name: 'CPI (MoM)', keyword: 'CPI', impact: 'high', typical: '08:30', monthly: true },
    { name: 'PPI (MoM)', keyword: 'PPI', impact: 'high', typical: '08:30', monthly: true },
    { name: 'FOMC Rate Decision', keyword: 'Fed Interest Rate Decision', impact: 'high', typical: '14:00', monthly: false },
    { name: 'GDP (QoQ)', keyword: 'GDP', impact: 'high', typical: '08:30', monthly: true },
    { name: 'Retail Sales (MoM)', keyword: 'Retail Sales', impact: 'high', typical: '08:30', monthly: true },
    { name: 'Unemployment Claims', keyword: 'Initial Jobless Claims', impact: 'high', typical: '08:30', day: 'Thursday', weekly: true },
    { name: 'ISM Manufacturing PMI', keyword: 'ISM Manufacturing PMI', impact: 'high', typical: '10:00', monthly: true },
    { name: 'ISM Services PMI', keyword: 'ISM Services PMI', impact: 'high', typical: '10:00', monthly: true },
    { name: 'Consumer Confidence', keyword: 'CB Consumer Confidence', impact: 'high', typical: '10:00', monthly: true },
    { name: 'Durable Goods Orders', keyword: 'Durable Goods Orders', impact: 'high', typical: '08:30', monthly: true },
    { name: 'New Home Sales', keyword: 'New Home Sales', impact: 'high', typical: '10:00', monthly: true },
    { name: 'Existing Home Sales', keyword: 'Existing Home Sales', impact: 'high', typical: '10:00', monthly: true },
    { name: 'Trade Balance', keyword: 'Trade Balance', impact: 'high', typical: '08:30', monthly: true },
    { name: 'Industrial Production', keyword: 'Industrial Production', impact: 'high', typical: '09:15', monthly: true },
    { name: 'Michigan Consumer Sentiment', keyword: 'Michigan Consumer Sentiment', impact: 'high', typical: '10:00', monthly: true },
    { name: 'ADP Employment Change', keyword: 'ADP Employment Change', impact: 'high', typical: '08:15', monthly: true },
    { name: 'JOLTS Job Openings', keyword: 'JOLTS Job Openings', impact: 'high', typical: '10:00', monthly: true },
    { name: 'Fed Chair Powell Speech', keyword: 'Powell', impact: 'high', typical: '10:00', monthly: false },
    { name: 'FOMC Minutes', keyword: 'FOMC Minutes', impact: 'high', typical: '14:00', monthly: false }
];

const majorCompanies = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA', 'TSLA', 'JPM', 'BAC', 'WMT'];

// Fetch real earnings calendar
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
    } catch (err) {
        console.error('Failed to fetch earnings:', err);
    }
    return [];
}

// Generate economic calendar for a specific week
function generateWeeklyEconomicCalendar(weekOffset = 0) {
    const now = new Date();
    const currentDay = now.getDay();
    
    // Calculate Monday of the target week
    const monday = new Date(now);
    const daysUntilMonday = currentDay === 0 ? 1 : (8 - currentDay);
    monday.setDate(now.getDate() + daysUntilMonday + (weekOffset * 7));
    monday.setHours(0, 0, 0, 0);
    
    // Friday of target week
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);
    friday.setHours(23, 59, 59, 999);
    
    const events = [];
    
    majorUSEconomicEvents.forEach((eventTemplate, index) => {
        let eventDate = new Date(monday);
        
        if (eventTemplate.day) {
            const dayMap = { 'Monday': 0, 'Tuesday': 1, 'Wednesday': 2, 'Thursday': 3, 'Friday': 4 };
            const targetDay = dayMap[eventTemplate.day];
            eventDate.setDate(monday.getDate() + targetDay);
        } else if (eventTemplate.monthly) {
            const dayOffset = (index % 5);
            eventDate.setDate(monday.getDate() + dayOffset);
        } else {
            const randomDay = Math.floor(Math.random() * 5);
            eventDate.setDate(monday.getDate() + randomDay);
        }
        
        const timeParts = eventTemplate.typical.split(':');
        eventDate.setHours(parseInt(timeParts[0]), parseInt(timeParts[1]), 0, 0);
        
        if (eventDate >= monday && eventDate <= friday) {
            events.push({
                name: eventTemplate.name,
                date: eventDate.toISOString(),
                time: eventTemplate.typical,
                type: 'economic',
                impact: eventTemplate.impact,
                keyword: eventTemplate.keyword
            });
        }
    });
    
    events.sort((a, b) => new Date(a.date) - new Date(b.date));
    return events;
}

// ========== WEEKEND DETECTION ==========
function isWeekend() {
    const weekday = getCurrentETWeekday();
    return weekday === 0 || weekday === 6; // Sunday or Saturday
}

// ========== NEWS CACHE ==========
let newsCache = {
    economic: [],
    earnings: [],
    all: [],
    lastUpdated: null,
    weekOffset: 0 // 0 = current week, 1 = next week, etc.
};

async function updateNewsCache() {
    const now = Date.now();
    const weekend = isWeekend();
    const targetWeekOffset = weekend ? 1 : 0; // Show next week on weekends
    
    // Check if cache needs updating
    const needsUpdate = !newsCache.lastUpdated || 
                        (now - newsCache.lastUpdated) > 3600000 ||
                        newsCache.weekOffset !== targetWeekOffset ||
                        (!newsCache.economic.length && !newsCache.earnings.length);
    
    if (needsUpdate) {
        console.log(`Updating news cache for week offset: ${targetWeekOffset} (${weekend ? 'weekend - showing next week' : 'weekday - showing current week'})`);
        
        newsCache.economic = generateWeeklyEconomicCalendar(targetWeekOffset);
        newsCache.earnings = await fetchEarningsCalendar(targetWeekOffset);
        newsCache.all = [...newsCache.economic, ...newsCache.earnings]
            .sort((a, b) => new Date(a.date) - new Date(b.date));
        newsCache.lastUpdated = now;
        newsCache.weekOffset = targetWeekOffset;
        
        fs.writeFileSync(NEWS_FILE, JSON.stringify(newsCache, null, 2));
        console.log('News cache updated:', newsCache.economic.length, 'economic events,', 
                    newsCache.earnings.length, 'earnings');
    }
}

function loadNewsCache() {
    try {
        if (fs.existsSync(NEWS_FILE)) {
            const data = fs.readFileSync(NEWS_FILE, 'utf8');
            const cached = JSON.parse(data);
            if (cached.lastUpdated && (Date.now() - cached.lastUpdated) < 86400000) {
                // Check if weekend status matches
                const weekend = isWeekend();
                const targetOffset = weekend ? 1 : 0;
                if (cached.weekOffset === targetOffset) {
                    newsCache = cached;
                    console.log('Loaded cached news (valid)');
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

// ========== API ENDPOINTS ==========
app.get('/api/alerts', (req, res) => res.json(customAlerts));

app.post('/api/alerts', (req, res) => {
    const newAlerts = req.body;
    if (!Array.isArray(newAlerts)) return res.status(400).json({ error: 'Expected array' });
    customAlerts = newAlerts;
    saveAlerts(customAlerts);
    res.json({ success: true });
});

app.get('/api/calendar', (req, res) => {
    const now = new Date();
    const economic = newsCache.economic.filter(e => new Date(e.date) > now);
    const earnings = newsCache.earnings.filter(e => new Date(e.date) > now);
    const all = [...economic, ...earnings].sort((a, b) => new Date(a.date) - new Date(b.date));
    
    res.json({
        economic,
        earnings,
        all,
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
            console.log(`Alert sent to ${chatId}`);
        } catch (err) {
            console.error(`Failed to send to ${chatId}:`, err);
        }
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
    const weekend = isWeekend();

    // ----- Session alerts -----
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
                sendTelegramMessage(`🔔 <b>${sess.name} opens in 5 minutes</b> at ${format12hFrom24h(sess.open)} ET`);
                setTimeout(() => delete lastSessionAlert[key], 60000);
            }
        }
    }

    // ----- Custom alerts (weekdays only, not on weekends) -----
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

    // ----- News alerts (only for current week events, not previews) -----
    // Skip news alerts if we're showing next week preview
    if (!weekend || newsCache.weekOffset === 0) {
        const allNews = [...newsCache.economic, ...newsCache.earnings];
        for (const event of allNews) {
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

// Update news cache every hour
cron.schedule('0 * * * *', () => {
    updateNewsCache();
});

// Also update at midnight ET (when day changes)
cron.schedule('0 0 * * *', () => {
    console.log('Midnight update - refreshing news cache');
    updateNewsCache();
});

// ========== STARTUP ==========
loadNewsCache();
updateNewsCache();

app.listen(PORT, () => {
    console.log(`Backend running on port ${PORT}`);
    console.log('Weekend detection active: shows next week on Sat/Sun');
});
