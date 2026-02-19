'use strict';
/* =====================================================================
   STARBOARD ANALYTICS — app.js
   Deterministic, data-anchored viewer for Discord starboard data.
   Guild: 282219466589208576
   ===================================================================== */

// ── CONFIG ────────────────────────────────────────────────────────────
const GUILD_ID   = '282219466589208576';
const JSON_PATH  = 'starboard_analytics.json';
const UIDMAP_PATH= 'uid_canonical_map.json';
const MAX_DISCORD = 1900;

const SONG_TITLE  = 'I Been Young';
const SONG_ARTIST = 'George Clanton';

// ── DATA STATE ────────────────────────────────────────────────────────
let NAMES       = {};  // uid → canonical display name
let ROW_OVRD    = {};  // row-level overrides
let DB          = null;
let ROWS        = [];
let SECS        = {};

let hasUnmuted  = false;
let toastTimer  = null;

// ── UTILITY ───────────────────────────────────────────────────────────
function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function fmtNum(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString();
}

function fmtFloat(n, dec = 2) {
  if (n == null) return '—';
  return Number(n).toFixed(dec);
}

function fmtPct(n, dec = 1) {
  if (n == null) return '—';
  return Number(n).toFixed(dec) + '%';
}

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return iso; }
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
         + ' at ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  } catch { return iso; }
}

function fmtHours(h) {
  if (h == null) return '—';
  h = Number(h);
  if (h < 0.5) return `${Math.round(h * 60)}m`;
  if (h < 24)  return `${fmtFloat(h,1)}h`;
  return `${fmtFloat(h/24,1)}d`;
}

// ── USER NAME RESOLUTION ──────────────────────────────────────────────
function uname(uid) {
  if (!uid) return '—';
  uid = String(uid);
  if (ROW_OVRD[uid]) return ROW_OVRD[uid].display_name;
  return NAMES[uid] || uid;
}

// Replace bare user IDs in text (e.g. summary_text)
function resolveInText(text) {
  if (!text) return '';
  return text.replace(/\b(\d{17,19})\b/g, (_,id) => uname(id));
}

// ── ATTACHMENT HELPERS ────────────────────────────────────────────────
function mediaEmoji(type) {
  const map = { image:'🖼️', gif:'🎞️', video:'🎬', audio:'🔊', file:'📄' };
  return map[type] || '💬';
}

function extractMsgId(link) {
  if (!link) return null;
  const m = link.match(/(\d{17,19})$/);
  return m ? m[1] : null;
}

function extractChanId(attachUrl) {
  if (!attachUrl) return null;
  const m = attachUrl.match(/\/attachments\/(\d{17,19})\//);
  return m ? m[1] : null;
}

function buildDiscordLink(row) {
  const msgId  = extractMsgId(row.message_link);
  const chanId = extractChanId(row.attachment_url);
  if (msgId && chanId) return `https://discord.com/channels/${GUILD_ID}/${chanId}/${msgId}`;
  return null;
}

// ── DISCORD EMBED CARD (HTML) ─────────────────────────────────────────
function renderEmbedCard(row, opts = {}) {
  const { showCopy = true } = opts;
  const author    = uname(row.user_id);
  const channel   = row.source_channel || '#unknown';
  const ts        = fmtDateTime(row.sent_time_utc || row.sent_date);
  const stars     = row.stars;
  const content   = row.content_raw || '';
  const discordLink = buildDiscordLink(row);
  const msgId       = extractMsgId(row.message_link);

  let attachHTML = '';
  if (row.has_attachment || row.attachment_url) {
    const url   = row.attachment_url;
    const fname = row.attachment_filename || row.attachment_ext || 'attachment';
    const type  = row.attachment_type;
    const emoji = mediaEmoji(type);
    if (url) {
      if (type === 'image' || type === 'gif') {
        attachHTML = `<div class="embed-attachment">
          <img src="${esc(url)}" alt="${esc(fname)}" loading="lazy"
            onerror="this.onerror=null;this.style.display='none';this.nextElementSibling.style.display='block'">
          <div class="embed-fallback" style="display:none">${emoji} <a href="${esc(url)}" target="_blank">${esc(fname)}</a></div>
        </div>`;
      } else {
        attachHTML = `<div class="embed-attachment-file">${emoji} <a href="${esc(url)}" target="_blank" rel="noopener">${esc(fname)}</a></div>`;
      }
    } else {
      attachHTML = `<div class="embed-attachment-file">${emoji} ${esc(fname)}</div>`;
    }
  }

  const jumpHTML = discordLink
    ? `<a href="${esc(discordLink)}" target="_blank" rel="noopener" class="embed-jump">💬 Jump</a>`
    : msgId
    ? `<span class="embed-jump-nolink" title="Message ID: ${esc(msgId)}">💬 ${esc(msgId.slice(-6))}</span>`
    : '';

  const copyBtn = showCopy
    ? `<button class="embed-copy-btn" data-row-copy>📋 Copy</button>`
    : '';

  const div = document.createElement('div');
  div.className = 'discord-embed';
  div.dataset.rowJson = JSON.stringify({
    user_id: row.user_id, stars: row.stars,
    source_channel: row.source_channel,
    sent_time_utc: row.sent_time_utc || row.sent_date,
    content_raw: content,
    has_attachment: row.has_attachment || !!row.attachment_url,
    attachment_url: row.attachment_url || null,
    attachment_filename: row.attachment_filename || null,
    attachment_type: row.attachment_type || null,
    message_link: row.message_link || null
  });
  // Generate hue-adjusted Discord avatar from default_profile_picture.png
  const userIdNum = parseInt(row.user_id) || 0;
  const hue = (userIdNum % 360);
  const avatarUrl = `default_profile_picture.png`;
  const avatarStyle = `width:32px;height:32px;border-radius:50%;filter:hue-rotate(${hue}deg) saturate(1.2);object-fit:cover;`;
  
  // Show user ID in gray after username
  const userIdDisplay = row.user_id ? `<span class="embed-user-id">${esc(row.user_id)}</span>` : '';
  
  div.innerHTML = `
    <div class="embed-author-row">
      <div class="embed-avatar" aria-hidden="true"><img src="${avatarUrl}" alt="" style="${avatarStyle}" onerror="this.onerror=null;this.style.display='none';this.nextElementSibling.style.display='flex';" /><div class="embed-avatar-fallback" style="display:none;width:32px;height:32px;border-radius:50%;background:hsl(${hue},70%,50%);color:#fff;align-items:center;justify-content:center;font-weight:bold;font-size:14px;">${esc(author.charAt(0).toUpperCase())}</div></div>
      <div class="embed-author-info">
        <div class="embed-author-name-row">
          <span class="embed-author-name">${esc(author)}</span>
          ${userIdDisplay}
        </div>
        <span class="embed-timestamp">${esc(ts)}</span>
      </div>
    </div>
    ${content ? `<div class="embed-content">${esc(content)}</div>` : '<div class="embed-content embed-content--empty"><em>(no text)</em></div>'}
    ${attachHTML}
    <div class="embed-footer">
      <span class="embed-stars">⭐ ${esc(String(stars))}</span>
      <span class="embed-channel">${esc(channel)}</span>
      ${jumpHTML}
      ${copyBtn}
    </div>`;
  return div;
}

// Copy text for a single row (no avatar in copy)
function copyTextForRow(row) {
  const author  = uname(row.user_id);
  const channel = row.source_channel || '#unknown';
  const ts      = fmtDate(row.sent_time_utc || row.sent_date);
  const link    = buildDiscordLink(row);
  let lines = [];
  lines.push(`**${author}** · ⭐ ${row.stars} · ${channel} · ${ts}`);
  if (row.content_raw && row.content_raw.trim()) {
    lines.push(`> ${row.content_raw}`);
  }
  if (row.has_attachment || row.attachment_url) {
    const emoji = mediaEmoji(row.attachment_type);
    const fname = row.attachment_filename || row.attachment_ext || 'attachment';
    if (row.attachment_url) {
      lines.push(`${emoji} ${row.attachment_url}`);
    } else {
      lines.push(`${emoji} ${fname}`);
    }
  }
  if (link) lines.push(`💬 ${link}`);
  return lines.join('\n');
}

// ── GENERIC TABLE BUILDER ─────────────────────────────────────────────
function buildTable(cols, rows, limit = 0) {
  // cols: [{key, label, fmt}]  fmt = function(val, row) → string
  const shown = limit > 0 ? rows.slice(0, limit) : rows;
  const tableId = `table-${Math.random().toString(36).substr(2, 9)}`;
  let html = `<div class="table-wrap"><table class="data-table" id="${tableId}" data-rows='${JSON.stringify(shown)}' data-cols='${JSON.stringify(cols.map(c => ({key:c.key,label:c.label})))}'><thead><tr>`;
  for (const c of cols) {
    html += `<th class="sortable" data-key="${esc(c.key)}" data-type="${getColumnType(c, shown)}">${esc(c.label)} <span class="sort-indicator">↕</span></th>`;
  }
  html += '</tr></thead><tbody>';
  for (const r of shown) {
    html += '<tr>';
    for (const c of cols) {
      const val = c.fmt ? c.fmt(r[c.key], r) : esc(String(r[c.key] ?? '—'));
      // Store raw value for sorting (strip HTML tags)
      const rawVal = c.fmt ? String(c.fmt(r[c.key], r)).replace(/<[^>]+>/g,'') : String(r[c.key] ?? '');
      html += `<td data-value="${esc(rawVal)}" data-raw="${esc(String(r[c.key] ?? ''))}">${val}</td>`;
    }
    html += '</tr>';
  }
  if (limit > 0 && rows.length > limit) {
    html += `<tr class="table-more"><td colspan="${cols.length}">… and ${rows.length - limit} more</td></tr>`;
  }
  html += '</tbody></table></div>';
  
  // Wire up sorting after table is inserted
  setTimeout(() => {
    wireTableSorting(tableId, cols, shown);
  }, 0);
  
  return html;
}

function getColumnType(col, rows) {
  if (!rows.length) return 'string';
  const val = rows[0][col.key];
  if (typeof val === 'number') return 'number';
  if (val && !isNaN(parseFloat(val)) && isFinite(val)) return 'number';
  return 'string';
}

function wireTableSorting(tableId, cols, rows) {
  const table = document.getElementById(tableId);
  if (!table) return;
  
  const headers = table.querySelectorAll('th.sortable');
  headers.forEach((th, idx) => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const key = th.dataset.key;
      const type = th.dataset.type;
      const currentDir = th.dataset.sortDir || 'none';
      const newDir = currentDir === 'asc' ? 'desc' : 'asc';
      
      // Reset all headers
      headers.forEach(h => {
        h.dataset.sortDir = 'none';
        h.querySelector('.sort-indicator').textContent = '↕';
      });
      
      // Sort rows
      const tbody = table.querySelector('tbody');
      const trs = Array.from(tbody.querySelectorAll('tr:not(.table-more)'));
      const sorted = [...trs].sort((a, b) => {
        const aTd = a.querySelector(`td:nth-child(${idx + 1})`);
        const bTd = b.querySelector(`td:nth-child(${idx + 1})`);
        const aVal = aTd ? aTd.dataset.value || '' : '';
        const bVal = bTd ? bTd.dataset.value || '' : '';
        let aNum = type === 'number' ? parseFloat(aVal.replace(/[^\d.-]/g, '')) : null;
        let bNum = type === 'number' ? parseFloat(bVal.replace(/[^\d.-]/g, '')) : null;
        
        if (type === 'number' && !isNaN(aNum) && !isNaN(bNum)) {
          return newDir === 'asc' ? aNum - bNum : bNum - aNum;
        }
        const aStr = String(aVal || '').toLowerCase().trim();
        const bStr = String(bVal || '').toLowerCase().trim();
        return newDir === 'asc' ? aStr.localeCompare(bStr) : bStr.localeCompare(aStr);
      });
      
      // Reorder DOM
      sorted.forEach(tr => tbody.appendChild(tr));
      
      // Update indicator
      th.dataset.sortDir = newDir;
      th.querySelector('.sort-indicator').textContent = newDir === 'asc' ? '↑' : '↓';
    });
  });
}

