const express = require('express');
const path = require('path');
const https = require('https');
const session = require('express-session');
const passport = require('passport');
const { Strategy: GoogleStrategy } = require('passport-google-oauth20');

const app = express();
const PORT = process.env.PORT || 8080;

const META_TOKEN = process.env.META_ACCESS_TOKEN || '';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const BASE_URL = process.env.BASE_URL || 'https://snowball-ndap-production.up.railway.app';

// Authorized users
const AUTHORIZED_USERS = [
  { email: 'briguerakeithhobie@gmail.com', name: 'Keith', role: 'admin' },
  { email: 'baonjanella@gmail.com',        name: 'Ella',  role: 'advertiser' },
  { email: 'ronaneuniece25@gmail.com',     name: 'Euniece', role: 'advertiser' }
];

// PostgreSQL setup
const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

// Initialize tables
async function initDB() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS action_logs (
        id SERIAL PRIMARY KEY,
        campaign_key TEXT NOT NULL,
        campaign_name TEXT,
        ad_account TEXT,
        date TEXT,
        recommendation TEXT,
        action_taken TEXT NOT NULL,
        new_budget NUMERIC,
        notes TEXT,
        done_by_email TEXT NOT NULL,
        done_by_name TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        locked BOOLEAN DEFAULT TRUE
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS page_budgets (
        id SERIAL PRIMARY KEY,
        page_key TEXT NOT NULL,
        date TEXT NOT NULL,
        budget NUMERIC,
        locked BOOLEAN DEFAULT FALSE,
        set_by_email TEXT,
        set_by_name TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(page_key, date)
      )
    `);
    // Add locked column if it doesn't exist (migration)
    await pool.query(`ALTER TABLE page_budgets ADD COLUMN IF NOT EXISTS locked BOOLEAN DEFAULT FALSE`);
    console.log('✅ DB tables ready');
  } catch(e) {
    console.error('DB init error:', e.message);
  }
}
initDB();

// Session + Passport
app.use(session({
  secret: process.env.SESSION_SECRET || 'snowball-ndap-secret-2026',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1 * 60 * 60 * 1000 } // 1 hour
}));
app.use(passport.initialize());
app.use(passport.session());
app.use(express.json());

passport.use(new GoogleStrategy({
  clientID: GOOGLE_CLIENT_ID,
  clientSecret: GOOGLE_CLIENT_SECRET,
  callbackURL: BASE_URL + '/auth/google/callback'
}, (accessToken, refreshToken, profile, done) => {
  const email = profile.emails?.[0]?.value;
  const user = AUTHORIZED_USERS.find(u => u.email === email);
  if (!user) return done(null, false, { message: 'unauthorized' });
  return done(null, { ...user, googleId: profile.id, photo: profile.photos?.[0]?.value });
}));

passport.serializeUser((user, done) => done(null, user.email));
passport.deserializeUser((email, done) => {
  const user = AUTHORIZED_USERS.find(u => u.email === email);
  done(null, user || false);
});

const requireAuth = (req, res, next) => {
  if (req.isAuthenticated()) return next();
  res.redirect('/login');
};
const PANCAKE_CSV_URLS = [
  process.env.PANCAKE_CSV_URL || 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR4oSjH22QQ1TXFd1F5eDKQNSFO6L_jHGVkjuNHGbOwiotdznpbFacJOBwwBlt4Crz7fVanKe9uIsjy/pub?gid=1649267442&single=true&output=csv',
  process.env.PANCAKE_CSV_URL_APRIL || 'https://docs.google.com/spreadsheets/d/e/2PACX-1vReig34ImGTl4b7awu6-5745sshjtoV-DjCy3ogSI83qCYpWYhPA8CcWdtme_ewKxnfLPAdhNDtDzjx/pub?gid=0&single=true&output=csv'
];

const AD_ACCOUNTS = [
  { id: 'act_1833226037335730', name: 'Maria Santos',               currency: 'PHP' },
  { id: 'act_146084051892350',  name: 'Jean Mirasol',               currency: 'PHP' },
  { id: 'act_254124847026319',  name: 'Zusoran Gabinete',           currency: 'PHP' },
  { id: 'act_2628591957279040', name: 'Jhoanne Dante',              currency: 'PHP' },
  { id: 'act_260388046896185',  name: 'Paul Enzo Lucero',           currency: 'PHP' },
  { id: 'act_1305164118336757', name: 'Carl Jade',                  currency: 'PHP' },
  { id: 'act_619383756399718',  name: 'Antonio Dela Cruz',          currency: 'PHP' },
  { id: 'act_4394870764134734', name: 'Jhomil Francillo',           currency: 'HKD' },
  { id: 'act_1521305328233610', name: 'Account 1521305328233610',   currency: 'PHP' },
  { id: 'act_2226976671162027', name: 'Account 2226976671162027',   currency: 'PHP' },
  { id: 'act_1820865388598397', name: 'Eric Gonzales',              currency: 'PHP' }
];

// Currency conversion to PHP (update as needed)
const FX_TO_PHP = { 'PHP': 1, 'HKD': 7.3, 'USD': 56, 'SGD': 42 };

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const get = (u, r = 0) => {
      if (r > 10) return reject(new Error('Too many redirects'));
      const lib = u.startsWith('https') ? https : require('http');
      lib.get(u, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
        if ([301,302,303,307,308].includes(res.statusCode)) {
          const loc = res.headers.location;
          res.resume();
          return get(loc.startsWith('http') ? loc : new URL(loc, u).toString(), r + 1);
        }
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => { try { resolve(JSON.parse(data)); } catch(e) { reject(e); } });
      }).on('error', reject);
    };
    get(url);
  });
}

function fetchRaw(url) {
  return new Promise((resolve, reject) => {
    const get = (u, r = 0) => {
      if (r > 10) return reject(new Error('Too many redirects'));
      const lib = u.startsWith('https') ? https : require('http');
      lib.get(u, { headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'text/csv,*/*' } }, (res) => {
        if ([301,302,303,307,308].includes(res.statusCode)) {
          const loc = res.headers.location;
          res.resume();
          return get(loc.startsWith('http') ? loc : new URL(loc, u).toString(), r + 1);
        }
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve(data));
      }).on('error', reject);
    };
    get(url);
  });
}

function parseCSV(csv) {
  const lines = csv.split('\n').filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.replace(/"/g, '').trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = [];
    let cur = '', inQ = false;
    for (const ch of lines[i]) {
      if (ch === '"') inQ = !inQ;
      else if (ch === ',' && !inQ) { cols.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    cols.push(cur.trim());
    const row = {};
    headers.forEach((h, idx) => row[h] = (cols[idx] || '').replace(/"/g, '').trim());
    rows.push(row);
  }
  return rows;
}

function formatDate(d) {
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

async function fetchPancakeSalesByDate() {
  try {
    const allCsvs = await Promise.all(PANCAKE_CSV_URLS.map(url => fetchRaw(url)));
    const rows = allCsvs.flatMap(csv => parseCSV(csv));
    // Exclude CRD department sellers — their sales should not count in FSD ROAS
    const EXCLUDED_SELLERS = ['Marj Adana', 'Shan Chai Bertes'];

    const salesByDate = {};
    for (const row of rows) {
      const seller = row['Assigning seller'] || '';
      if (!seller) continue;
      if (EXCLUDED_SELLERS.some(s => seller.trim().toLowerCase() === s.toLowerCase())) continue;
      const adId = row['Ads'] || '';
      if (!adId) continue;
      const price = parseFloat((row['Unit price'] || '0').replace(/,/g, '')) || 0;
      const dateRaw = row['Sales Date'] || '';
      if (!dateRaw) continue;
      let dateStr;
      try {
        const d = new Date(dateRaw);
        if (isNaN(d.getTime())) continue;
        dateStr = formatDate(d);
      } catch(e) { continue; }
      const status = (row['Status'] || '').trim().toUpperCase();
      if (!salesByDate[dateStr]) salesByDate[dateStr] = {};
      if (!salesByDate[dateStr][adId]) salesByDate[dateStr][adId] = {
        sales: 0, orders: 0,
        delivered: 0, deliveredValue: 0,
        rts: 0, rtsValue: 0,
        shipped: 0, shippedValue: 0
      };
      salesByDate[dateStr][adId].sales += price;
      salesByDate[dateStr][adId].orders += 1;
      if (status.includes('DELIVERED')) {
        salesByDate[dateStr][adId].delivered += 1;
        salesByDate[dateStr][adId].deliveredValue += price;
      } else if (status.includes('RTS') || status.includes('RETURN')) {
        salesByDate[dateStr][adId].rts += 1;
        salesByDate[dateStr][adId].rtsValue += price;
      } else if (status.includes('SHIP') || status.includes('TRANSIT')) {
        salesByDate[dateStr][adId].shipped += 1;
        salesByDate[dateStr][adId].shippedValue += price;
      }
    }
    return salesByDate;
  } catch(e) {
    console.error('Pancake CSV error:', e.message);
    return {};
  }
}

async function fetchAccountInsights(account, date) {
  const url = `https://graph.facebook.com/v19.0/${account.id}/insights` +
    `?fields=ad_id,ad_name,campaign_id,campaign_name,spend,impressions,clicks,cost_per_action_type,actions` +
    `&level=ad&time_range={"since":"${date}","until":"${date}"}` +
    `&limit=500&access_token=${META_TOKEN}`;
  try {
    const res = await fetchJson(url);
    const data = res.data || [];

    // If no campaign-level data, try account-level fallback
    if (data.length === 0) {
      const fallbackUrl = `https://graph.facebook.com/v19.0/${account.id}/insights` +
        `?fields=spend,impressions,clicks` +
        `&level=account&time_range={"since":"${date}","until":"${date}"}` +
        `&access_token=${META_TOKEN}`;
      const fallback = await fetchJson(fallbackUrl);
      if (fallback.data && fallback.data.length > 0 && parseFloat(fallback.data[0].spend || 0) > 0) {
        const f = fallback.data[0];
        return [{
          accountName: account.name,
          adId: `${account.id}_fallback`,
          adName: '(Historical — campaign detail unavailable)',
          campaignId: `${account.id}_fallback`,
          campaignName: `${account.name} — Total Spend (historical)`,
          spend: parseFloat(f.spend || 0),
          impressions: parseInt(f.impressions || 0),
          clicks: parseInt(f.clicks || 0),
          isFallback: true
        }];
      }
      return [];
    }

    const fxRate = FX_TO_PHP[account.currency || 'PHP'] || 1;

    return data.map(r => {
      // Cost per Messaging Conversation Started
      const cpmAction = (r.cost_per_action_type || []).find(a => a.action_type === 'onsite_conversion.messaging_conversation_started_7d');
      const costPerMessage = cpmAction ? parseFloat(cpmAction.value) * fxRate : 0;

      // Get number of messages started
      const msgAction = (r.actions || []).find(a => a.action_type === 'onsite_conversion.messaging_conversation_started_7d');
      const messagesStarted = msgAction ? parseInt(msgAction.value) : 0;

      return {
        accountName: account.name,
        adId: r.ad_id, adName: r.ad_name,
        campaignId: r.campaign_id, campaignName: r.campaign_name,
        spend: parseFloat(r.spend || 0) * fxRate,
        impressions: parseInt(r.impressions || 0),
        clicks: parseInt(r.clicks || 0),
        costPerMessage,
        messagesStarted
      };
    });
  } catch(e) { return []; }
}

