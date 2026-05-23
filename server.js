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
// Major US economic events (high impact - "red folder")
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

// Major company earnings (we'll fetch real data from an API)
const majorCompanies = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA', 'TSLA', 'JPM', 'BAC', 'WMT'];

// Fetch real earnings calendar from Yahoo Finance
async function fetchEarningsCalendar() {
    try {
        const today = new Date();
        const nextWeek = new Date(today);
        nextWeek.setDate(today.getDate() + 7);
        
        // Yahoo Finance earnings API
        const url = `https://query1.finance.yahoo.com/v1/finance/calendar/earnings?from=${Math.floor(today.getTime()/1000)}&to=${Math.floor(nextWeek.getTime()/1000)}&size=50`;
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

// Generate economic calendar for current week
function generateWeeklyEconomicCalendar() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const currentDate = now.getDate();
    const currentDay = now.getDay(); // 0=Sun, 1=Mon, ...
    
    // Get Monday of current week
    const monday = new Date(now);
    monday.setDate(currentDate - (currentDay === 0 ? 6 : currentDay - 1));
    monday.setHours(0, 0, 0, 0);
    
    // Get Friday of current week
    const friday = new Date(monday);
    friday.setDate(monday.getDate() + 4);
    friday.setHours(23, 59, 59, 999);
    
    const events = [];
    
    // Generate dates for each economic event
    majorUSEconomicEvents.forEach(eventTemplate => {
        // Check if this event occurs this week
        let eventDate = new Date(monday);
        
        if (eventTemplate.day) {
            // Specific day of week
            const dayMap = { 'Monday': 0, 'Tuesday': 1, 'Wednesday': 2, 'Thursday': 3, 'Friday': 4 };
            const targetDay = dayMap[eventTemplate.day];
            eventDate.setDate(monday.getDate() + targetDay);
        } else if (eventTemplate.monthly) {
            // Monthly events - typically in first/second week
            // For demo purposes, distribute across the week
            const dayOffset = (majorUSEconomicEvents.indexOf(eventTemplate) % 5);
            eventDate.setDate(monday.getDate() + dayOffset);
        } else {
            // Random weekday this week
            const randomDay = Math.floor(Math.random() * 5);
            eventDate.setDate(monday.getDate() + randomDay);
        }
        
        // Convert typical time to 24h format
        const timeParts = eventTemplate.typical.split(':');
        const eventHour = parseInt(timeParts[0]);
        const eventMinute = parseInt(timeParts[1]);
        
        eventDate.setHours(eventHour, eventMinute, 0, 0);
        
        // Only include if within this week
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
    
    // Sort by date
    events.sort((a, b) => new Date(a.date) - new Date(b.date));
    
    return events;
}

// Cache for news data (refreshes every hour)
let newsCache = {
    economic: [],
    earnings: [],
    lastUpdated: null
};

async function updateNewsCache() {
    const now = Date.now();
    // Update every hour or if cache is empty
    if (!newsCache.lastUpdated || (now - newsCache.lastUpdated) > 3600000 || 
        (!newsCache.economic.length && !newsCache.earnings.length)) {
        
        newsCache.economic = generateWeeklyEconomicCalendar();
        newsCache.earnings = await fetchEarningsCalendar();
        newsCache.lastUpdated = now;
        
        // Save to file
        fs.writeFileSync(NEWS_FILE, JSON.stringify(newsCache, null, 2));
        console.log('News cache updated:', newsCache.economic.length, 'economic events,', 
                    newsCache.earnings.length, 'earnings');
    }
}

// Load cached news on startup
function loadNewsCache() {
    try {
        if (fs.existsSync(NEWS_FILE)) {
            const data = fs.readFileSync(NEWS_FILE, 'utf8');
            const cached = JSON.parse(data);
            // Use cache if less than 24 hours old
            if (cached.lastUpdated && (Date.now() - cached.lastUpdated) < 86400000) {
                newsCache = cached;
                console.log('Loaded cached news');
                return;
            }
        }
    } catch (e) {}
    // Generate fresh data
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

// New: News/Calendar endpoint
app.get('/api/calendar', (req, res) => {
    // Filter out past events
    const now = new Date();
    const economic = newsCache.economic.filter(e => new Date(e.date) > now);
    const earnings = newsCache.earnings.filter(e => new Date(e.date) > now);
    
    res.json({
        economic,
        earnings,
        lastUpdated: newsCache.lastUpdated,
        all: [...economic, ...earnings].sort((a, b) => new Date(a.date) - new Date(b.date))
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
    const now = new Date();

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

    // ----- News alerts (5 min before each event) -----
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
});

// Update news cache every hour
cron.schedule('0 * * * *', () => {
    updateNewsCache();
});

// ========== STARTUP ==========
loadNewsCache();
updateNewsCache();

app.listen(PORT, () => {
    console.log(`Backend running on port ${PORT}`);
    console.log('News alerts active for economic events and earnings');
});