// Build plain-text copy for a table (for Discord)
function buildCopyTable(title, cols, rows, max = 25) {
  const shown = rows.slice(0, max);
  let lines = [`**${title}**`];
  for (const r of shown) {
    const parts = cols.map(c => {
      const v = c.fmt ? String(c.fmt(r[c.key], r)).replace(/<[^>]+>/g,'') : String(r[c.key] ?? '—');
      return `${c.label}: ${v}`;
    });
    lines.push(parts.join(' · '));
  }
  if (rows.length > max) lines.push(`…and ${rows.length - max} more`);
  return lines.join('\n');
}

// ── CARD: PODIUM (top 3 users) ────────────────────────────────────────
function buildPodiumCard(data, valueFn, valueLabel) {
  const top3 = data.slice(0, 3);
  const medals = ['🥇','🥈','🥉'];
  let html = '<div class="podium">';
  top3.forEach((row, i) => {
    const name = uname(row.user_id);
    const val  = valueFn(row);
    html += `<div class="podium-entry podium-rank-${i+1}">
      <div class="podium-medal">${medals[i]}</div>
      <div class="podium-name">${esc(name)}</div>
      <div class="podium-value">${esc(val)} <span class="podium-label">${esc(valueLabel)}</span></div>
    </div>`;
  });
  html += '</div>';
  return html;
}

// ── CARD: STAT BLOCKS ─────────────────────────────────────────────────
function buildStatCard(stats) {
  // stats = [{label, value, note?}]
  let html = '<div class="stat-grid">';
  for (const s of stats) {
    html += `<div class="stat-block">
      <div class="stat-value">${esc(s.value)}</div>
      <div class="stat-label">${esc(s.label)}</div>
      ${s.note ? `<div class="stat-note">${esc(s.note)}</div>` : ''}
    </div>`;
  }
  html += '</div>';
  return html;
}

// Summary text block
function buildSummaryBox(sec) {
  return `<div class="summary-box">${esc(resolveInText(sec.summary_text))}</div>`;
}

// ── TOAST ─────────────────────────────────────────────────────────────
function toast(msg, type = 'success') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast toast--${type} toast--show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('toast--show'), 3500);
}

// ── CLIPBOARD ─────────────────────────────────────────────────────────
function checkAndCopy(text) {
  if (!text || !text.trim()) { toast('Nothing to copy.', 'warn'); return; }
  if (text.length > MAX_DISCORD) {
    toast(`⚠️ Too long for Discord (${text.length.toLocaleString()} chars, limit 1,900). Not copied.`, 'danger');
    showLongWarning(text.length);
    return;
  }
  doClipboard(text);
}

function showLongWarning(len) {
  // Find active toast and make it persistent
  const el = document.getElementById('toast');
  if (el) {
    el.innerHTML = `<strong>Too long for Discord (${len.toLocaleString()}+ chars).</strong><br>Use 💾 Download .txt instead.`;
    el.className = 'toast toast--danger toast--show toast--long';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('toast--show'), 6000);
  }
}

function doClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => toast('Copied! ✓', 'success'))
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const el = Object.assign(document.createElement('textarea'), {
    value: text, style: 'position:fixed;opacity:0'
  });
  document.body.appendChild(el);
  el.select();
  try { document.execCommand('copy'); toast('Copied! ✓', 'success'); }
  catch { toast('Copy failed — try Ctrl+C.', 'danger'); }
  document.body.removeChild(el);
}

function downloadTxt(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url  = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: filename })
    .dispatchEvent(new MouseEvent('click'));
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── SECTION CONTENT GENERATORS ────────────────────────────────────────
// Each returns { cardHTML:string, tableHTML:string, copyText:string }

/* L1 – Most Stars */
function genL1(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',    label:'Rank',    fmt: (v) => `<strong>#${v}</strong>` },
    { key:'user_id', label:'User',    fmt: (v) => esc(uname(v)) },
    { key:'stars',   label:'Stars',   fmt: (v) => fmtNum(v) },
    { key:'entries', label:'Entries', fmt: (v) => fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r => fmtNum(r.stars) + ' ⭐', 'stars');
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('⭐ Most Stars All-Time',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'stars',label:'Stars',fmt:(v)=>fmtNum(v)},{key:'entries',label:'Entries',fmt:(v)=>v}], d, 30);
  return { cardHTML, tableHTML, copyText };
}

/* L2 – Most Entries */
function genL2(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',    label:'Rank',    fmt: (v) => `<strong>#${v}</strong>` },
    { key:'user_id', label:'User',    fmt: (v) => esc(uname(v)) },
    { key:'entries', label:'Entries', fmt: (v) => fmtNum(v) },
    { key:'stars',   label:'Stars',   fmt: (v) => fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r => fmtNum(r.entries) + ' entries', 'entries');
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('📋 Most Entries All-Time',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'entries',label:'Entries',fmt:(v)=>v},{key:'stars',label:'Stars',fmt:(v)=>fmtNum(v)}], d, 30);
  return { cardHTML, tableHTML, copyText };
}

/* A1 – Starflation Index */
function genA1(sec) {
  const d = sec.data;
  const first = d[0], last = d[d.length - 1];
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'First Month', value: first ? `${fmtFloat(first.mean_stars,1)} avg ⭐` : '—', note: first?.month_label },
    { label: 'Latest Month', value: last ? `${fmtFloat(last.mean_stars,1)} avg ⭐` : '—', note: last?.month_label },
    { label: 'Months Tracked', value: String(d.length) },
  ]);
  const cols = [
    { key:'month_label',  label:'Month',  fmt:(v)=>esc(v) },
    { key:'mean_stars',   label:'Mean ⭐', fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars', label:'Median ⭐',fmt:(v)=>fmtFloat(v,1) },
  ];
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('📈 Starflation Index (mean stars/month)',
    [{key:'month_label',label:'Month',fmt:(v)=>v},{key:'mean_stars',label:'Mean',fmt:(v)=>fmtFloat(v,2)},
     {key:'median_stars',label:'Median',fmt:(v)=>v}], d, 40);
  return { cardHTML, tableHTML, copyText };
}

/* A2 – Gini (SPECIAL — handled separately, no copy) */
function renderA2Special(container, sec) {
  // Hide mode toggle and copy row
  const modeToggle = container.querySelector('.mode-toggle');
  const copyRow    = container.querySelector('.section-copy-row');
  if (modeToggle) modeToggle.style.display = 'none';
  if (copyRow)    copyRow.style.display    = 'none';

  const bodyEl = container.querySelector('.section-body');
  if (!bodyEl) return;
  const d = sec.data;
  bodyEl.innerHTML = `
    <div class="a2-special">
      <div class="lorenz-img-wrap">
        <img src="lorenz_curve.png" alt="Lorenz Curve" class="lorenz-img"
          onerror="this.onerror=null;this.parentElement.innerHTML='<div class=\\'lorenz-missing\\'>lorenz_curve.png not found</div>'">
      </div>
      <div class="a2-stats">
        <div class="a2-stat">
          <span class="a2-stat-val">${fmtFloat(d.gini, 3)}</span>
          <span class="a2-stat-lbl">Gini Coefficient</span>
        </div>
        <div class="a2-stat">
          <span class="a2-stat-val">${fmtNum(d.participant_count)}</span>
          <span class="a2-stat-lbl">Participants</span>
        </div>
      </div>
    </div>`;
}