async function fetchAllBudgets() {
  const budgetMap = {};
  for (const account of AD_ACCOUNTS) {
    const fxRate = FX_TO_PHP[account.currency || 'PHP'] || 1;
    try {
      const url = `https://graph.facebook.com/v19.0/${account.id}/ads` +
        `?fields=id,adset{daily_budget,campaign{daily_budget}}&limit=500&access_token=${META_TOKEN}`;
      const res = await fetchJson(url);
      if (res.data) {
        for (const ad of res.data) {
          let budget = 0;
          if (ad.adset) {
            if (ad.adset.daily_budget && parseInt(ad.adset.daily_budget) > 0)
              budget = parseInt(ad.adset.daily_budget) / 100 * fxRate;
            else if (ad.adset.campaign && ad.adset.campaign.daily_budget)
              budget = parseInt(ad.adset.campaign.daily_budget) / 100 * fxRate;
          }
          budgetMap[ad.id] = budget;
        }
      }
    } catch(e) {}
  }
  return budgetMap;
}

// Auth routes
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'login.html')));
app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));
app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/login?error=unauthorized' }),
  (req, res) => res.redirect('/')
);
app.get('/logout', (req, res) => { req.logout(() => res.redirect('/login')); });
app.get('/api/me', requireAuth, (req, res) => res.json(req.user));

