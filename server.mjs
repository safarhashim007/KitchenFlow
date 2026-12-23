import { encodeTicket } from './printer.mjs'
import { isIP } from 'node:net'
import { transmit } from './printer.mjs'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const db = new DatabaseSync(process.env.KOT_DB || join(root, 'restaurant.sqlite'))
db.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS menu(id INTEGER PRIMARY KEY, name TEXT, category TEXT, station TEXT, cents INTEGER, active INTEGER);
  CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, table_no INTEGER, paid TEXT, paid_at TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS open_table ON orders(table_no) WHERE paid IS NULL AND table_no IS NOT NULL;
  CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY, order_id INTEGER, station TEXT, kind TEXT, created TEXT, ready INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS lines(id INTEGER PRIMARY KEY, ticket_id INTEGER, name TEXT, cents INTEGER, qty INTEGER, note TEXT, void_of INTEGER);
  CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, result TEXT);
  CREATE TABLE IF NOT EXISTS stations(name TEXT PRIMARY KEY, printer TEXT DEFAULT '');
`)
const sql = (query) => db.prepare(query)
const now = () => new Date().toISOString()
const must = (condition, message) => { if (!condition) throw Error(message) }
const transaction = (fn) => {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS dining_tables(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,floor TEXT NOT NULL,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS printers(id INTEGER PRIMARY KEY,name TEXT,section TEXT,connection TEXT,host TEXT,port INTEGER);
CREATE TABLE IF NOT EXISTS print_jobs(id INTEGER PRIMARY KEY,printer_id INTEGER,content TEXT,status TEXT DEFAULT 'pending',error TEXT DEFAULT '',attempts INTEGER DEFAULT 0,retry_of INTEGER,created TEXT,updated TEXT,dedupe_key TEXT);`)
function ensureColumn(table,col,def){if(!sql(`PRAGMA table_info(${table})`).all().some(c=>c.name===col))db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`)}
ensureColumn('print_jobs','attempts','INTEGER DEFAULT 0')
ensureColumn('print_jobs','retry_of','INTEGER')
ensureColumn('print_jobs','created','TEXT')
ensureColumn('print_jobs','updated','TEXT')
ensureColumn('print_jobs','dedupe_key','TEXT')
ensureColumn('orders','discount_cents','INTEGER DEFAULT 0')
ensureColumn('orders','discount_note',"TEXT DEFAULT ''")
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS print_jobs_dedupe ON print_jobs(dedupe_key) WHERE dedupe_key IS NOT NULL;`)
db.exec(`CREATE TABLE IF NOT EXISTS tax_settings(id INTEGER PRIMARY KEY CHECK(id=1),trn TEXT NOT NULL,address TEXT NOT NULL);
INSERT OR IGNORE INTO tax_settings VALUES(1,'','');
CREATE TABLE IF NOT EXISTS invoice_tax(order_id INTEGER PRIMARY KEY,trn TEXT,address TEXT,vat INTEGER,net INTEGER,gross INTEGER,discount_cents INTEGER DEFAULT 0);`)
ensureColumn('invoice_tax','discount_cents','INTEGER DEFAULT 0')
const taxSettings=()=>sql('SELECT trn,address FROM tax_settings WHERE id=1').get()
function taxBreakdown(gross){const vat=Math.round(gross/21);return {vat,net:gross-vat,gross}}
const backupDir=process.env.KOT_BACKUPS || join(root,'backups');
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,created TEXT,detail TEXT);`);
const roles=['admin','waiter','kitchen','cashier'];
const digest=x=>createHash('sha256').update(x).digest('hex');
function passwordHash(p){must(typeof p==='string' && p.length>=12 && p.length<=128,'Password must be 12–128 characters');const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(p,salt,64).toString('hex')}
function verify(p,h){if(typeof p!=='string'||p.length>128)return false;const [salt,key]=h.split(':');return timingSafeEqual(scryptSync(p,salt,64),Buffer.from(key,'hex'))}
function userFor(req){const token=(req.headers.cookie||'').match(/(?:^|;\s*)kot_session=([a-f0-9]{64})/)?.[1];return token?sql('SELECT u.id,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1').get(digest(token),Date.now()):null}
function backup(){mkdirSync(backupDir,{recursive:true,mode:0o700});const name='kot-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(3).toString('hex')+'.sqlite';db.exec("VACUUM INTO '"+join(backupDir,name).replaceAll("'","''")+"'");return name}
const billingEnabled=process.env.KOT_BILLING==='1';
const demoMode=process.env.KOT_DEMO==='1';
const printingEnabled=!demoMode && process.env.KOT_PRINTING==='1';
const attempts=new Map();
function report(){const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());return {day,orders:sql('SELECT COUNT(*) n FROM orders WHERE paid IS NULL').get().n,tickets:sql("SELECT COUNT(*) n FROM tickets WHERE date(created,'+4 hours')=?").get(day).n,voids:sql("SELECT COUNT(*) n FROM tickets WHERE kind='VOID' AND date(created,'+4 hours')=?").get(day).n,sales:sql("SELECT COALESCE(SUM(i.gross),0) n FROM invoice_tax i JOIN orders o ON o.id=i.order_id WHERE date(o.paid_at,'+4 hours')=?").get(day).n,popular:sql("SELECT l.name,SUM(CASE WHEN l.void_of IS NULL THEN l.qty ELSE -l.qty END) qty FROM lines l JOIN tickets t ON t.id=l.ticket_id WHERE date(t.created,'+4 hours')=? GROUP BY l.name HAVING qty>0 ORDER BY qty DESC LIMIT 10").all(day)}}
const stationNames = ['Main', 'Tandoor', 'Chinese']
transaction(() => {
  if (!sql("SELECT key FROM config WHERE key='setup'").get()) {
    for(let i=1;i<=20;i++) sql('INSERT INTO dining_tables(id,name,floor) VALUES(?,?,?)').run(i,'Table '+String(i).padStart(2,'0'),'Ground floor')
    for(const [i,name] of [...stationNames,'Cashier','First floor'].entries()) sql('INSERT INTO printers VALUES(?,?,?,?,?,?)').run(i+1,name+' printer',name,'wifi','',9100)
    for (const name of stationNames) sql('INSERT OR IGNORE INTO stations(name) VALUES(?)').run(name)
    sql("INSERT INTO config VALUES('setup')").run()
  }
  for (const name of []) sql('INSERT OR IGNORE INTO stations(name) VALUES(?)').run(name)
  if (sql('SELECT count(*) AS n FROM menu').get().n) return
  let category, station
  for (const rawRow of readFileSync(join(root, 'menu.txt'), 'utf8').trim().split(/\r?\n/)) {
    const row = rawRow.trim()
    if (!row) continue
    if (row.startsWith('#')) {
      [category, station] = row.slice(1).split('|').map(s => s.trim())
      continue
    }
    const [name, price, override] = row.split('|').map(s => s.trim())
    sql('INSERT INTO menu(name,category,station,cents,active) VALUES(?,?,?,?,?)')
      .run(name, category, override || station, price ? Number(price) * 100 : null, price ? 1 : 0)
  }
})
const linesFor = sql('SELECT * FROM lines WHERE ticket_id=? ORDER BY id')
function state(user) {
  return {
    user, demoMode, billingEnabled, printingEnabled, report: ['admin','cashier'].includes(user.role)?report():null, staff: user.role==='admin'?sql('SELECT id,username,role,active FROM users').all():[], audit: user.role==='admin'?sql('SELECT * FROM audit ORDER BY id DESC LIMIT 100').all():[], backups: user.role==='admin' ? (()=>{try{return readdirSync(backupDir).filter(x=>x.endsWith('.sqlite')).sort().reverse()}catch{return []}})():[], tax: taxSettings(), invoices: sql('SELECT * FROM invoice_tax').all(),
    tables: sql('SELECT * FROM dining_tables ORDER BY id').all(),
    printers: user.role==='admin'?sql('SELECT * FROM printers ORDER BY id').all():[],
    jobs: user.role==='admin'?sql('SELECT * FROM print_jobs ORDER BY id DESC LIMIT 100').all():[],
    menu: sql('SELECT * FROM menu ORDER BY id').all(),
    stations: sql('SELECT * FROM stations ORDER BY rowid').all(),
    orders: sql('SELECT * FROM orders ORDER BY id DESC').all(),
    tickets: sql('SELECT * FROM tickets ORDER BY id DESC').all()
      .map(ticket => ({...ticket, lines: linesFor.all(ticket.id)}))
  }
}
function ticket(order, station, kind) {
  return sql('INSERT INTO tickets(order_id,station,kind,created) VALUES(?,?,?,?)')
    .run(order, station, kind, now()).lastInsertRowid
}
function mutate(body,user) {
  const { action } = body; const key = typeof body.key==='string'?user.id+':'+body.key:body.key;
  const allowed={waiter:['send'],kitchen:['ready'],cashier:['pay','discount','void','retryPrint']}; must(user.role==='admin'||allowed[user.role]?.includes(action),'Permission denied');
  if(['pay','taxSave','discount'].includes(action))must(billingEnabled,'Billing is on hold');
  if(['testPrint','retryPrint'].includes(action))must(printingEnabled||demoMode,'Physical printing is on hold');
  must(typeof key === 'string' && key.length > 10 && key.length < 100, 'Invalid submission ID')
  const previous = sql('SELECT result FROM requests WHERE id=?').get(key)
  if (previous) return JSON.parse(previous.result)
  const beforeTicket=sql("SELECT COALESCE(MAX(id),0) n FROM tickets").get().n
  let result = {}
  const order = Number.isInteger(body.order) ? sql('SELECT * FROM orders WHERE id=?').get(body.order) : undefined
  switch (action) {
    case 'staffSave': {const username=String(body.username||'').trim().toLowerCase();must(/^[a-z0-9_.-]{3,40}$/.test(username)&&roles.includes(body.role),'Invalid staff details');sql('INSERT INTO users(username,hash,role) VALUES(?,?,?)').run(username,passwordHash(body.password),body.role);break}
    case 'staffDisable': {must(body.id!==user.id,'Cannot disable your own account');sql('UPDATE users SET active=0 WHERE id=?').run(body.id);sql('DELETE FROM sessions WHERE user_id=?').run(body.id);break}
    case 'staffPassword': {must(sql('SELECT id FROM users WHERE id=?').get(body.id),'Unknown user');sql('UPDATE users SET hash=? WHERE id=?').run(passwordHash(body.password),body.id);sql('DELETE FROM sessions WHERE user_id=?').run(body.id);break}
    case 'send': {
      must(Array.isArray(body.items) && body.items.length && body.items.length <= 100, 'Add items before sending')
      let orderId = order?.id
      if (body.order != null) must(order && !order.paid, 'This order is closed')
      if (!orderId) {
        const table = body.table ?? null
        must(table === null || Number.isInteger(table) && sql('SELECT id FROM dining_tables WHERE id=? AND active=1').get(table), 'Invalid table')
        if (table !== null) orderId = sql('SELECT id FROM orders WHERE table_no=? AND paid IS NULL').get(table)?.id
        orderId ||= sql('INSERT INTO orders(table_no) VALUES(?)').run(table).lastInsertRowid
      }
      const kind = sql('SELECT id FROM tickets WHERE order_id=? LIMIT 1').get(orderId) ? 'ADD' : 'NEW'
      const destinations = new Map()
      for (const item of body.items) {
        const menu = sql('SELECT * FROM menu WHERE id=?').get(item.id)
        must(menu?.active && menu.cents !== null, 'An item is unavailable')
        must(Number.isInteger(item.qty) && item.qty > 0 && item.qty <= 99, 'Invalid quantity')
        must(typeof item.note === 'string' && item.note.length <= 200, 'Invalid note')
        if (!destinations.has(menu.station)) destinations.set(menu.station, ticket(orderId, menu.station, kind))
        sql('INSERT INTO lines(ticket_id,name,cents,qty,note) VALUES(?,?,?,?,?)')
          .run(destinations.get(menu.station), menu.name, menu.cents, item.qty, item.note)
      }
      result = { order: orderId }
      break
    }
    case 'void': {
      must(order && !order.paid, 'This order is closed')
      const item = sql('SELECT l.*,t.station FROM lines l JOIN tickets t ON t.id=l.ticket_id WHERE l.id=? AND t.order_id=? AND l.void_of IS NULL').get(body.line, order.id)
      must(item, 'Item not found')
      const used = sql('SELECT COALESCE(SUM(qty),0) AS qty FROM lines WHERE void_of=?').get(item.id).qty
      must(used < item.qty, 'This item is already voided')
      sql('INSERT INTO lines(ticket_id,name,cents,qty,note,void_of) VALUES(?,?,?,?,?,?)')
        .run(ticket(order.id, item.station, 'VOID'), item.name, item.cents, 1, item.note, item.id)
      break
    }
    case 'ready':
      must(sql('UPDATE tickets SET ready=1 WHERE id=?').run(body.ticket).changes, 'Ticket not found')
      break
    case 'taxSave': {
      const trn=String(body.trn||'').trim(),address=String(body.address||'').trim();
      must(!trn || /^\d{15}$/.test(trn),'TRN must contain 15 digits');
      must(address.length<=250 && (!trn || address),'Enter registered business address');
      sql('UPDATE tax_settings SET trn=?,address=? WHERE id=1').run(trn,address);break
    }
    case 'discount': {
      must(order && !order.paid, 'This order is closed')
      const subtotal = sql('SELECT COALESCE(SUM(l.qty*l.cents*CASE WHEN l.void_of IS NULL THEN 1 ELSE -1 END),0) AS total FROM lines l JOIN tickets t ON t.id=l.ticket_id WHERE t.order_id=?').get(order.id).total
      const cents = body.cents
      const note = String(body.note || '').trim()
      must(Number.isInteger(cents) && cents >= 0 && cents <= subtotal, 'Discount must be between 0 and the order subtotal')
      must(note.length <= 120, 'Discount reason is too long')
      sql('UPDATE orders SET discount_cents=?,discount_note=? WHERE id=?').run(cents, note, order.id)
      result = { discount_cents: cents, discount_note: note, total: Math.max(0, subtotal - cents) }
      break
    }
    case 'pay': {
      must(order && !order.paid && ['Cash', 'Card'].includes(body.method), 'Invalid payment or closed order')
      const subtotal = sql('SELECT COALESCE(SUM(l.qty*l.cents*CASE WHEN l.void_of IS NULL THEN 1 ELSE -1 END),0) AS total FROM lines l JOIN tickets t ON t.id=l.ticket_id WHERE t.order_id=?').get(order.id).total
      const discount = Math.min(subtotal, Math.max(0, order.discount_cents || 0))
      const balance = Math.max(0, subtotal - discount)
      must(balance === body.expectedTotal, 'Order total changed. Review it and try again.')
      const tax=taxSettings(), amounts=taxBreakdown(balance);
      sql('INSERT INTO invoice_tax(order_id,trn,address,vat,net,gross,discount_cents) VALUES(?,?,?,?,?,?,?)').run(order.id,tax.trn,tax.address,tax.trn?amounts.vat:0,tax.trn?amounts.net:balance,balance,discount);
      sql('UPDATE orders SET paid=?,paid_at=? WHERE id=?').run(body.method, now(), order.id)
      break
    }
    case 'menu': {
      const { name, category, station, cents, active } = body
      must(typeof name === 'string' && name.trim().length && name.length <= 100, 'Enter an item name')
      must(typeof category === 'string' && category.trim().length && category.length <= 60, 'Enter a category')
      must(sql('SELECT name FROM stations WHERE name=?').get(station), 'Select a kitchen section')
      must(cents === null || Number.isInteger(cents) && cents >= 0 && cents <= 1000000, 'Invalid price')
      must(!active || cents !== null, 'Set a price before enabling this item')
      const values = [name.trim(), category.trim(), station, cents, active ? 1 : 0]
      if (body.id) sql('UPDATE menu SET name=?,category=?,station=?,cents=?,active=? WHERE id=?').run(...values, body.id)
      else sql('INSERT INTO menu(name,category,station,cents,active) VALUES(?,?,?,?,?)').run(...values)
      break
    }
    case 'tableSave': {
      const name=String(body.name||'').trim(), floor=String(body.floor||'').trim()
      must(name && floor && name.length<=60 && floor.length<=60,'Enter table and floor names')
      must(!sql('SELECT id FROM dining_tables WHERE name=? AND floor=? AND active=1 AND id!=?').get(name,floor,body.id||0),'Duplicate table')
      if(body.id) sql('UPDATE dining_tables SET name=?,floor=?,active=1 WHERE id=?').run(name,floor,body.id)
      else sql('INSERT INTO dining_tables(name,floor) VALUES(?,?)').run(name,floor)
      break
    }
    case 'tableRemove':
      must(!sql('SELECT id FROM orders WHERE table_no=? AND paid IS NULL').get(body.id),'Close the table order first')
      sql('UPDATE dining_tables SET active=0 WHERE id=?').run(body.id); break
    case 'printerSave': {
      const name=String(body.name||'').trim(), section=String(body.section||'').trim(), host=String(body.host||'').trim()
      must(name && section && name.length<=80 && section.length<=80,'Invalid printer or section')
      must(['wifi','lan'].includes(body.connection) && (!host || isIP(host)===4) && Number.isInteger(body.port) && body.port>0 && body.port<=65535,'Enter a valid IPv4 address and port')
      if(body.id){
        const old=sql('SELECT * FROM printers WHERE id=?').get(body.id)
        must(old,'Printer not found')
        if(old.id<=3 && old.section!==section){
          must(!sql('SELECT name FROM stations WHERE name=?').get(section),'Section already exists')
          sql('UPDATE stations SET name=? WHERE name=?').run(section,old.section)
          sql('UPDATE menu SET station=? WHERE station=?').run(section,old.section)
          sql('UPDATE tickets SET station=? WHERE station=?').run(section,old.section)
        }
        sql('UPDATE printers SET name=?,section=?,connection=?,host=?,port=? WHERE id=?').run(name,section,body.connection,host,body.port,old.id)
      } else {
        result = { id: sql('INSERT INTO printers(name,section,connection,host,port) VALUES(?,?,?,?,?)').run(name,section,body.connection,host,body.port).lastInsertRowid }
      }
      break
    }
    case 'printerRemove':
      must(sql('SELECT id FROM printers WHERE id=?').get(body.id),'Printer not found')
      sql('DELETE FROM printers WHERE id=?').run(body.id); break
    case 'testPrint': {
      const printer=sql('SELECT * FROM printers WHERE id=?').get(body.id)
      must(printer && (demoMode||printer.host),'Configure printer IP first'); queue(printer.id,'KITCHENFLOW\nTEST PRINT\n'+printer.name+'\n'); break
    }
    case 'retryPrint': {
      const job=sql('SELECT * FROM print_jobs WHERE id=?').get(body.id)
      must(job && ['failed','unconfigured','uncertain','sent','virtual'].includes(job.status),'Job is not eligible')
      must(!sql("SELECT id FROM print_jobs WHERE retry_of=? AND status IN ('pending','sending')").get(job.id),'A retry for this job is already queued')
      const label = ['sent','virtual'].includes(job.status) ? 'REPRINT' : 'RETRY'
      queue(job.printer_id,label+' OF JOB #'+job.id+'\n'+job.content,{retryOf:job.id}); break
    }
    case 'printer':
      must(sql('SELECT name FROM stations WHERE name=?').get(body.station) && typeof body.printer === 'string' && body.printer.length <= 150, 'Invalid printer assignment')
      sql('UPDATE stations SET printer=? WHERE name=?').run(body.printer.trim(), body.station)
      break
    default: throw Error('Unknown action')
  }
  if(action==='send' || action==='void') {
    const oid=result.order||order.id
    for(const t of sql('SELECT * FROM tickets WHERE order_id=? AND id>?').all(oid,beforeTicket)) {
      const printer=sql('SELECT * FROM printers WHERE section=? ORDER BY id LIMIT 1').get(t.station)
      if(printer) queue(printer.id,'KITCHENFLOW\nKOT #'+t.id+' '+t.kind+'\n'+orderLabel(oid)+'\n'+t.station+'\n'+linesFor.all(t.id).map(l=>l.qty+' x '+l.name+(l.note?'\n  '+l.note:'')).join('\n')+'\n',{dedupeKey:'ticket:'+t.id})
    }
  }
  if(action==='pay') {
    const rows=sql('SELECT l.name,l.cents,SUM(CASE WHEN l.void_of IS NULL THEN l.qty ELSE -l.qty END) qty FROM lines l JOIN tickets t ON t.id=l.ticket_id WHERE t.order_id=? GROUP BY l.name,l.cents HAVING qty>0').all(order.id)
    const inv=sql('SELECT * FROM invoice_tax WHERE order_id=?').get(order.id);
    const disc=inv.discount_cents||0
    const subtotal=inv.gross+disc
    const note=(order.discount_note||'').trim()
    queue(4,'KITCHENFLOW\n'+(inv.trn?'TAX INVOICE':'RECEIPT')+' #'+order.id+'\n'+inv.address+(inv.trn?'\nTRN: '+inv.trn:'')+'\n'+now()+'\n'+orderLabel(order.id)+'\n'+rows.map(l=>l.qty+' x '+l.name+' AED '+(l.qty*l.cents/100).toFixed(2)).join('\n')+(disc>0?'\nSubtotal AED '+(subtotal/100).toFixed(2)+'\nDiscount'+(note?' ('+note+')':'')+' -AED '+(disc/100).toFixed(2):'')+(inv.trn?'\nBefore VAT AED '+(inv.net/100).toFixed(2)+'\nVAT 5% AED '+(inv.vat/100).toFixed(2):'')+'\nTOTAL AED '+(inv.gross/100).toFixed(2)+'\nRecorded payment: '+body.method+' (not gateway-charged)\n',{dedupeKey:'bill:'+order.id})
  }
  sql('INSERT INTO audit(actor,action,created,detail) VALUES(?,?,?,?)').run(user.username,action,now(),JSON.stringify({order:result.order||body.order,id:body.id,ticket:body.ticket,line:body.line}));
  sql('INSERT INTO requests VALUES(?,?)').run(key, JSON.stringify(result))
  return result
}
function orderLabel(id){const o=sql('SELECT * FROM orders WHERE id=?').get(id);return o.table_no ? (sql('SELECT name FROM dining_tables WHERE id=?').get(o.table_no)?.name||'Table '+o.table_no) : 'TA-'+id}
function queue(id,content,{retryOf=null,dedupeKey=null}={}){const p=sql('SELECT * FROM printers WHERE id=?').get(id);const ts=now();const st=demoMode?'virtual':p?.host?'pending':'unconfigured';sql('INSERT OR IGNORE INTO print_jobs(printer_id,content,status,error,attempts,retry_of,created,updated,dedupe_key) VALUES(?,?,?,?,?,?,?,?,?)').run(id,content,st,'',0,retryOf,ts,ts,dedupeKey)}
db.exec("UPDATE print_jobs SET status='uncertain',updated='"+now()+"' WHERE status='sending'")
let printing=false
async function dispatch(){
 if(!printingEnabled||printing)return; printing=true
 try {const job=sql("SELECT * FROM print_jobs WHERE status='pending' ORDER BY id LIMIT 1").get();if(!job)return
 const p=sql('SELECT * FROM printers WHERE id=?').get(job.printer_id);if(!p?.host){sql("UPDATE print_jobs SET status='unconfigured',updated=? WHERE id=?").run(now(),job.id);return}
 sql("UPDATE print_jobs SET status='sending',attempts=COALESCE(attempts,0)+1,updated=? WHERE id=?").run(now(),job.id)
 try {await transmit(p,encodeTicket(job.content));sql("UPDATE print_jobs SET status='sent',error='',updated=? WHERE id=?").run(now(),job.id)}catch(e){sql('UPDATE print_jobs SET status=?,error=?,updated=? WHERE id=?').run(e.connected?'uncertain':'failed',e.message,now(),job.id)}
 }finally{printing=false}
}
setInterval(dispatch,1000).unref()
const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] }
export async function handleRequest(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname
  function send(status, data, type = 'application/json') {
    res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options':'DENY', 'Referrer-Policy':'no-referrer', 'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; frame-ancestors 'none'" })
    res.end(type === 'application/json' ? JSON.stringify(data) : data)
  }
  try {
    if (req.method === 'GET' && assets[path]) {
      const [file, type] = assets[path]
      return send(200, readFileSync(join(root, file)), type)
    }
    if(path==='/health'&&req.method==='GET')return send(200,{ok:true});
    if(path==='/api/session'&&req.method==='GET')return send(200,{user:userFor(req),setup:!sql('SELECT id FROM users LIMIT 1').get()});
    if (path === '/api/state' && req.method === 'GET') {const user=userFor(req);return user?send(200,state(user)):send(401,{error:'Sign in required'})}
    if(path==='/api/backup'&&req.method==='GET'){const user=userFor(req);if(user?.role!=='admin')return send(403,{error:'Permission denied'});const name=backup();res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+name+'"','Cache-Control':'no-store'});return res.end(readFileSync(join(backupDir,name)))}
    if (['/api/action','/api/login','/api/logout'].includes(path) && req.method === 'POST') {
      must(req.headers['content-type'] === 'application/json', 'Expected JSON')
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        must(size <= 64000, 'Request too large')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if(req.headers.origin){must(new URL(req.headers.origin).host===req.headers.host,'Cross-origin request denied')}
      if(path==='/api/login'){
        const ip=req.socket?.remoteAddress||'test';const a=attempts.get(ip)||{n:0,until:0};if(a.until>Date.now()&&a.n>=8)return send(429,{error:'Too many attempts; wait 5 minutes'});if(a.until<Date.now()){a.n=0;a.until=Date.now()+300000}a.n++;attempts.set(ip,a);
        const username=String(body.username||'').trim().toLowerCase();
        if(!sql('SELECT id FROM users LIMIT 1').get()){must((demoMode&&process.env.KOT_DEMO_SETUP==='1')||req.socket?.remoteAddress===undefined||['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip),'First admin setup must be on server computer');must(/^[a-z0-9_.-]{3,40}$/.test(username),'Invalid username');sql('INSERT INTO users(username,hash,role) VALUES(?,?,?)').run(username,passwordHash(body.password),'admin')}
        const u=sql('SELECT * FROM users WHERE username=? AND active=1').get(username);if(!u||!verify(body.password,u.hash))return send(401,{error:'Invalid credentials'});attempts.delete(ip);const token=randomBytes(32).toString('hex');sql('DELETE FROM sessions WHERE expires<=?').run(Date.now());sql('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),u.id,Date.now()+43200000);res.setHeader('Set-Cookie','kot_session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200'+(process.env.KOT_SECURE_COOKIE==='1'?'; Secure':''));return send(200,{ok:true})
      }
      const user=userFor(req);if(!user)return send(401,{error:'Sign in required'});
      if(path==='/api/logout'){const token=(req.headers.cookie||'').match(/kot_session=([a-f0-9]{64})/)?.[1];if(token)sql('DELETE FROM sessions WHERE token=?').run(digest(token));res.setHeader('Set-Cookie','kot_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');return send(200,{ok:true})}
      return send(200, transaction(() => mutate(body,user)))
    }
    send(404, { error: 'Page not found' })
  } catch (error) {
    send(400, { error: error.message })
  }
}

if(process.env.KOT_DB!==':memory:') {setInterval(()=>{try{backup()}catch(e){console.error('Backup failed:',e.message)}},86400000).unref()}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) createServer(handleRequest).on('error',e=>{console.error(e.code==='EADDRINUSE'?'Port already in use. Try PORT=8082 node server.mjs':e.message);process.exitCode=1}).listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1', function () {
  console.log('KitchenFlow KOT running at port ' + this.address().port)
})