/* A3 – H-Index */
function genA3(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',        label:'Rank',    fmt:(v)=>`<strong>#${v}</strong>` },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'h_index',     label:'H-Index', fmt:(v)=>`<strong>${v}</strong>` },
    { key:'entries',     label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'total_stars', label:'Stars',   fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r => `H=${r.h_index}`, 'H-Index');
  const tableHTML = buildTable(cols, d, 100);
  const copyText  = buildCopyTable('🔢 H-Index Rankings',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'h_index',label:'H',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v}], d, 25);
  return { cardHTML, tableHTML, copyText };
}

/* A4 – Stars vs Length Correlation */
function genA4(sec) {
  const d = sec.data;
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Char-Length Correlation (r)', value: fmtFloat(d.r_char, 4) },
    { label: 'Word-Count Correlation (r)',  value: fmtFloat(d.r_word, 4) },
    { label: 'Star Std Dev',               value: fmtFloat(d.std_dev, 3) },
  ]);
  const tableHTML = `<div class="stat-grid">
    <div class="stat-block"><div class="stat-value">${fmtFloat(d.r_char,4)}</div><div class="stat-label">Char–Stars r</div></div>
    <div class="stat-block"><div class="stat-value">${fmtFloat(d.r_word,4)}</div><div class="stat-label">Word–Stars r</div></div>
    <div class="stat-block"><div class="stat-value">${fmtFloat(d.std_dev,3)}</div><div class="stat-label">Star Std Dev</div></div>
  </div>`;
  const copyText = `**Stars vs Length Correlation**\nChar r = ${d.r_char}\nWord r = ${d.r_word}\nStar std dev = ${d.std_dev}`;
  return { cardHTML, tableHTML, copyText };
}