// Action log routes
app.post('/api/action-log', requireAuth, async (req, res) => {
  const { campaign_key, campaign_name, ad_account, date, recommendation, action_taken, new_budget, notes } = req.body;
  if (!campaign_key || !action_taken) return res.status(400).json({ error: 'Missing fields' });
  try {
    const result = await pool.query(
      `INSERT INTO action_logs (campaign_key, campaign_name, ad_account, date, recommendation, action_taken, new_budget, notes, done_by_email, done_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [campaign_key, campaign_name, ad_account, date, recommendation, action_taken, new_budget||null, notes||null, req.user.email, req.user.name]
    );
    res.json({ id: result.rows[0].id, success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/action-logs', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM action_logs ORDER BY created_at DESC LIMIT 200');
    res.json(result.rows);
  } catch(e) { res.json([]); }
});

app.get('/api/action-logs/:campaign_key', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM action_logs WHERE campaign_key=$1 ORDER BY created_at DESC', [req.params.campaign_key]);
    res.json(result.rows);
  } catch(e) { res.json([]); }
});

// Manual budget routes
app.post('/api/budget', requireAuth, async (req, res) => {
  const { page_key, date, budget, locked } = req.body;
  if (!page_key || !date) return res.status(400).json({ error: 'Missing fields' });
  try {
    await pool.query(
      `INSERT INTO page_budgets (page_key, date, budget, locked, set_by_email, set_by_name)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (page_key, date) DO UPDATE SET budget=$3, locked=$4, set_by_email=$5, set_by_name=$6`,
      [page_key, date, budget||null, locked||false, req.user.email, req.user.name]
    );
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/budgets/:date', requireAuth, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM page_budgets WHERE date=$1', [req.params.date]);
    const map = {};
    result.rows.forEach(r => map[r.page_key] = { budget: parseFloat(r.budget||0), locked: r.locked });
    res.json(map);
  } catch(e) { res.json({}); }
});

// Protected dashboard
app.get('/', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/api/ndap', requireAuth, async (req, res) => {
  try {
    const endDate = req.query.endDate || new Date().toISOString().split('T')[0];
    const days = parseInt(req.query.days || 3);
    const dates = [];
    for (let i = days - 1; i >= 0; i--) {
      const parts = endDate.split('-').map(Number);
      const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
      d.setUTCDate(d.getUTCDate() - i);
      dates.push(d.toISOString().split('T')[0]);
    }

    const [salesByDate, budgetMap] = await Promise.all([
      fetchPancakeSalesByDate(), fetchAllBudgets()
    ]);

    const insightsByDate = {};
    await Promise.all(dates.map(async (date) => {
      const all = await Promise.all(AD_ACCOUNTS.map(acc => fetchAccountInsights(acc, date)));
      insightsByDate[date] = all.flat();
    }));

    const campaignMap = {};
    for (const date of dates) {
      for (const row of (insightsByDate[date] || [])) {
        const key = `${row.accountName}|||${row.campaignId}`;
        if (!campaignMap[key]) {
          campaignMap[key] = {
            campaignId: row.campaignId, campaignName: row.campaignName,
            adId: row.adId, adName: row.adName,
            accountName: row.accountName,
            budget: budgetMap[row.adId] || 0,
            dates: {}
          };
        }
        const sales = salesByDate[date]?.[row.adId] || { sales: 0, orders: 0 };
        const delRate = (sales.delivered + sales.rts) > 0
          ? (sales.delivered / (sales.delivered + sales.rts) * 100) : null;
        campaignMap[key].dates[date] = {
          spend: row.spend, grossSales: sales.sales, orders: sales.orders,
          impressions: row.impressions, clicks: row.clicks,
          roas: row.spend > 0 ? sales.sales / row.spend : 0,
          cpp: sales.orders > 0 ? row.spend / sales.orders : 0,
          cpm: row.impressions > 0 ? (row.spend / row.impressions) * 1000 : 0,
          costPerMessage: row.costPerMessage || 0,
          messagesStarted: row.messagesStarted || 0,
          delivered: sales.delivered || 0,
          deliveredValue: sales.deliveredValue || 0,
          rts: sales.rts || 0,
          rtsValue: sales.rtsValue || 0,
          shipped: sales.shipped || 0,
          shippedValue: sales.shippedValue || 0,
          delRate
        };
      }
    }

    const campaigns = Object.values(campaignMap).map(c => {
      let ts = 0, tsp = 0, to = 0, tDel = 0, tRts = 0, tShip = 0, tDelVal = 0, tRtsVal = 0;
      for (const d of Object.values(c.dates)) {
        ts += d.grossSales; tsp += d.spend; to += d.orders;
        tDel += d.delivered || 0; tRts += d.rts || 0; tShip += d.shipped || 0;
        tDelVal += d.deliveredValue || 0; tRtsVal += d.rtsValue || 0;
      }
      const overallDelRate = (tDel + tRts) > 0 ? (tDel / (tDel + tRts) * 100) : null;
      return { ...c, totalSales: ts, totalSpend: tsp, totalOrders: to,
        totalRoas: tsp > 0 ? ts / tsp : 0,
        totalDelivered: tDel, totalRts: tRts, totalShipped: tShip,
        totalDeliveredValue: tDelVal, totalRtsValue: tRtsVal, overallDelRate };
    });

    // Filter: only show campaigns that had spend in at least one day of the selected date range
    const activeCampaigns = campaigns.filter(c => c.totalSpend > 0);

    activeCampaigns.sort((a, b) => {
      if (a.accountName !== b.accountName) return a.accountName.localeCompare(b.accountName);
      return a.campaignName.localeCompare(b.campaignName);
    });

    res.json({ dates, campaigns: activeCampaigns });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`🐻 NDAP Dashboard at http://localhost:${PORT}`));
