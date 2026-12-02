/* ---------- email alerts and monthly report ----------
   To turn these on: choose setupEmailTriggers in the function list at the top of the editor, then Run.
   Daily at 7 AM: emails services (and registrations) that just became due soon or overdue.
   1st of each month at 7 AM: emails last month's report for every truck.
   Who gets each email, and whether it is on, is set by admins in the app under More > Settings > Email alerts
   (saved in Script properties as EMAIL_SETTINGS). Until then: everyone on the Users tab whose Role is Admin or Manager.
   To preview without emailing the crew: run testServiceAlert or testMonthlyReport (sends only to this account).
   To turn them off: run stopEmailTriggers. */
var APP_URL = 'https://emschief.github.io/ems-trucks/';
var ALERT_TZ = 'America/New_York';

/* Email settings: { alerts: {on, to: [emails]}, monthly: {on, to: [emails]} }. Only people still on the Users tab get mail. */
function emailSettings_(users) {
  var known = users.map(function (u) { return String(u.email || '').trim().toLowerCase(); }).filter(function (e) { return /@/.test(e); });
  var def = users.filter(function (u) { return /^(admin|manager)$/i.test(String(u.role || '').trim()); })
    .map(function (u) { return String(u.email || '').trim().toLowerCase(); }).filter(function (e) { return /@/.test(e); });
  var saved = {}; try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('EMAIL_SETTINGS') || '{}'); } catch (e) {}
  var out = {};
  ['alerts', 'monthly'].forEach(function (k) {
    var s = saved[k] || {};
    var to = (s.to || def).map(function (e) { return String(e).trim().toLowerCase(); })
      .filter(function (e, i, a) { return known.indexOf(e) >= 0 && a.indexOf(e) === i; });
    out[k] = { on: s.on !== false, to: to };
  });
  return out;
}
function getEmailSettings(pin) { needAdmin_(pin); return emailSettings_(data_('admin').users); }
function saveEmailSettings(pin, s) {
  needAdmin_(pin);
  var clean = {};
  ['alerts', 'monthly'].forEach(function (k) {
    var v = (s && s[k]) || {};
    clean[k] = { on: v.on !== false, to: (v.to || []).map(function (e) { return String(e).trim().toLowerCase(); }).filter(function (e) { return /@/.test(e); }).slice(0, 50) };
  });
  PropertiesService.getScriptProperties().setProperty('EMAIL_SETTINGS', JSON.stringify(clean));
  return emailSettings_(data_('admin').users);
}
/* Admin "Send test" button in the app: sends the email now, marked [Test], to that email's chosen people. */
function sendTestEmail(pin, kind) {
  needAdmin_(pin);
  var to = emailSettings_(data_('admin').users)[kind === 'monthly' ? 'monthly' : 'alerts'].to;
  if (!to.length) throw new Error('Tick at least one person for this email first, then save.');
  return kind === 'monthly' ? monthlyReport_(true, to) : serviceAlert_(true, to);
}
function esc_(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function n0_(v) { return v === null || v === undefined || v === '' ? '—' : String(Math.round(Number(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function fmtD_(s) { return s ? Utilities.formatDate(date_(s), tz_(), 'MMM d, yyyy') : ''; }
function fuelFor_(d, tid) {
  return d.fuel.filter(function (f) { return f.truck === tid && f.odo !== null; })
    .sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; });
}
function maxOdo_(d, tid) {
  var o = fuelFor_(d, tid).map(function (x) { return x.odo; })
    .concat(d.maint.filter(function (m) { return m.truck === tid && m.odo !== null; }).map(function (m) { return m.odo; }));
  return o.length ? Math.max.apply(null, o) : null;
}
/* Same rule as the app: the month's highest odometer minus the highest reading before the month
   (or the month's first reading when there is nothing earlier). Gallons = every fill-up in the month. */
function monthStats_(d, tid, key) {
  var r = fuelFor_(d, tid);
  var all = d.fuel.filter(function (f) { return f.truck === tid && f.ts.slice(0, 7) === key; });
  var gal = all.reduce(function (s, x) { return s + (Number(x.gal) || 0); }, 0);
  var inP = r.filter(function (x) { return x.ts.slice(0, 7) === key; }), miles = 0;
  if (inP.length) {
    var first = inP[0].ts, before = r.filter(function (x) { return x.ts < first; });
    var hi = Math.max.apply(null, inP.map(function (x) { return x.odo; }));
    var base = before.length ? Math.max.apply(null, before.map(function (x) { return x.odo; })) : inP[0].odo;
    miles = Math.max(0, hi - base);
  }
  return { miles: miles, gal: gal, fills: all.length, mpg: gal > 0 && miles > 0 ? miles / gal : null };
}
/* Same rule as the app's Upcoming list: the newest record of each service type per truck sets the next service.
   Due soon = within 15 days or 500 miles. Registrations are flagged within 30 days of expiring. */
function dueItems_(d) {
  var latest = {}, out = [];
  var today = date_(Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd')).getTime();
  function days(s) { return Math.round((date_(s).getTime() - today) / 864e5); }
  function dayText(n) { return n < 0 ? -n + ' day' + (n === -1 ? '' : 's') + ' overdue' : n === 0 ? 'due today' : 'in ' + n + ' day' + (n === 1 ? '' : 's'); }
  d.maint.forEach(function (m) {
    var k = m.truck + '|' + String(m.type || '').toLowerCase(), c = latest[k];
    if (!c || m.date > c.date) latest[k] = m;
  });
  Object.keys(latest).forEach(function (k) {
    var m = latest[k], st, sort, detail;
    if (m.nextBy === 'Date' && m.nextDate) {
      var n = days(m.nextDate);
      st = n < 0 ? 'overdue' : n <= 15 ? 'soon' : 'ok'; sort = n;
      detail = 'Due ' + fmtD_(m.nextDate) + ' (' + dayText(n) + ')';
    } else if (m.nextBy === 'Mileage' && m.nextMiles !== null) {
      var cur = maxOdo_(d, m.truck); if (cur === null) return;
      var left = m.nextMiles - cur;
      st = left < 0 ? 'overdue' : left <= 500 ? 'soon' : 'ok'; sort = left / 30;
      detail = 'Due at ' + n0_(m.nextMiles) + ' mi (' + (left < 0 ? n0_(-left) + ' mi overdue' : n0_(left) + ' mi to go') + ', now ' + n0_(cur) + ' mi)';
    } else return;
    out.push({ truck: m.truck, what: m.type || 'Service', status: st, sort: sort, detail: detail,
      last: 'Last done ' + fmtD_(m.date) + ' at ' + n0_(m.odo) + ' mi', key: 'svc|' + m.id + '|' + st });
  });
  d.trucks.forEach(function (t) {
    if (!t.regExp) return;
    var n = days(t.regExp), st = n < 0 ? 'overdue' : n <= 30 ? 'soon' : 'ok';
    out.push({ truck: t.id, what: 'Registration', status: st, sort: n, detail: (n < 0 ? 'Expired ' : 'Expires ') + fmtD_(t.regExp) + ' (' + dayText(n).replace('overdue', 'ago') + ')',
      last: '', key: 'reg|' + t.id + '|' + t.regExp + '|' + st });
  });
  var rank = { overdue: 0, soon: 1, ok: 2 };
  return out.sort(function (a, b) { return rank[a.status] - rank[b.status] || a.sort - b.sort; });
}
function truckOrder_(d) { return d.trucks.slice().sort(function (a, b) { return (a.truckId || 0) - (b.truckId || 0); }); }
function statusPill_(st) {
  var c = st === 'overdue' ? ['#FBE3E6', '#C8102E', 'Overdue'] : st === 'soon' ? ['#FDF1DC', '#9A620A', 'Due soon'] : ['#E3E8ED', '#5A6878', 'Scheduled'];
  return '<span style="background:' + c[0] + ';color:' + c[1] + ';font-weight:700;font-size:12px;padding:3px 8px;border-radius:99px;white-space:nowrap">' + c[2] + '</span>';
}
var TD_ = 'padding:8px 10px;border-bottom:1px solid #E3E8ED;vertical-align:top;';
var TH_ = 'padding:8px 10px;border-bottom:2px solid #D3DAE1;text-align:left;font-size:12px;color:#5A6878;text-transform:uppercase;letter-spacing:.05em;';
function wrap_(title, sub, inner) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;color:#14202D;max-width:680px;margin:0 auto">' +
    '<div style="background:#14202D;color:#F2F5F8;padding:16px 18px;border-radius:10px 10px 0 0"><div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;opacity:.75">EMS Trucks</div>' +
    '<div style="font-size:22px;font-weight:700;margin-top:2px">' + esc_(title) + '</div>' + (sub ? '<div style="font-size:14px;opacity:.8;margin-top:4px">' + esc_(sub) + '</div>' : '') + '</div>' +
    '<div style="border:1px solid #D3DAE1;border-top:0;border-radius:0 0 10px 10px;padding:16px 18px">' + inner +
    '<p style="margin:18px 0 0"><a href="' + APP_URL + '" style="background:#C8102E;color:#fff;text-decoration:none;font-weight:700;padding:10px 16px;border-radius:8px;display:inline-block">Open EMS Trucks</a></p>' +
    '<p style="font-size:12px;color:#5A6878;margin-top:16px">Sent automatically by the EMS Trucks app. Admins choose who gets it in the app under More &rarr; Settings &rarr; Email alerts.</p></div></div>';
}
function dueHtml_(d, items, freshKeys) {
  if (!items.length) return '<p style="color:#5A6878;margin:6px 0">Nothing due or overdue.</p>';
  return '<table style="border-collapse:collapse;width:100%;font-size:14px"><tr><th style="' + TH_ + '">Truck</th><th style="' + TH_ + '">Service</th><th style="' + TH_ + '">Status</th></tr>' +
    items.map(function (x) {
      var t = d.trucks.filter(function (y) { return y.id === x.truck; })[0];
      return '<tr><td style="' + TD_ + 'font-weight:700">' + esc_(t ? t.name : x.truck) + '</td><td style="' + TD_ + '">' + esc_(x.what) +
        (freshKeys && freshKeys[x.key] ? ' <b style="color:#C8102E;font-size:11px">NEW</b>' : '') +
        '<div style="color:#5A6878;font-size:13px;margin-top:2px">' + esc_(x.detail) + '</div>' + (x.last ? '<div style="color:#5A6878;font-size:12px">' + esc_(x.last) + '</div>' : '') +
        '</td><td style="' + TD_ + '">' + statusPill_(x.status) + '</td></tr>';
    }).join('') + '</table>';
}
/* Sending. When Script properties has RESEND_API_KEY and MAIL_FROM, mail goes out through Resend (resend.com)
   from the department's own domain, so Comcast, Verizon and others accept it. Without them it sends through this account's Gmail.
   If Resend fails, the email still goes out through Google mail and the error is saved as MAIL_LAST_ERROR.
   Test emails (strict) show the Resend error instead, so a bad key or unverified domain is caught right away. */
function send_(to, subject, html, strict) {
  var p = PropertiesService.getScriptProperties();
  var key = (p.getProperty('RESEND_API_KEY') || '').trim(), from = (p.getProperty('MAIL_FROM') || '').trim();
  var text = subject + '\n\nOpen the app: ' + APP_URL;
  if (key && from) {
    var err = resendSend_(key, from, (p.getProperty('MAIL_REPLY_TO') || '').trim(), to, subject, html, text);
    if (!err) { p.deleteProperty('MAIL_LAST_ERROR'); return; }
    p.setProperty('MAIL_LAST_ERROR', new Date().toISOString() + ' ' + err);
    if (strict) throw new Error('Email service (Resend) refused the email: ' + err);
    console.warn('Resend failed, using Google mail instead: ' + err);
  }
  /* GmailApp, not MailApp: MailApp sends from a Google bounce address that Comcast rejects ("sender rejected").
     GmailApp sends as this account itself (it shows in its Sent folder), which Comcast accepts. */
  GmailApp.sendEmail(to.join(','), subject, text, { htmlBody: html, name: 'EMS Trucks' });
}
/* One call to Resend's API. Returns '' when sent, otherwise the reason. */
function resendSend_(key, from, replyTo, to, subject, html, text) {
  var body = { from: from, to: to.slice(0, 50), subject: subject, html: html, text: text };
  if (replyTo) body.reply_to = replyTo;
  try {
    var r = UrlFetchApp.fetch('https://api.resend.com/emails', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + key }, payload: JSON.stringify(body) });
    var code = r.getResponseCode();
    if (code >= 200 && code < 300) return '';
    var msg = r.getContentText(); try { msg = JSON.parse(msg).message || msg; } catch (e) {}
    return 'HTTP ' + code + ': ' + String(msg).slice(0, 300);
  } catch (e) { return String(e && e.message || e); }
}

/* Daily check. Emails only when something newly becomes due soon or overdue, listing everything currently due. */
function checkServiceDue() { return serviceAlert_(false); }
function testServiceAlert() { return serviceAlert_(true, [Session.getEffectiveUser().getEmail()]); }
function serviceAlert_(test, testTo) {
  var d = data_('admin'), cfg = emailSettings_(d.users).alerts;
  if (!test && (!cfg.on || !cfg.to.length)) return 'Service alerts are off or have no recipients';
  var items = dueItems_(d).filter(function (x) { return x.status !== 'ok'; });
  var props = PropertiesService.getScriptProperties();
  var sent = JSON.parse(props.getProperty('ALERT_SENT') || '{}'), fresh = {}, now = {}, nFresh = 0;
  items.forEach(function (x) { now[x.key] = 1; if (!sent[x.key]) { fresh[x.key] = 1; nFresh++; } });
  if (!test) props.setProperty('ALERT_SENT', JSON.stringify(now));
  if (!test && !nFresh) return 'Nothing new';
  var over = items.filter(function (x) { return x.status === 'overdue'; }).length, soon = items.length - over;
  var parts = []; if (over) parts.push(over + ' overdue'); if (soon) parts.push(soon + ' due soon');
  var subject = (test ? '[Test] ' : '') + 'EMS Trucks: ' + (parts.join(', ') || 'nothing due');
  var html = wrap_('Service alert', Utilities.formatDate(new Date(), ALERT_TZ, 'EEEE, MMMM d, yyyy'),
    (test ? '<p style="background:#FDF1DC;padding:8px 10px;border-radius:8px">Test email: this is what the daily service alert looks like.</p>' : '') +
    '<p style="margin:0 0 10px">' + (nFresh ? 'New since the last alert are marked <b style="color:#C8102E">NEW</b>.' : 'Everything currently due or overdue:') + '</p>' +
    dueHtml_(d, items, fresh));
  send_(test ? testTo : cfg.to, subject, html, test);
  return 'Sent: ' + subject;
}

/* Monthly report for last month. Sent once per month. */
function sendMonthlyReport() { return monthlyReport_(false); }
function testMonthlyReport() { return monthlyReport_(true, [Session.getEffectiveUser().getEmail()]); }
function monthlyReport_(test, testTo) {
  var now = new Date();
  var y = Number(Utilities.formatDate(now, ALERT_TZ, 'yyyy')), mo = Number(Utilities.formatDate(now, ALERT_TZ, 'M')) - 1;
  if (mo === 0) { y--; mo = 12; }
  var key = y + '-' + (mo < 10 ? '0' : '') + mo;
  var props = PropertiesService.getScriptProperties();
  if (!test && props.getProperty('LAST_REPORT') === key) return 'Already sent for ' + key;
  var d = data_('admin'), cfg = emailSettings_(d.users).monthly;
  if (!test && (!cfg.on || !cfg.to.length)) return 'Monthly report is off or has no recipients';
  var label = Utilities.formatDate(date_(key + '-01'), tz_(), 'MMMM yyyy');
  var due = dueItems_(d).filter(function (x) { return x.status !== 'ok'; });
  var trucks = truckOrder_(d), tot = { miles: 0, gal: 0, fills: 0, svc: 0 };
  var sections = trucks.map(function (t) {
    var s = monthStats_(d, t.id, key);
    tot.miles += s.miles; tot.gal += s.gal; tot.fills += s.fills;
    var done = d.maint.filter(function (m) { return m.truck === t.id && String(m.date).slice(0, 7) === key; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    tot.svc += done.length;
    var tDue = due.filter(function (x) { return x.truck === t.id; });
    var cell = function (k, v) { return '<td style="padding:8px 10px;background:#F4F6F8;border:1px solid #E3E8ED"><div style="font-size:11px;color:#5A6878;text-transform:uppercase;letter-spacing:.05em">' + k + '</div><div style="font-size:18px;font-weight:700">' + v + '</div></td>'; };
    return '<h2 style="font-size:18px;margin:22px 0 8px;border-top:1px solid #E3E8ED;padding-top:16px">' + esc_(t.name) + '</h2>' +
      '<table style="border-collapse:collapse;width:100%"><tr>' + cell('Miles', n0_(s.miles)) + cell('Gallons', (Math.round(s.gal * 10) / 10)) +
      cell('MPG', s.mpg ? s.mpg.toFixed(1) : '—') + cell('Fill-ups', s.fills) + '</tr></table>' +
      '<div style="font-weight:700;margin:12px 0 4px">Services performed in ' + esc_(label) + '</div>' +
      (done.length ? '<table style="border-collapse:collapse;width:100%;font-size:14px">' + done.map(function (m) {
        return '<tr><td style="' + TD_ + 'white-space:nowrap">' + esc_(fmtD_(m.date)) + '</td><td style="' + TD_ + '"><b>' + esc_(m.type || 'Service') + '</b>' +
          (m.provider ? ' · ' + esc_(m.provider) : '') + (m.work ? '<div style="color:#5A6878;font-size:13px">' + esc_(m.work) + '</div>' : '') +
          '</td><td style="' + TD_ + 'text-align:right;white-space:nowrap">' + n0_(m.odo) + ' mi</td></tr>';
      }).join('') + '</table>' : '<p style="color:#5A6878;margin:4px 0">None.</p>') +
      '<div style="font-weight:700;margin:12px 0 4px">Due or overdue now</div>' +
      (tDue.length ? '<table style="border-collapse:collapse;width:100%;font-size:14px">' + tDue.map(function (x) {
        return '<tr><td style="' + TD_ + '"><b>' + esc_(x.what) + '</b><div style="color:#5A6878;font-size:13px">' + esc_(x.detail) + '</div></td><td style="' + TD_ + 'text-align:right">' + statusPill_(x.status) + '</td></tr>';
      }).join('') + '</table>' : '<p style="color:#5A6878;margin:4px 0">Nothing due.</p>');
  }).join('');
  var cellT = function (k, v) { return '<td style="padding:10px;background:#14202D;color:#F2F5F8;border:2px solid #fff;border-radius:6px"><div style="font-size:11px;opacity:.75;text-transform:uppercase;letter-spacing:.05em">' + k + '</div><div style="font-size:20px;font-weight:700">' + v + '</div></td>'; };
  var summary = '<div style="font-weight:700;margin-bottom:6px">All trucks</div><table style="border-collapse:collapse;width:100%"><tr>' +
    cellT('Miles', n0_(tot.miles)) + cellT('Gallons', Math.round(tot.gal * 10) / 10) + cellT('Services done', tot.svc) + cellT('Due / overdue', due.length) + '</tr></table>';
  var subject = (test ? '[Test] ' : '') + 'EMS Trucks report: ' + label;
  var html = wrap_('Monthly report', label,
    (test ? '<p style="background:#FDF1DC;padding:8px 10px;border-radius:8px">Test email: this is what the monthly report looks like. A real one is sent on the 1st for the month before.</p>' : '') +
    summary + sections +
    '<p style="font-size:12px;color:#5A6878;margin-top:16px">Miles and gallons come from the Google Form fill-ups, using the same rules as the app\'s Reports screen.</p>');
  send_(test ? testTo : cfg.to, subject, html, test);
  if (!test) props.setProperty('LAST_REPORT', key);
  return 'Sent: ' + subject;
}

/* Turn the schedule on (run once from the editor) or off. Safe to run again: it replaces the old schedule. */
function setupEmailTriggers() {
  stopEmailTriggers();
  ScriptApp.newTrigger('checkServiceDue').timeBased().atHour(7).everyDays(1).inTimezone(ALERT_TZ).create();
  ScriptApp.newTrigger('sendMonthlyReport').timeBased().onMonthDay(1).atHour(7).inTimezone(ALERT_TZ).create();
  return 'Email alerts on: daily service check and monthly report at 7 AM Eastern.';
}
function stopEmailTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['checkServiceDue', 'sendMonthlyReport'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  return 'Email alerts off.';
}