/* A5 – Streak Tracking */
function genA5(sec) {
  const d = sec.data;
  const cols = [
    { key:'user_id',     label:'User',       fmt:(v)=>esc(uname(v)) },
    { key:'streak_days', label:'Days',        fmt:(v)=>fmtNum(v) },
    { key:'start_date',  label:'From',        fmt:(v)=>fmtDate(v) },
    { key:'end_date',    label:'To',          fmt:(v)=>fmtDate(v) },
    { key:'first_entry', label:'Entries (start)', fmt:(v)=>fmtNum(v) },
    { key:'last_entry',  label:'Entries (end)',   fmt:(v)=>fmtNum(v) },
  ];
  const top = d[0] || {};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Longest Streak', value: `${fmtNum(top.streak_days)} days`, note: uname(top.user_id) },
    { label: 'From', value: fmtDate(top.start_date) },
    { label: 'To',   value: fmtDate(top.end_date) },
  ]);
  const tableHTML = buildTable(cols, d, 20);
  const copyText  = buildCopyTable('🔥 Streak Tracking',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'streak_days',label:'Days',fmt:(v)=>v},
     {key:'start_date',label:'From',fmt:(v)=>fmtDate(v)},{key:'end_date',label:'To',fmt:(v)=>fmtDate(v)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* A6 – Dictionary of Clout */
function genA6(sec) {
  const d = sec.data;
  const cols = [
    { key:'word',        label:'Word',        fmt:(v)=>`<code>${esc(v)}</code>` },
    { key:'clout_ratio', label:'Clout Ratio', fmt:(v)=>fmtFloat(v,2) },
    { key:'freq_top',    label:'Top Posts',   fmt:(v)=>fmtNum(v) },
    { key:'freq_low',    label:'Other Posts', fmt:(v)=>fmtNum(v) },
  ];
  const top = d.slice(0,5).map(r=>r.word).join(', ');
  const cardHTML = buildSummaryBox(sec) + `<div class="tag-cloud">`
    + d.slice(0,30).map(r=>`<span class="clout-tag" style="font-size:${Math.min(1.4,0.8+r.clout_ratio/10)}em">${esc(r.word)}</span>`).join(' ')
    + `</div>`;
  const tableHTML = buildTable(cols, d, 50);
  const copyText  = `**📖 Dictionary of Clout — high-star words**\n` + d.slice(0,20).map(r=>`\`${r.word}\` ratio: ${fmtFloat(r.clout_ratio,2)}`).join('\n');
  return { cardHTML, tableHTML, copyText };
}

/* A7 – Shouting Match */
function genA7(sec) {
  const d = sec.data;
  const cols = [
    { key:'style',        label:'Style',   fmt:(v)=>esc(v) },
    { key:'entries',      label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',    label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars', label:'Med ⭐',  fmt:(v)=>fmtFloat(v,1) },
  ];
  // Keep yellow embed (summary box) above both card and table views
  const summaryBox = buildSummaryBox(sec);
  const cardHTML  = summaryBox + buildTable(cols, d);
  const tableHTML = summaryBox + buildTable(cols, d);
  const copyText  = buildCopyTable('📢 The Shouting Match',
    [{key:'style',label:'Style',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* A8 – The Interrogator */
function genA8(sec) {
  const d = sec.data;
  const cols = [
    { key:'type',         label:'Type',    fmt:(v)=>esc(v) },
    { key:'entries',      label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',    label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars', label:'Med ⭐',  fmt:(v)=>fmtFloat(v,1) },
  ];
  const top = d.sort((a,b)=>b.avg_stars-a.avg_stars)[0] || {};
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('❓ The Interrogator',
    [{key:'type',label:'Type',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* A11 – Essay vs Quip */
function genA11(sec) {
  const d = sec.data;
  const cols = [
    { key:'reading_level', label:'Level',   fmt:(v)=>esc(v) },
    { key:'entries',       label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',     label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars',  label:'Med ⭐',  fmt:(v)=>fmtFloat(v,1) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('📜 Essay vs The Quip',
    [{key:'reading_level',label:'Level',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* A13 – The Fourth Wall */
function genA13(sec) {
  const d = sec.data;
  const cols = [
    { key:'type',           label:'Type',       fmt:(v)=>esc(v) },
    { key:'entries',        label:'Entries',    fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',      label:'Avg ⭐',     fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars',   label:'Med ⭐',     fmt:(v)=>fmtFloat(v,1) },
    { key:'pct_of_starboard',label:'% of Board',fmt:(v)=>fmtPct(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('🪞 The Fourth Wall',
    [{key:'type',label:'Type',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'pct_of_starboard',label:'% board',fmt:(v)=>fmtPct(v)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* B1 – Hot-Hand Effect */
function genB1(sec) {
  const d = sec.data;
  const sorted = [...d].sort((a,b) => b.delta - a.delta);
  const cols = [
    { key:'user_id',       label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'baseline_rate', label:'Baseline', fmt:(v)=>fmtFloat(v,4) },
    { key:'seven_day_rate',label:'7-Day',    fmt:(v)=>fmtFloat(v,4) },
    { key:'delta',         label:'Δ',        fmt:(v)=>`<strong>${fmtFloat(v,4)}</strong>` },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, sorted.slice(0,5));
  const tableHTML = buildTable(cols, sorted, 50);
  const copyText  = buildCopyTable('🔥 Hot-Hand Effect',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'seven_day_rate',label:'7-Day rate',fmt:(v)=>fmtFloat(v,3)},
     {key:'delta',label:'Δ',fmt:(v)=>fmtFloat(v,3)}], sorted, 20);
  return { cardHTML, tableHTML, copyText };
}

/* B2 – Discovery Gap */
function genB2(sec) {
  const d    = sec.data;
  const entries = d.entries || [];
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Avg Discovery Gap', value: fmtHours(d.raw_avg_hours) },
    { label: 'Trimmed Avg',       value: fmtHours(d.trimmed_avg_hours) },
    { label: 'Necrostarring',     value: d.necrostarring ? 'Yes' : 'No' },
    { label: 'Max Wait',          value: entries[0] ? fmtHours((entries[0].latency_seconds||0)/3600) : '—', note: entries[0] ? uname(entries[0].user_id) : '' },
  ]);
  const cols = [
    { key:'rank',            label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',         label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',           label:'⭐',      fmt:(v)=>v },
    { key:'latency_seconds', label:'Wait',    fmt:(v)=>fmtHours(v/3600) },
    { key:'content_raw',     label:'Content', fmt:(v)=>esc((v||'').slice(0,80)) },
  ];
  const tableHTML = buildTable(cols, entries, 20);
  const copyText  = `**⏳ Discovery Gap**\nAvg wait: ${fmtHours(d.raw_avg_hours)} · Trimmed: ${fmtHours(d.trimmed_avg_hours)}\n`
    + entries.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} waited ${fmtHours((r.latency_seconds||0)/3600)}`).join('\n');
  return { cardHTML, tableHTML, copyText };
}

/* B3 – Vampire Hours */
function genB3(sec) {
  const d = sec.data;
  const cols = [
    { key:'user_id',    label:'User',      fmt:(v)=>esc(uname(v)) },
    { key:'night_pct',  label:'Night %',   fmt:(v)=>fmtPct(v,1) },
    { key:'night_stars',label:'Night ⭐',  fmt:(v)=>fmtNum(v) },
    { key:'total_stars',label:'Total ⭐',  fmt:(v)=>fmtNum(v) },
  ];
  const top = d[0] || {};
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`${fmtFloat(r.night_pct,0)}% night`, 'night');
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('🧛 Vampire Hours',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'night_pct',label:'Night %',fmt:(v)=>fmtPct(v,1)},
     {key:'night_stars',label:'Night ⭐',fmt:(v)=>v}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* B5 – The Reliable One */
function genB5(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',     label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',  label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'avg_stars',label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'std_dev',  label:'Std Dev', fmt:(v)=>fmtFloat(v,3) },
    { key:'entries',  label:'Entries', fmt:(v)=>v },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`σ=${fmtFloat(r.std_dev,3)}`, 'std dev');
  const tableHTML = buildTable(cols, d, 50);
  const copyText  = buildCopyTable('🎯 The Reliable One',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'avg_stars',label:'Avg',fmt:(v)=>fmtFloat(v,2)},{key:'std_dev',label:'σ',fmt:(v)=>fmtFloat(v,3)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* B6 – Cluster Cannon */
function genB6(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',              label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',           label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'cluster_events',    label:'Clusters',fmt:(v)=>v },
    { key:'entries_in_clusters',label:'Clustered Posts',fmt:(v)=>v },
    { key:'total_entries',     label:'Total',   fmt:(v)=>v },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`${r.cluster_events} clusters`, 'clusters');
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('💥 Cluster Cannon',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'cluster_events',label:'Clusters',fmt:(v)=>v},{key:'entries_in_clusters',label:'Posts',fmt:(v)=>v}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* B7 – Underdog Texts (message cards with low-star items) */
function genB7(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',        label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>v },
    { key:'content_raw', label:'Content', fmt:(v)=>esc((v||'').slice(0,100)) },
    { key:'sent_date',   label:'Date',    fmt:(v)=>fmtDate(v) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🐒 Underdog Texts (lowest-star entries)**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${(r.content_raw||'').slice(0,80)}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* B9 – Day of Week */
function genB9(sec) {
  const d = sec.data;
  const cols = [
    { key:'day',       label:'Day',     fmt:(v)=>esc(v) },
    { key:'entries',   label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'total_stars',label:'Stars',  fmt:(v)=>fmtNum(v) },
    { key:'avg_stars', label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
  ];
  const best = [...d].sort((a,b)=>b.entries-a.entries)[0] || {};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Most Active Day', value: esc(best.day||'—'), note: `${fmtNum(best.entries)} entries` },
  ]) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('📅 Day of Week Breakdown',
    [{key:'day',label:'Day',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* B10 – Night the Stars Aligned */
function genB10(sec) {
  const d = sec.data;
  const entries = d.entries || [];
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Date',         value: esc(d.date || '—') },
    { label: 'Entries',      value: fmtNum(d.entry_count) },
    { label: 'Total Stars',  value: fmtNum(d.total_stars) },
  ]);
  const list = document.createElement('div');
  list.className = 'embed-list';
  entries.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>v },
    { key:'content_raw', label:'Content', fmt:(v)=>esc((v||'').slice(0,100)) },
    { key:'sent_date',   label:'Time',    fmt:(v)=>fmtDateTime(v) },
  ];
  const tableHTML = buildTable(cols, entries, 51);
  const copyText = `**🌌 ${d.date} — ${fmtNum(d.entry_count)} entries · ⭐${fmtNum(d.total_stars)} stars**\n`
    + entries.slice(0,15).map(r=>`${uname(r.user_id)} · ⭐${r.stars} · ${(r.content_raw||'').slice(0,60)}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* B11 – Ghost Hours */
function genB11(sec) {
  const d = sec.data;
  const best = [...d].sort((a,b)=>b.entries-a.entries)[0] || {};
  const worst = [...d].sort((a,b)=>a.entries-b.entries)[0] || {};
  const cols = [
    { key:'hour_est',    label:'Hour (EST)', fmt:(v)=>`${String(v).padStart(2,'0')}:00` },
    { key:'entries',     label:'Entries',    fmt:(v)=>fmtNum(v) },
    { key:'total_stars', label:'Stars',      fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Peak Hour',  value: `${String(best.hour_est||0).padStart(2,'0')}:00 EST`, note: `${fmtNum(best.entries)} entries` },
    { label: 'Ghost Hour', value: `${String(worst.hour_est||0).padStart(2,'0')}:00 EST`, note: `${fmtNum(worst.entries)} entries` },
  ]) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('👻 Ghost Hours (EST)',
    [{key:'hour_est',label:'Hour',fmt:(v)=>`${String(v).padStart(2,'0')}:00`},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'total_stars',label:'Stars',fmt:(v)=>v}], d);
  return { cardHTML, tableHTML, copyText };
}

/* B12 – Monthly GOAT */
function genB12(sec) {
  const d = sec.data;
  const cols = [
    { key:'month_label',  label:'Month',   fmt:(v)=>esc(v) },
    { key:'user_id',      label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars_earned', label:'Stars',   fmt:(v)=>fmtNum(v) },
    { key:'entries',      label:'Entries', fmt:(v)=>v },
  ];
  // count crowns per user
  const counts = {};
  d.forEach(r => { const n = uname(r.user_id); counts[n] = (counts[n]||0)+1; });
  const topUser = Object.entries(counts).sort((a,b)=>b[1]-a[1])[0];
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Monthly Crown Leader', value: topUser ? esc(topUser[0]) : '—', note: topUser ? `${topUser[1]} months` : '' },
    { label: 'Months Covered', value: String(d.length) },
  ]);
  const tableHTML = buildTable(cols, d, 120);
  const copyText  = buildCopyTable('👑 Monthly GOAT',
    [{key:'month_label',label:'Month',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'stars_earned',label:'Stars',fmt:(v)=>v}], d, 30);
  return { cardHTML, tableHTML, copyText };
}

/* B13 – Slow Burn (entries with longest latency) */
function genB13(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => {
    const card = renderEmbedCard(row);
    const waitBadge = document.createElement('div');
    waitBadge.className = 'embed-badge';
    waitBadge.textContent = `⏳ waited ${fmtHours((row.latency_seconds||0)/3600)}`;
    card.querySelector('.embed-footer').prepend(waitBadge);
    list.appendChild(card);
  });
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',            label:'#',     fmt:(v)=>`#${v}` },
    { key:'user_id',         label:'User',  fmt:(v)=>esc(uname(v)) },
    { key:'stars',           label:'⭐',    fmt:(v)=>v },
    { key:'latency_seconds', label:'Wait',  fmt:(v)=>fmtHours(v/3600) },
    { key:'content_raw',     label:'Content',fmt:(v)=>esc((v||'').slice(0,80)) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**⏳ The Slow Burn (longest-delayed starboard entries)**\n`
    + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · waited ${fmtHours((r.latency_seconds||0)/3600)} · ⭐${r.stars}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* B14 – Don't Touch Grass */
function genB14(sec) {
  const d = sec.data;
  const days = d.days || [];
  const cols = [
    { key:'date',     label:'Date',     fmt:(v)=>esc(v) },
    { key:'entries',  label:'Entries',  fmt:(v)=>v },
    { key:'carriers', label:'Carriers', fmt:(v,r)=>esc((r.carriers||[]).map(uname).join(', ').slice(0,80)) },
  ];
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Streak Length', value: `${fmtNum(d.streak_days)} days` },
    { label: 'From', value: fmtDate(d.start_date) },
    { label: 'To',   value: fmtDate(d.end_date) },
  ]);
  const tableHTML = buildTable(cols, days, 60);
  const copyText = `**🌿 Don't Touch Grass Challenge**\n${fmtNum(d.streak_days)} consecutive days with starboard activity\n${fmtDate(d.start_date)} → ${fmtDate(d.end_date)}`;
  return { cardHTML, tableHTML, copyText };
}

/* C1 – Starboard Museum */
function genC1(sec) {
  const d    = sec.data;
  const top  = d.top15 || [];
  const bulk = d.bulk  || [];
  const all  = [...top, ...bulk];

  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  top.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);

  const cols = [
    { key:'rank',        label:'Rank',    fmt:(v)=>`<strong>#${v}</strong>` },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>`<strong>${v}</strong>` },
    { key:'sent_date',   label:'Date',    fmt:(v)=>fmtDate(v) },
    { key:'source_channel',label:'Channel',fmt:(v)=>esc(v||'—') },
  ];
  const tableHTML = buildTable(cols, all, 50);
  const copyText = `**🏛️ Starboard Museum — All-Time Top 50**\n`
    + all.slice(0,20).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${fmtDate(r.sent_date)}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C2 – Multimedia Multiplier */
function genC2(sec) {
  const d = sec.data;
  const cols = [
    { key:'type',                label:'Type',        fmt:(v)=>`${mediaEmoji(v)} ${esc(v)}` },
    { key:'avg_stars',           label:'Avg ⭐',       fmt:(v)=>fmtFloat(v,2) },
    { key:'entries',             label:'Entries',     fmt:(v)=>fmtNum(v) },
    { key:'pct_of_total',        label:'% of board',  fmt:(v)=>fmtPct(v,1) },
    { key:'multiplier_vs_text',  label:'vs Text',     fmt:(v)=>`${fmtFloat(v,3)}×` },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('🎬 Multimedia Multiplier',
    [{key:'type',label:'Type',fmt:(v)=>v},{key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)},
     {key:'multiplier_vs_text',label:'Multiplier',fmt:(v)=>`${fmtFloat(v,3)}×`}], d);
  return { cardHTML, tableHTML, copyText };
}

/* C3 – Extension Leaderboard */
function genC3(sec) {
  const d = sec.data;
  const cols = [
    { key:'ext',         label:'Ext',     fmt:(v)=>`<code>.${esc(v)}</code>` },
    { key:'entries',     label:'Entries', fmt:(v)=>v },
    { key:'avg_stars',   label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'max_stars',   label:'Max ⭐',  fmt:(v)=>v },
    { key:'total_stars', label:'Total ⭐',fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('📎 Extension Leaderboard',
    [{key:'ext',label:'Ext',fmt:(v)=>`.${v}`},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* C4 – GIF vs Image Showdown */
function genC4(sec) {
  const d = sec.data;
  const cols = [
    { key:'format',       label:'Format',  fmt:(v)=>esc(v) },
    { key:'entries',      label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',    label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars', label:'Med ⭐',  fmt:(v)=>fmtFloat(v,1) },
    { key:'max_stars',    label:'Max ⭐',  fmt:(v)=>v },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('🖼️ GIF vs Image Showdown',
    [{key:'format',label:'Format',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* C5 – Video Drops */
function genC5(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => {
    const r = Object.assign({}, row, {
      attachment_type: 'video',
      has_attachment: true,
      source_channel: row.source_channel || '#unknown',
    });
    list.appendChild(renderEmbedCard(r));
  });
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',               label:'#',        fmt:(v)=>`#${v}` },
    { key:'user_id',            label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'stars',              label:'⭐',       fmt:(v)=>v },
    { key:'attachment_filename',label:'File',     fmt:(v)=>esc(v||'—') },
    { key:'sent_date',          label:'Date',     fmt:(v)=>fmtDate(v) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🎬 Video Drops**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${r.attachment_filename||'?'}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C6 – Filename Hall of Fame */
function genC6(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',               label:'#',     fmt:(v)=>`#${v}` },
    { key:'user_id',            label:'User',  fmt:(v)=>esc(uname(v)) },
    { key:'stars',              label:'⭐',    fmt:(v)=>v },
    { key:'attachment_filename',label:'File',  fmt:(v)=>`<code>${esc(v||'—')}</code>` },
    { key:'content_raw',        label:'Text',  fmt:(v)=>esc((v||'').slice(0,60)) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText  = `**📁 Filename Hall of Fame**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · \`${r.attachment_filename||'?'}\``).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C7 – Screenshot Epidemic */
function genC7(sec) {
  const d = sec.data;
  const entries = d.entries || [];
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Screenshot Rate', value: fmtPct(d.screenshot_pct) },
    { label: 'Examples',        value: `${entries.length}` },
  ]);
  const list = document.createElement('div');
  list.className = 'embed-list';
  entries.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',               label:'#',    fmt:(v)=>`#${v}` },
    { key:'user_id',            label:'User', fmt:(v)=>esc(uname(v)) },
    { key:'stars',              label:'⭐',   fmt:(v)=>v },
    { key:'attachment_filename',label:'File', fmt:(v)=>`<code>${esc(v||'—')}</code>` },
  ];
  const tableHTML = buildTable(cols, entries, 20);
  const copyText = `**📸 Screenshot Epidemic**\n${fmtPct(d.screenshot_pct)} of images are phone screenshots\n`
    + entries.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${r.attachment_filename||'?'}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C8 – Shooting Star (high single post, one-hit wonder energy) */
function genC8(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',        label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>`<strong>${v}</strong>` },
    { key:'sent_date',   label:'Date',    fmt:(v)=>fmtDate(v) },
    { key:'content_raw', label:'Content', fmt:(v)=>esc((v||'').slice(0,80)) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🌠 Shooting Star — best one-hit performances**\n`
    + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${(r.content_raw||'').slice(0,60)}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C10 – Comeback Post */
function genC10(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => {
    const card = renderEmbedCard(row);
    const badge = document.createElement('div');
    badge.className = 'embed-badge';
    badge.textContent = `🔙 after ${fmtNum(row.gap_days)} days away`;
    card.querySelector('.embed-footer').prepend(badge);
    list.appendChild(card);
  });
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',           label:'#',     fmt:(v)=>`#${v}` },
    { key:'user_id',        label:'User',  fmt:(v)=>esc(uname(v)) },
    { key:'comeback_stars', label:'⭐',    fmt:(v)=>v },
    { key:'gap_days',       label:'Gap',   fmt:(v)=>`${fmtNum(v)} days` },
    { key:'comeback_date',  label:'Date',  fmt:(v)=>fmtDate(v) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🔙 The Comeback Post**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · came back after ${fmtNum(r.gap_days)} days · ⭐${r.comeback_stars}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C11 – The Snipers */
function genC11(sec) {
  const d = sec.data;
  const cols = [
    { key:'user_id',  label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'entries',  label:'Entries',  fmt:(v)=>v },
    { key:'avg_stars',label:'Avg ⭐',   fmt:(v)=>fmtFloat(v,2) },
  ];
  const sorted = [...d].sort((a,b)=>b.avg_stars-a.avg_stars);
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(sorted, r=>`${fmtFloat(r.avg_stars,2)} avg ⭐`, 'avg ⭐');
  const tableHTML = buildTable(cols, sorted, 30);
  const copyText  = buildCopyTable('🎯 The Snipers (highest avg stars, ≥3 posts)',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)},
     {key:'entries',label:'Posts',fmt:(v)=>v}], sorted, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C12 – First Blood */
function genC12(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  cardDiv.appendChild(renderEmbedCard(d));
  const cols = [
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>v },
    { key:'sent_date',   label:'Date',    fmt:(v)=>fmtDate(v) },
    { key:'source_channel',label:'Channel',fmt:(v)=>esc(v||'—') },
    { key:'content_raw', label:'Content', fmt:(v)=>esc(v||'—') },
  ];
  const tableHTML = buildTable(cols, [d]);
  const copyText = `**🩸 First Blood — first-ever starboard entry**\n${uname(d.user_id)} · ⭐${d.stars} · ${fmtDate(d.sent_date)} · ${d.source_channel||'#unknown'}\n> ${d.content_raw||''}`;
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C13 – Dormant Volcano */
function genC13(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',             label:'#',    fmt:(v)=>`#${v}` },
    { key:'user_id',          label:'User', fmt:(v)=>esc(uname(v)) },
    { key:'longest_gap_days', label:'Gap',  fmt:(v)=>`${fmtNum(v)} days` },
    { key:'gap_from',         label:'From', fmt:(v)=>fmtDate(v) },
    { key:'gap_to',           label:'To',   fmt:(v)=>fmtDate(v) },
  ];
  const top = d[0]||{};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Longest Silence',  value: `${fmtNum(top.longest_gap_days)} days`, note: uname(top.user_id) },
    { label: 'From', value: fmtDate(top.gap_from) },
    { label: 'To',   value: fmtDate(top.gap_to) },
  ]);
  const tableHTML = buildTable(cols, d, 20);
  const copyText  = buildCopyTable('🌋 Dormant Volcano (longest inactivity gap)',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'longest_gap_days',label:'Days',fmt:(v)=>fmtNum(v)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C14 – Monopoly Day */
function genC14(sec) {
  const d = sec.data;
  const cols = [
    { key:'date',        label:'Date',    fmt:(v)=>esc(v) },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'entries',     label:'Entries', fmt:(v)=>v },
    { key:'total_stars', label:'Stars',   fmt:(v)=>fmtNum(v) },
  ];
  const top = d[0]||{};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Top Date',   value: esc(top.date||'—') },
    { label: 'Dominated By', value: esc(uname(top.user_id)||'—'), note: `${top.entries} entries that day` },
  ]);
  const tableHTML = buildTable(cols, d, 20);
  const copyText  = buildCopyTable('🎲 Monopoly Day (single-user dominance)',
    [{key:'date',label:'Date',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'entries',label:'Posts',fmt:(v)=>v},{key:'total_stars',label:'Stars',fmt:(v)=>fmtNum(v)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C15 – Star Velocity Hall of Fame */
function genC15(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => {
    const card = renderEmbedCard(row);
    const badge = document.createElement('div');
    badge.className = 'embed-badge';
    badge.textContent = `⚡ ${fmtFloat(row.velocity,2)} ⭐/hr`;
    card.querySelector('.embed-footer').prepend(badge);
    list.appendChild(card);
  });
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',     label:'#',        fmt:(v)=>`#${v}` },
    { key:'user_id',  label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'stars',    label:'⭐',       fmt:(v)=>v },
    { key:'velocity', label:'⭐/hr',    fmt:(v)=>fmtFloat(v,2) },
    { key:'latency_hours',label:'After',fmt:(v)=>fmtHours(v) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**⚡ Star Velocity Hall of Fame**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ${fmtFloat(r.velocity,2)} ⭐/hr · ⭐${r.stars}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C16 – Repeat Customer */
function genC16(sec) {
  const d = sec.data;
  const cols = [
    { key:'user_id',                 label:'User',        fmt:(v)=>esc(uname(v)) },
    { key:'appearances',             label:'Appearances', fmt:(v)=>fmtNum(v) },
    { key:'total_stars_in_top_set',  label:'Stars in Top Set', fmt:(v)=>fmtNum(v) },
  ];
  const sorted = [...d].sort((a,b)=>b.appearances-a.appearances);
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(sorted, r=>`${r.appearances} appearances`, 'appearances');
  const tableHTML = buildTable(cols, sorted, 20);
  const copyText  = buildCopyTable('🔄 Repeat Customer',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'appearances',label:'App.',fmt:(v)=>v},
     {key:'total_stars_in_top_set',label:'Stars',fmt:(v)=>fmtNum(v)}], sorted, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C17 – Sleeper Agent */
function genC17(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',        label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',     label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',       label:'⭐',      fmt:(v)=>v },
    { key:'sent_date',   label:'Date',    fmt:(v)=>fmtDate(v) },
    { key:'content_raw', label:'Content', fmt:(v)=>esc((v||'').slice(0,80)) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🕵️ Sleeper Agent**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${(r.content_raw||'').slice(0,60)}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* C18 – The Avalanche (date-level stats) */
function genC18(sec) {
  const d = sec.data;
  const cols = [
    { key:'date',           label:'Date',       fmt:(v)=>esc(v) },
    { key:'entries',        label:'Entries',    fmt:(v)=>v },
    { key:'total_stars',    label:'Stars',      fmt:(v)=>fmtNum(v) },
    { key:'entries_per_hour',label:'Posts/hr',  fmt:(v)=>fmtFloat(v,2) },
  ];
  const top = [...d].sort((a,b)=>b.entries-a.entries)[0]||{};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Peak Day',   value: esc(top.date||'—') },
    { label: 'Entries',    value: fmtNum(top.entries) },
    { label: 'Posts/Hour', value: fmtFloat(top.entries_per_hour,2) },
  ]);
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('🌊 The Avalanche (peak activity days)',
    [{key:'date',label:'Date',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'entries_per_hour',label:'Posts/hr',fmt:(v)=>fmtFloat(v,2)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C24 – The Boomerang */
function genC24(sec) {
  const d = sec.data;
  const cols = [
    { key:'user_id',           label:'User',          fmt:(v)=>esc(uname(v)) },
    { key:'channel',           label:'Channel',       fmt:(v)=>esc(v||'—') },
    { key:'visits',            label:'Visits',        fmt:(v)=>v },
    { key:'avg_stars_per_visit',label:'Avg ⭐/visit', fmt:(v)=>fmtFloat(v,2) },
    { key:'total_stars',       label:'Total ⭐',      fmt:(v)=>fmtNum(v) },
  ];
  const sorted = [...d].sort((a,b)=>b.visits-a.visits);
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(sorted, r=>`${r.visits} visits to ${r.channel||'#?'}`, 'visits');
  const tableHTML = buildTable(cols, sorted, 20);
  const copyText  = buildCopyTable('🪃 The Boomerang (users who return to same channel)',
    [{key:'user_id',label:'User',fmt:(v)=>uname(v)},{key:'channel',label:'Channel',fmt:(v)=>v},
     {key:'visits',label:'Visits',fmt:(v)=>v}], sorted, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C26 – Vintage Year */
function genC26(sec) {
  const d = sec.data;
  const cols = [
    { key:'year',        label:'Year',    fmt:(v)=>esc(String(v)) },
    { key:'entries',     label:'Entries', fmt:(v)=>fmtNum(v) },
    { key:'total_stars', label:'Stars',   fmt:(v)=>fmtNum(v) },
    { key:'avg_stars',   label:'Avg ⭐',  fmt:(v)=>fmtFloat(v,2) },
    { key:'median_stars',label:'Med ⭐',  fmt:(v)=>fmtFloat(v,1) },
  ];
  const top = [...d].sort((a,b)=>b.avg_stars-a.avg_stars)[0]||{};
  const cardHTML = buildSummaryBox(sec) + buildStatCard([
    { label: 'Best Vintage', value: String(top.year||'—'), note: `${fmtFloat(top.avg_stars,2)} avg ⭐` },
  ]) + buildTable(cols, d);
  const tableHTML = buildTable(cols, d);
  const copyText  = buildCopyTable('🍷 Vintage Year',
    [{key:'year',label:'Year',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>v},
     {key:'avg_stars',label:'Avg ⭐',fmt:(v)=>fmtFloat(v,2)},{key:'total_stars',label:'Stars',fmt:(v)=>fmtNum(v)}], d);
  return { cardHTML, tableHTML, copyText };
}

/* C27 – Speed Runner */
function genC27(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',           label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',        label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'avg_wait_hours', label:'Avg Wait',fmt:(v)=>fmtHours(v) },
    { key:'entries',        label:'Entries', fmt:(v)=>v },
    { key:'total_stars',    label:'Stars',   fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`${fmtHours(r.avg_wait_hours)} avg`, 'wait');
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('⚡ Speed Runner (fastest to recognition)',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'avg_wait_hours',label:'Avg wait',fmt:(v)=>fmtHours(v)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C28 – The Librarian */
function genC28(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',            label:'#',        fmt:(v)=>`#${v}` },
    { key:'user_id',         label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'unique_channels', label:'Channels', fmt:(v)=>v },
    { key:'entries',         label:'Entries',  fmt:(v)=>fmtNum(v) },
    { key:'total_stars',     label:'Stars',    fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`${r.unique_channels} channels`, 'channels');
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('📚 The Librarian (most channel diversity)',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'unique_channels',label:'Channels',fmt:(v)=>v},{key:'entries',label:'Posts',fmt:(v)=>fmtNum(v)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C29 – King of the Hill */
function genC29(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',           label:'#',         fmt:(v)=>`#${v}` },
    { key:'user_id',        label:'User',      fmt:(v)=>esc(uname(v)) },
    { key:'top_channel',    label:'Domain',    fmt:(v)=>esc(v||'—') },
    { key:'top_channel_pct',label:'% in ch.', fmt:(v)=>fmtPct(v,1) },
    { key:'total_stars',    label:'Stars',     fmt:(v)=>fmtNum(v) },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`${fmtFloat(r.top_channel_pct,0)}% in ${r.top_channel||'?'}`, 'loyalty');
  const tableHTML = buildTable(cols, d, 20);
  const copyText  = buildCopyTable('👑 King of the Hill (channel loyalty)',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'top_channel',label:'Channel',fmt:(v)=>v},{key:'top_channel_pct',label:'%',fmt:(v)=>fmtPct(v,1)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C30 – Floor Raiser */
function genC30(sec) {
  const d = sec.data;
  const cols = [
    { key:'rank',      label:'#',        fmt:(v)=>`#${v}` },
    { key:'user_id',   label:'User',     fmt:(v)=>esc(uname(v)) },
    { key:'min_stars', label:'Min ⭐',   fmt:(v)=>v },
    { key:'avg_stars', label:'Avg ⭐',   fmt:(v)=>fmtFloat(v,2) },
    { key:'max_stars', label:'Max ⭐',   fmt:(v)=>v },
    { key:'entries',   label:'Entries',  fmt:(v)=>v },
  ];
  const cardHTML  = buildSummaryBox(sec) + buildPodiumCard(d, r=>`min ⭐${r.min_stars}`, 'floor ⭐');
  const tableHTML = buildTable(cols, d, 30);
  const copyText  = buildCopyTable('🏗️ Floor Raiser (consistently high minimum)',
    [{key:'rank',label:'#',fmt:(v)=>v},{key:'user_id',label:'User',fmt:(v)=>uname(v)},
     {key:'min_stars',label:'Min',fmt:(v)=>v},{key:'avg_stars',label:'Avg',fmt:(v)=>fmtFloat(v,2)}], d, 20);
  return { cardHTML, tableHTML, copyText };
}

/* C31 – The Crossover */
function genC31(sec) {
  const d = sec.data;
  const cardDiv = document.createElement('div');
  cardDiv.innerHTML = buildSummaryBox(sec);
  const list = document.createElement('div');
  list.className = 'embed-list';
  d.slice(0,5).forEach(row => list.appendChild(renderEmbedCard(row)));
  cardDiv.appendChild(list);
  const cols = [
    { key:'rank',          label:'#',       fmt:(v)=>`#${v}` },
    { key:'user_id',       label:'User',    fmt:(v)=>esc(uname(v)) },
    { key:'stars',         label:'⭐',      fmt:(v)=>v },
    { key:'source_channel',label:'Channel', fmt:(v)=>esc(v||'—') },
    { key:'sent_date',     label:'Date',    fmt:(v)=>fmtDate(v) },
    { key:'content_raw',   label:'Content', fmt:(v)=>esc((v||'').slice(0,60)) },
  ];
  const tableHTML = buildTable(cols, d, 20);
  const copyText = `**🔀 The Crossover**\n` + d.slice(0,10).map(r=>`#${r.rank} ${uname(r.user_id)} · ⭐${r.stars} · ${r.source_channel||'?'}`).join('\n');
  return { cardHTML: cardDiv.outerHTML, tableHTML, copyText };
}

/* Z – Server Totals */
function genZ(sec) {
  const d = sec.data;
  const cardHTML = buildStatCard([
    { label: 'Total Stars',    value: fmtNum(d.total_stars) },
    { label: 'Total Entries',  value: fmtNum(d.unique_users ? ROWS.length : 3894) },
    { label: 'Unique Members', value: fmtNum(d.unique_users) },
    { label: 'Server Members', value: fmtNum(d.total_server_members) },
    { label: 'Participation',  value: fmtPct(d.participation_rate) },
    { label: 'Days Active',    value: fmtNum(d.days_active) },
    { label: 'Total Words',    value: fmtNum(d.total_words) },
    { label: 'Woosh Count',    value: fmtNum(d.woosh_count) },
  ]);
  const statRows = Object.entries(d).filter(([,v])=>typeof v !== 'object').map(([k,v])=>({k,v}));
  const tableHTML = `<div class="table-wrap"><table class="data-table"><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>`
    + statRows.map(({k,v})=>`<tr><td>${esc(k)}</td><td>${esc(String(v))}</td></tr>`).join('')
    + `</tbody></table></div>`;
  const mostStarred = d.most_starred_post;
  const lines = [
    `**📊 Server Totals**`,
    `⭐ ${fmtNum(d.total_stars)} stars · ${ROWS.length.toLocaleString()} entries · ${fmtNum(d.unique_users)} users`,
    `${fmtNum(d.days_active)} active days · ${fmtNum(d.total_words)} words written`,
    `Participation: ${fmtPct(d.participation_rate)} of ${fmtNum(d.total_server_members)} members`,
    `Most active channel: ${d.most_active_channel||'—'}`,
  ];
  return { cardHTML, tableHTML, copyText: lines.join('\n') };
}

// ── MAIN SECTION DISPATCHER ───────────────────────────────────────────
const SECTION_GENERATORS = {
  L1: genL1, L2: genL2,
  A1: genA1, A3: genA3, A4: genA4, A5: genA5, A6: genA6,
  A7: genA7, A8: genA8, A11: genA11, A13: genA13,
  B1: genB1, B2: genB2, B3: genB3, B5: genB5, B6: genB6,
  B7: genB7, B9: genB9, B10: genB10, B11: genB11, B12: genB12,
  B13: genB13, B14: genB14,
  C1: genC1, C2: genC2, C3: genC3, C4: genC4, C5: genC5,
  C6: genC6, C7: genC7, C8: genC8, C10: genC10, C11: genC11,
  C12: genC12, C13: genC13, C14: genC14, C15: genC15, C16: genC16,
  C17: genC17, C18: genC18, C24: genC24, C26: genC26, C27: genC27,
  C28: genC28, C29: genC29, C30: genC30, C31: genC31,
  Z: genZ,
};

function renderAllSections() {
  for (const [key, sec] of Object.entries(SECS)) {
    const container = document.querySelector(`[data-section="${key}"]`);
    if (!container) continue;

    // Set description
    const descEl = container.querySelector('.section-description');
    if (descEl && sec.description) descEl.textContent = sec.description;

    // A2 special handling
    if (key === 'A2') {
      renderA2Special(container, sec);
      continue;
    }

    const gen = SECTION_GENERATORS[key];
    if (!gen) {
      const bodyEl = container.querySelector('.section-body');
      if (bodyEl) bodyEl.innerHTML = `<div class="section-loading">⚠️ No renderer for ${esc(key)}</div>`;
      continue;
    }

    let result;
    try {
      result = gen(sec);
    } catch(e) {
      console.error(`Section ${key} render error:`, e);
      const bodyEl = container.querySelector('.section-body');
      if (bodyEl) bodyEl.innerHTML = `<div class="section-loading">⚠️ Error rendering ${esc(key)}</div>`;
      continue;
    }

    // Store for mode switching
    container._cardHTML  = result.cardHTML  || '<div class="section-loading">No card view.</div>';
    container._tableHTML = result.tableHTML || '<div class="section-loading">No table view.</div>';
    container._copyText  = result.copyText  || '';

    const bodyEl = container.querySelector('.section-body');
    if (!bodyEl) continue;
    const mode = parseInt(bodyEl.dataset.modeView || '1', 10);
    bodyEl.innerHTML = mode === 1 ? container._cardHTML : container._tableHTML;

    // Wire embed copy buttons inside this section
    wireEmbedCopyBtns(bodyEl);
  }
}

// ── MODE TOGGLE ───────────────────────────────────────────────────────
function initModeToggles() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if (!btn) return;
    const section = btn.closest('.analytics-section');
    if (!section) return;
    const mode = parseInt(btn.dataset.mode, 10);
    // Update buttons
    section.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b === btn));
    // Update body
    const bodyEl = section.querySelector('.section-body');
    if (!bodyEl) return;
    bodyEl.dataset.modeView = String(mode);
    bodyEl.innerHTML = mode === 1 ? (section._cardHTML || '') : (section._tableHTML || '');
    wireEmbedCopyBtns(bodyEl);
  });
}

const TAB_ORDER = ['origin', 'study', 'formats', 'behavior', 'specialists', 'leaderboards', 'museum'];

// ── TAB NAVIGATION ────────────────────────────────────────────────────
function initTabs() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    const tab = btn.dataset.tab;
    switchToTab(tab);
  });
}

function switchToTab(tab) {
  const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
  if (!btn) return;
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.toggle('active', b === btn);
    b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `panel-${tab}`);
  });
}

function initTabArrows() {
  document.querySelector('.tab-arrow-prev')?.addEventListener('click', () => {
    const current = document.querySelector('.tab-btn.active');
    if (!current) return;
    const idx = TAB_ORDER.indexOf(current.dataset.tab);
    const prev = idx <= 0 ? TAB_ORDER[TAB_ORDER.length - 1] : TAB_ORDER[idx - 1];
    switchToTab(prev);
  });
  document.querySelector('.tab-arrow-next')?.addEventListener('click', () => {
    const current = document.querySelector('.tab-btn.active');
    if (!current) return;
    const idx = TAB_ORDER.indexOf(current.dataset.tab);
    const next = idx < 0 || idx >= TAB_ORDER.length - 1 ? TAB_ORDER[0] : TAB_ORDER[idx + 1];
    switchToTab(next);
  });
}

// ── COPY / DOWNLOAD BUTTONS ───────────────────────────────────────────
function wireUpButtons() {
  document.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.btn-copy-discord');
    if (copyBtn) {
      const section = copyBtn.closest('.analytics-section');
      if (section && section._copyText) {
        checkAndCopy(section._copyText);
      } else {
        toast('No copy text available.', 'warn');
      }
      return;
    }

    const dlBtn = e.target.closest('.btn-download-txt');
    if (dlBtn) {
      const section = dlBtn.closest('.analytics-section');
      const key = section ? section.dataset.section : 'section';
      const text = section ? (section._copyText || '') : '';
      if (text) {
        downloadTxt(text, `starboard_${key}.txt`);
        toast('Downloading .txt…', 'success');
      } else {
        toast('No text to download.', 'warn');
      }
    }
  });
}

// Wire copy buttons inside embed cards (inside sections or roller)
function wireEmbedCopyBtns(parent) {
  if (!parent) return;
  const buttons = parent.querySelectorAll('[data-row-copy]');
  buttons.forEach(btn => {
    try {
      btn.removeEventListener('click', onEmbedCopyClick);
      btn.addEventListener('click', onEmbedCopyClick);
    } catch(e) {
      // Silently fail
    }
  });
}

function onEmbedCopyClick(e) {
  e.stopPropagation();
  const card = e.currentTarget.closest('.discord-embed');
  if (!card) return;
  try {
    const row = JSON.parse(card.dataset.rowJson || '{}');
    checkAndCopy(copyTextForRow(row));
  } catch { toast('Copy failed.', 'danger'); }
}

// ── RANDOM MESSAGE ROLLER ─────────────────────────────────────────────
let lastRolledIndex = -1;

function initRandomRoller() {
  const btn = document.getElementById('btnRandom');
  if (btn) btn.addEventListener('click', rollRandom);
}

function rollRandom() {
  if (ROWS.length === 0) return;
  
  // Calculate quartiles for weighting
  const stars = ROWS.map(r => r.stars).sort((a, b) => a - b);
  const q50 = stars[Math.floor(stars.length * 0.5)];
  const q75 = stars[Math.floor(stars.length * 0.75)];
  
  // Filter and weight rows
  const weightedRows = ROWS.map((row, idx) => {
    let weight = 1;
    const hasMedia = row.has_attachment && (row.attachment_type === 'image' || row.attachment_type === 'gif' || row.attachment_type === 'video');
    const inQuartile = row.stars >= q50 && row.stars <= q75;
    
    if (hasMedia) weight *= 3; // Favor media
    if (inQuartile) weight *= 2; // Favor 50-75% quartile
    if (hasMedia && inQuartile) weight *= 2; // Extra boost for both
    
    return { row, weight, idx };
  });
  
  // Weighted random selection
  const totalWeight = weightedRows.reduce((sum, w) => sum + w.weight, 0);
  let random = Math.random() * totalWeight;
  let selectedIdx = 0;
  for (let i = 0; i < weightedRows.length; i++) {
    random -= weightedRows[i].weight;
    if (random <= 0) {
      selectedIdx = weightedRows[i].idx;
      break;
    }
  }
  
  // Avoid same twice in a row
  if (selectedIdx === lastRolledIndex && ROWS.length > 1) {
    const alternatives = weightedRows.filter(w => w.idx !== lastRolledIndex);
    if (alternatives.length > 0) {
      const altTotalWeight = alternatives.reduce((sum, w) => sum + w.weight, 0);
      random = Math.random() * altTotalWeight;
      for (let i = 0; i < alternatives.length; i++) {
        random -= alternatives[i].weight;
        if (random <= 0) {
          selectedIdx = alternatives[i].idx;
          break;
        }
      }
    }
  }
  
  lastRolledIndex = selectedIdx;
  const row = ROWS[selectedIdx];
  const cardEl = document.getElementById('randomCard');
  if (!cardEl) return;
  cardEl.className = 'discord-card';
  cardEl.innerHTML = '';
  const embed = renderEmbedCard(row, { showCopy: true });
  cardEl.appendChild(embed);
  wireEmbedCopyBtns(cardEl);
}

// ── MUSIC PLAYER ──────────────────────────────────────────────────────
function initMusic() {
  const audio   = document.getElementById('bgMusic');
  const btnPlay = document.getElementById('btnPlayPause');
  const btnMute = document.getElementById('btnMute');
  const vol     = document.getElementById('volumeSlider');
  const title   = document.getElementById('songTitle');
  const artist  = document.getElementById('songArtist');

  if (title)  title.textContent  = SONG_TITLE;
  if (artist) artist.textContent = SONG_ARTIST;

  if (!audio) return;

  audio.volume = 0.4;
  audio.muted  = true;
  if (vol) vol.value = '0.4';

  // Try to autoplay muted - retry on user interaction if it fails
  const tryAutoplay = () => {
    const promise = audio.play();
    if (promise !== undefined) {
      promise.catch(() => {
        // Autoplay blocked, will play on first user interaction
        const playOnInteraction = () => {
          audio.play().catch(() => {});
          document.removeEventListener('click', playOnInteraction);
          document.removeEventListener('keydown', playOnInteraction);
        };
        document.addEventListener('click', playOnInteraction, { once: true });
        document.addEventListener('keydown', playOnInteraction, { once: true });
      });
    }
  };
  tryAutoplay();

  // First interaction anywhere → unmute
  const unmute = () => {
    if (!hasUnmuted) {
      hasUnmuted = true;
      audio.muted = false;
      if (btnMute) btnMute.textContent = '🔊';
      // Also try to play if it wasn't already playing
      if (audio.paused) {
        audio.play().catch(() => {});
      }
    }
  };
  document.addEventListener('click', unmute, { once: true });
  document.addEventListener('keydown', unmute, { once: true });

  if (btnPlay) {
    btnPlay.addEventListener('click', (e) => {
      e.stopPropagation();
      if (audio.paused) {
        audio.play().catch(()=>{});
        btnPlay.textContent = '▐▐';
      } else {
        audio.pause();
        btnPlay.textContent = '▶';
      }
    });
  }

  if (btnMute) {
    btnMute.addEventListener('click', (e) => {
      e.stopPropagation();
      audio.muted = !audio.muted;
      btnMute.textContent = audio.muted ? '🔇' : '🔊';
    });
  }

  if (vol) {
    vol.addEventListener('input', () => {
      audio.volume = parseFloat(vol.value);
      if (parseFloat(vol.value) === 0) {
        audio.muted = true;
        if (btnMute) btnMute.textContent = '🔇';
      } else {
        audio.muted = false;
        if (btnMute) btnMute.textContent = '🔊';
      }
    });
    vol.addEventListener('click', e => e.stopPropagation());
  }

  audio.addEventListener('ended', () => { audio.play().catch(()=>{}); });

  audio.addEventListener('play', () => {
    if (btnPlay) btnPlay.textContent = '▐▐';
  });
  audio.addEventListener('pause', () => {
    if (btnPlay) btnPlay.textContent = '▶';
  });
}

// ── FILE PICKER FALLBACK ──────────────────────────────────────────────
function initFilePicker() {
  const input = document.getElementById('jsonFileInput');
  if (!input) return;
  input.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const status = document.getElementById('filePickerStatus');
    if (status) status.textContent = 'Reading…';
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      DB    = data;
      ROWS  = data.rows  || [];
      SECS  = data.sections || {};
      
      // Try to load UID map from file picker if user selects it
      // User can manually select uid_canonical_map.json after main JSON
      const uidInput = document.createElement('input');
      uidInput.type = 'file';
      uidInput.accept = '.json';
      uidInput.style.display = 'none';
      uidInput.addEventListener('change', async (e) => {
        const uidFile = e.target.files[0];
        if (uidFile) {
          try {
            const uidText = await uidFile.text();
            const uid = JSON.parse(uidText);
            NAMES = uid.canonical_names || {};
            ROW_OVRD = uid.row_overrides || {};
            // Re-render sections to update usernames
            renderAllSections();
          } catch(err) {
            console.warn('Failed to load UID map:', err);
          }
        }
      });
      document.body.appendChild(uidInput);
      // Note: User needs to manually select uid_canonical_map.json if needed
      
      onDataLoaded(data);
    } catch(err) {
      if (status) status.textContent = `Error: ${err.message}`;
    }
  });
}

// ── SHOUTOUT ──────────────────────────────────────────────────────────
const LEXI_AVATAR = 'https://cdn.discordapp.com/avatars/140564059417346049/b048f18799364d9b5be1c8e719961497.webp?size=256';

function injectShoutout() {
  const footer = document.getElementById('site-footer');
  if (!footer) return;
  const el = document.createElement('div');
  el.className = 'shoutout-card';
  el.innerHTML = `
    <div class="shoutout-text">
      <img src="${LEXI_AVATAR}" alt="Lexi" class="shoutout-avatar" onerror="this.style.display='none'" />
      <div class="shoutout-body">
        Big shoutout to <strong>Lexi</strong> ❤️ for helping me pinpoint 4 user IDs:
        <code>210907256068374529 · 299009846550855682 · 840701943180820480 · 456226577798135808</code>
        to one user: <span class="spoiler" tabindex="0" role="button" aria-label="Click to reveal spoiler">adamthedog</span>
      </div>
    </div>`;
  footer.insertAdjacentElement('beforebegin', el);
  el.querySelector('.spoiler').addEventListener('click', function() {
    this.classList.toggle('revealed');
  });
  el.querySelector('.spoiler').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') e.currentTarget.classList.toggle('revealed');
  });
}

// ── LOADING STATE ─────────────────────────────────────────────────────
function showLoadingState(show) {
  const el = document.getElementById('loading-state');
  if (el) el.classList.toggle('hidden', !show);
  const fp = document.getElementById('file-picker-section');
  if (fp) fp.classList.toggle('hidden', show); // hide file picker while loading
}

// ── ON DATA LOADED ────────────────────────────────────────────────────
function onDataLoaded(data) {
  const meta  = data.meta || {};
  const zData = (SECS.Z && SECS.Z.data) || {};
  const stars  = zData.total_stars || 33100;
  const entries = ROWS.length;
  const users  = meta.unique_users || 240;

  // Tab title: just the number (no unicode star)
  document.title = stars.toLocaleString();

  // Hide title/subtitle when stars load
  const siteTitle = document.querySelector('.site-title');
  const siteSubtitle = document.querySelector('.site-subtitle');
  if (siteTitle && stars >= 33100) {
    siteTitle.style.display = 'none';
  }
  if (siteSubtitle && stars >= 33100) {
    siteSubtitle.style.display = 'none';
  }

  // Hero stars badge (big 33100 with header-stars-badge background)
  const heroNum = document.getElementById('heroStarNumber');
  if (heroNum) {
    heroNum.textContent = stars.toLocaleString();
    heroNum.style.fontSize = '32px';
    heroNum.style.fontWeight = 'bold';
  }
  const heroBadge = document.getElementById('heroStarsBadge');
  if (heroBadge) heroBadge.classList.add('hero-stars-badge-large');

  const heroMeta = document.getElementById('heroMeta');
  if (heroMeta) {
    const dr = meta.date_range || {};
    const y1 = dr.first ? new Date(dr.first).getFullYear() : 2017;
    const y2 = dr.last  ? new Date(dr.last).getFullYear()  : 2026;
    const yrs = y2 - y1 + 1;
    heroMeta.innerHTML = `<span>${entries.toLocaleString()} entries</span><span class="hero-dot">·</span><span>${users} unique users</span><span class="hero-dot">·</span><span>${yrs} years</span>`;
  }

  // Marquee
  const starsStr = stars.toLocaleString();
  const marqueeText = `⭐ welcome to the starboard ⭐ &nbsp;&nbsp;&nbsp; ${entries.toLocaleString()} entries &nbsp;&nbsp;&nbsp; ${starsStr} stars &nbsp;&nbsp;&nbsp; ${users} unique voices &nbsp;&nbsp;&nbsp; `;
  document.querySelectorAll('.marquee-content').forEach(el => el.innerHTML = marqueeText + marqueeText);

  // Footer date
  const footerDate = document.getElementById('footerDateRange');
  if (footerDate && meta.date_range && meta.date_range.last) {
    const last = new Date(meta.date_range.last);
    footerDate.textContent = last.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  // Show app
  showLoadingState(false);
  const fpSection = document.getElementById('file-picker-section');
  if (fpSection) fpSection.classList.add('hidden');
  const shell = document.getElementById('app-shell');
  if (shell) shell.classList.remove('hidden');

  // Show sidebar only after JSON load; shift main column
  const sidebar = document.getElementById('blog-sidebar');
  if (sidebar) sidebar.classList.remove('hidden');
  document.getElementById('main-content').classList.add('has-sidebar');

  // Render
  renderAllSections();
  initRandomRoller();
  initTabArrows();
}

// ── FETCH AND INIT ────────────────────────────────────────────────────
async function init() {
  // Music (runs regardless of data)
  initMusic();
  initTabs();
  initModeToggles();
  wireUpButtons();
  injectShoutout();
  initFilePicker();

  // Check if running from file:// protocol (CORS will block fetch)
  const isFileProtocol = window.location.protocol === 'file:';

  if (isFileProtocol) {
    // Skip fetch attempts, show file picker immediately
    showLoadingState(false);
    const fp = document.getElementById('file-picker-section');
    if (fp) fp.classList.remove('hidden');
    const status = document.getElementById('filePickerStatus');
    if (status) status.textContent = 'Please select your starboard_analytics.json file to begin.';
    return;
  }

  // Try to load UID map (only if not file://)
  if (!isFileProtocol) {
    try {
      const r = await fetch(UIDMAP_PATH);
      if (r.ok) {
        const uid = await r.json();
        NAMES    = uid.canonical_names || {};
        ROW_OVRD = uid.row_overrides   || {};
      }
    } catch(e) {
      // Silently fail - UID map is optional
    }
  }

  // Show loading state, hide file picker while fetching
  showLoadingState(true);

  // Auto-fetch main JSON
  try {
    const r = await fetch(JSON_PATH);
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${r.statusText}`);
    const data = await r.json();
    DB   = data;
    ROWS = data.rows     || [];
    SECS = data.sections || {};
    onDataLoaded(data);
  } catch(e) {
    showLoadingState(false);
    // Show file picker fallback
    const fp = document.getElementById('file-picker-section');
    if (fp) fp.classList.remove('hidden');
    const status = document.getElementById('filePickerStatus');
    if (status) status.textContent = 'Auto-load failed — please select the JSON file manually.';
  }
}

document.addEventListener('DOMContentLoaded', init);
