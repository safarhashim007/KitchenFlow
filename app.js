const $ = id => document.getElementById(id)
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const money = cents => 'AED ' + (cents / 100).toFixed(2)
const taxFor=(gross,id)=>data.invoices?.find(i=>i.order_id===id) || (data.orders?.find(o=>o.id===id)?.paid ? {trn:''} : {...data.tax,vat:Math.round(gross/21),net:gross-Math.round(gross/21)})
const discountFor=(id,subtotal)=>{const inv=data.invoices?.find(i=>i.order_id===id);const o=data.orders?.find(x=>x.id===id);const cents=Math.min(subtotal,Math.max(0,inv?inv.discount_cents||0:o?.discount_cents||0));return {cents,note:o?.discount_note||''}}
const billSummary=(items,id)=>{const subtotal=total(items);const discount=discountFor(id,subtotal);const netTotal=Math.max(0,subtotal-discount.cents);return {subtotal,discount,netTotal}}
const taxLines=(gross,id)=>{const t=taxFor(gross,id);return t.trn?`<div class="bill-line"><span>Before VAT</span><b>${money(t.net)}</b></div><div class="bill-line"><span>VAT included (5%)</span><b>${money(t.vat)}</b></div>`:''}
const discountLines=(summary)=>summary.discount.cents>0?`<div class="bill-line"><span>Subtotal</span><b>${money(summary.subtotal)}</b></div><div class="bill-line discount-line"><span>Discount${summary.discount.note?' · '+esc(summary.discount.note):''}</span><b>−${money(summary.discount.cents)}</b></div>`:''
const time = value => new Date(value).toLocaleTimeString('en-AE', {hour:'2-digit',minute:'2-digit',timeZone:'Asia/Dubai'})
const title = order => order?.table_no ? esc(data?.tables.find(t=>t.id===order.table_no)?.name || 'Table '+order.table_no) : 'TA-' + String(order?.id).padStart(3, '0')
const stationTag = name => `<span class="station-tag">${esc(name)}</span>`
const jobLabels = {pending:'Queued',sending:'Sending',sent:'Sent (socket ack)',virtual:'Virtual (demo)',failed:'Failed',uncertain:'Uncertain · inspect paper',unconfigured:'No printer IP'}
let views = ['Orders','Kitchen','Cashier','Settings']; let historySearch=''; let jobFilter='All';
let data, view = 'Orders', selection, draft = [], category = '', search = '', station = '', editing = null
let busy = false, pendingSend, timer, needsRender = true, refreshVersion = 0
const uuid = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + '-' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
function notify(message) {
  $('notice').textContent = message
  clearTimeout(timer)
  timer = setTimeout(() => { $('notice').textContent = '' }, 5500)
}
async function refresh() {
  const version = ++refreshVersion
  try {
    const response = await fetch('/api/state')
    if(response.status===401){data=null;await loginView();return} if (!response.ok) throw Error()
    const next = await response.json()
    if (version !== refreshVersion) return
    needsRender ||= JSON.stringify(next) !== JSON.stringify(data)
    data = next; document.body.classList.toggle('demo-mode',data.demoMode); views=({admin:['Orders','Kitchen','Cashier','Reports','Settings'],waiter:['Orders'],kitchen:['Kitchen'],cashier:['Cashier','Reports']})[data.user.role];if(!views.includes(view))view=views[0]
    $('connection').textContent = 'Connected'
    $('connection').className = 'online'
    if (needsRender && !['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName)) render()
  } catch {
    if (!data) $('screen').innerHTML = '<p class="empty">Waiting for the restaurant server. Reconnecting automatically…</p>'
    $('connection').textContent = 'Disconnected'
    $('connection').className = ''
  }
}
async function submit(action, fields, key = uuid()) {
  if (busy) return
  busy = true
  render()
  try {
    const response = await fetch('/api/action', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action,key,...fields})})
    const result = await response.json()
    if (!response.ok) {
      if (action === 'send' && response.status===400) pendingSend = null
      throw Error(result.error)
    }
    return result
  } catch (error) {
    notify(error.message || 'Could not reach the server')
  } finally {
    busy = false
    await refresh()
    render()
  }
}
const button = (label, action, value = '', cls = '') => `<button type="button" class="${cls}" data-action="${action}" data-value="${esc(value)}" ${busy ? 'disabled' : ''}>${action === 'view' ? icon(label) : ''}${esc(label)}</button>`
const ticketsFor = id => data.tickets.filter(ticket => ticket.order_id === id)
function itemsFor(id) {
  const rows = ticketsFor(id).flatMap(ticket => ticket.lines.map(line => ({...line, ready:ticket.ready, station:ticket.station})))
  const voids = new Map()
  for (const row of rows) if (row.void_of) voids.set(row.void_of, (voids.get(row.void_of) || 0) + row.qty)
  return rows.filter(row => !row.void_of).reverse().map(row => ({...row, qty:row.qty - (voids.get(row.id) || 0)})).filter(row => row.qty)
}
const total = items => items.reduce((sum,item) => sum + item.qty * item.cents, 0)
function currentOrder() {
  if (!selection) return
  return data.orders.find(order => !order.paid && (selection.id ? order.id === selection.id : selection.table != null && order.table_no === selection.table))
}
function menuGrid() {
  const items = data.menu.filter(item => item.active && (!category || item.category === category) && item.name.toLowerCase().includes(search.toLowerCase()))
  return items.map(item => `<button class="item" data-action="add" data-value="${item.id}" ${busy ? 'disabled' : ''}><div class="item-head"><b>${esc(item.name)}</b>${stationTag(item.station)}</div><span>${money(item.cents)}</span></button>`).join('') || '<p class="muted">No matching items.</p>'
}
let floorFilter = 'All tables'
const icons = {
  Orders: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  Kitchen: 'M2 18h20 M4 15a8 8 0 0 1 16 0Z M12 7V4 M10 4h4',
  Cashier: 'M5 21V3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2z M9 9h6 M9 13h4',
  Settings: 'M3 7h4m4 0h10 M3 17h10m4 0h4 M7 5h4v4H7z M13 15h4v4h-4z',
  bag: 'M5 7h14l2 14H3z M9 9V5a3 3 0 0 1 6 0v4'
}
function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[name]||'M4 19h16 M6 16V9 M12 16V4 M18 16v-5'}"/></svg>`
}
function updateClock() {
  $('clock').textContent = new Intl.DateTimeFormat('en-GB', {
    timeZone:'Asia/Dubai', weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'
  }).format(new Date())
}
updateClock()
setInterval(updateClock, 15000)

function diningRoom(open) {
  const occupied = open.filter(order => order.table_no)
  const takeaway = open.filter(order => !order.table_no)
  const activeTables=data.tables.filter(t=>t.active)
  const filters = {'All tables':activeTables.length, Available:activeTables.length - occupied.length, Occupied:occupied.length, Takeaway:takeaway.length}
  const cards = []
  for (const table of activeTables) {
    const number=table.id
    const order = occupied.find(row => row.table_no === number)
    const status = order ? 'Occupied' : 'Available'
    if (floorFilter !== 'All tables' && floorFilter !== status) continue
    const amount = order ? money(billSummary(itemsFor(order.id), order.id).netTotal) : ''
    cards.push(`<button class="table ${order ? 'occupied' : ''}" data-action="table" data-value="${number}"
      aria-label="Table ${number}, ${status} ${amount}">
      <span class="desk"><b>${esc(table.name)}</b></span>
      <span class="status">${order ? 'Occupied · ' + amount : status}</span><small>${esc(table.floor)}</small>
    </button>`)
  }
  if (floorFilter === 'Takeaway') {
    for (const order of takeaway) {
      cards.push(`<button class="table occupied takeaway-card" data-action="open" data-value="${order.id}">
        ${icon('bag')}<b>${title(order)}</b><span>${money(billSummary(itemsFor(order.id), order.id).netTotal)}</span></button>`)
    }
  }
  return `<div class="heading"><div><h1>${floorFilter === 'Takeaway' ? 'Takeaway' : 'Dining room'}</h1>
    <p>${activeTables.length - occupied.length} tables available · ${takeaway.length} open takeaway${takeaway.length === 1 ? '' : 's'}</p></div>
    ${button('+ New takeaway','takeaway','','primary')}</div>
    <div class="filters floor">${Object.entries(filters).map(([label,count]) =>
      button(label + ' ' + count, 'filter', label, floorFilter === label ? 'selected' : '')).join('')}</div>
    <div class="tables">${cards.join('') || '<p class="empty">No orders in this view.</p>'}</div>`
}
function ordersView() {
  const open = data.orders.filter(order => !order.paid)
  if (!selection) return diningRoom(open)
  const order = currentOrder()
  const sent = order ? itemsFor(order.id) : []
  const categories = [...new Set(data.menu.filter(item => item.active).map(item => item.category))]
  const label = order ? title(order) : selection.table ? title({table_no:selection.table}) : 'New takeaway'
  return `
    <div class="heading compact"><div>${button('← All orders','back')}<h1>${label}</h1></div></div>
    <div class="order-layout"><section class="catalog">
    <div class="tools"><input id="search" type="search" value="${esc(search)}" placeholder="Search menu" aria-label="Search menu">
    <select id="category" aria-label="Menu category">${['',...categories].map(name =>
      `<option value="${esc(name)}" ${category === name ? 'selected' : ''}>${esc(name || 'All categories')}</option>`).join('')}</select></div>
    <div class="menu-grid" id="menu-grid">${menuGrid()}</div></section>
    <aside id="cart"><h2>Current order</h2><h3>Unsent items · ${draft.reduce((sum, item) => sum + item.qty, 0)}</h3>
    ${draft.map((item,index) => `<div class="line"><b>${esc(item.name)}</b><small>${stationTag(item.station)} · ${money(item.cents * item.qty)}</small><div class="actions">${button('−','minus',index)}<span>${item.qty}</span>${button('+','plus',index)}</div><input maxlength="200" ${pendingSend ? 'disabled' : ''} data-note="${index}" value="${esc(item.note)}" placeholder="Preparation note" aria-label="Preparation note for ${esc(item.name)}"></div>`).join('') || '<p class="muted">Tap a menu item to add it.</p>'}
    ${draft.length ? button('Send to kitchen · ' + money(total(draft)), 'send','','primary wide') : ''}
    <h3>Sent items</h3>
    ${sent.map(item => `<div class="line"><b>${item.qty} × ${esc(item.name)}</b><small>${stationTag(item.station)} · ${item.ready ? 'Ready' : 'Sent'} · ${money(item.cents * item.qty)}</small>${data.user.role==='admin'?button('Void one','void',item.id):''}</div>`).join('') || '<p class="muted">No items sent yet.</p>'}
    ${order ? `<div class="total"><span>Sent total</span><b>${money(billSummary(sent,order.id).netTotal)}</b></div>` : ''}</aside></div>
    <a class="jump" href="#cart">View order · ${money((order ? billSummary(sent,order.id).netTotal : 0) + total(draft))}</a>`
}
function kitchenView() {
  const tickets = data.tickets.filter(ticket => !station || ticket.station === station).sort((a,b) => a.ready - b.ready)
  return `<div class="heading"><div><h1>Kitchen</h1><p>Station tickets and print previews.</p></div></div>
    <div class="filters">${['',...data.stations.map(item => item.name)].map(name => button(name || 'All stations','station',name,station === name ? 'selected' : '')).join('')}</div>
    <div class="ticket-grid">${tickets.map(ticket => {
      const order = data.orders.find(item => item.id === ticket.order_id)
      const printer = data.stations.find(item => item.name === ticket.station)?.printer
      return `<article class="${ticket.ready ? 'done' : ticket.kind === 'VOID' ? 'cancelled' : 'pending'}"><div class="ticket-top"><span class="pill ${ticket.kind === 'VOID' ? 'void' : ''}">${ticket.kind}</span><small>KOT #${ticket.id} · ${time(ticket.created)}</small></div>
      <h2>${title(order)}</h2><p>${esc(ticket.station)} · ${ticket.ready ? 'Ready / acknowledged' : 'Pending'}</p>
      ${ticket.lines.map(item => `<div class="line"><b>${item.qty} × ${esc(item.name)}</b>${item.note ? '<small>' + esc(item.note) + '</small>' : ''}</div>`).join('')}
      <p class="muted">${printer ? 'Assigned: ' + esc(printer) + ' · Manual print preview' : 'Printer not configured'}</p>
      <div class="actions">${button('Preview KOT','kot',ticket.id)}${ticket.ready ? '' : button(ticket.kind === 'VOID' ? 'Acknowledge' : 'Mark ready','ready',ticket.id,'primary')}</div></article>`
    }).join('') || '<p class="muted">Tickets will appear here when an order is sent.</p>'}</div>`
}
function cashierView() {
  return `<div class="heading"><div><h1>Cashier</h1><p>Review active orders, apply discounts, and record confirmed payments.</p><input id="history-search" class="heading-search" placeholder="Search order or table" aria-label="Search order or table" value="${esc(historySearch)}"></div></div>
    <p class="payment-note"><strong>Payment recording only:</strong> Recording Cash or Card logs a payment you already accepted on your till or card terminal. KitchenFlow does not charge cards through a payment gateway.</p>
    <div class="ticket-grid">${[...data.orders].filter(o=>!historySearch||String(o.id).includes(historySearch)||title(o).toLowerCase().includes(historySearch.toLowerCase())).sort((a,b) => Number(!!a.paid)-Number(!!b.paid)).map(order => {
      const items = itemsFor(order.id)
      const summary = billSummary(items, order.id)
      return `<article class="${order.paid ? 'done' : 'pending'}"><div class="ticket-top"><span class="pill">${order.paid ? 'Recorded · ' + order.paid : 'Open'}</span><small>Order #${order.id}</small></div><h2>${title(order)}</h2>
        ${items.map(item => `<div class="bill-line"><span>${item.qty} × ${esc(item.name)}</span><b>${money(item.qty * item.cents)}</b></div>`).join('') || '<p class="muted">No active items.</p>'}
        ${discountLines(summary)}${taxLines(summary.netTotal,order.id)}<div class="total"><span>${order.paid ? 'Total paid' : 'Total due'}</span><b>${money(summary.netTotal)}</b></div>
        ${!order.paid && data.billingEnabled ? `<form class="discount-form" data-discount="${order.id}"><label>Discount (AED)<input name="amount" type="number" min="0" max="${(summary.subtotal/100).toFixed(2)}" step=".01" value="${summary.discount.cents ? (summary.discount.cents/100).toFixed(2) : ''}"></label><label>Reason<input name="note" maxlength="120" placeholder="Optional note" value="${esc(summary.discount.note)}"></label><button>Apply</button></form>` : ''}
        <div class="actions">
        ${order.paid ? button('Receipt','bill',order.id) : button('Bill preview','bill',order.id) + (data.billingEnabled?button('Record Cash','payCash',order.id,'primary') + button('Record Card','payCard',order.id,'primary'):'<span class="muted">Billing on hold</span>')}</div></article>`
    }).join('') || '<p class="muted">No orders to bill yet.</p>'}</div>`
}
function printQueueSection() {
  const counts = {pending:0,sending:0,sent:0,virtual:0,failed:0,uncertain:0,unconfigured:0}
  for (const j of data.jobs) counts[j.status] = (counts[j.status] || 0) + 1
  const attention = counts.failed + counts.uncertain + counts.unconfigured
  const tabs = [['All',data.jobs.length],['Needs attention',attention],['Queued',counts.pending+counts.sending],['Sent',counts.sent],['Virtual',counts.virtual]]
  const visible = data.jobs.filter(j => {
    if (jobFilter === 'Needs attention') return ['failed','uncertain','unconfigured'].includes(j.status)
    if (jobFilter === 'Queued') return ['pending','sending'].includes(j.status)
    if (jobFilter === 'Sent') return j.status === 'sent'
    if (jobFilter === 'Virtual') return j.status === 'virtual'
    return true
  })
  const activeRetries = new Set(data.jobs.filter(j => j.retry_of && ['pending','sending'].includes(j.status)).map(j => j.retry_of))
  return `<section><h2>Print queue</h2><p class="muted">Sent means handed to the network socket, not confirmed on paper. Always check the physical printer before reprinting. Duplicate ticket keys are blocked automatically.</p>
    <div class="filters">${tabs.map(([label,n])=>button(label+' '+n,'jobFilter',label,jobFilter===label?'selected':'')).join('')}</div>
    ${visible.map(j=>{
      const printerName = data.printers.find(p=>p.id===j.printer_id)?.name || 'Removed printer'
      const canRetry = (data.printingEnabled||data.demoMode) && ['failed','unconfigured','uncertain','sent','virtual'].includes(j.status)
      const retrying = activeRetries.has(j.id)
      const isReprint = ['sent','virtual'].includes(j.status)
      return `<div class="bill-line"><span><span class="job-pill status-${esc(j.status)}">${esc(jobLabels[j.status]||j.status)}</span> <b>#${j.id} · ${esc(printerName)}</b> <small class="badge-sub">${j.attempts ? 'Attempts: '+j.attempts+' · ' : ''}${j.retry_of ? 'Retry/reprint of #'+j.retry_of+' · ' : ''}${j.created ? time(j.created) : ''}</small>${j.error ? '<small class="job-error">'+esc(j.error)+'</small>' : ''}<details><summary>Ticket text</summary><pre class="ticket-text">${esc(j.content)}</pre></details></span>${canRetry?`<div class="actions">${retrying?`<button type="button" disabled>Retry queued</button>`:button(isReprint?'Reprint':'Retry','retryPrint',j.id)}</div>`:''}</div>`
    }).join('')||'<p class="muted">No print jobs match this filter.</p>'}</section>`
}
function settingsView() {
  const item = data.menu.find(item => item.id === editing)
  return `<div class="heading"><div><h1>Settings</h1><p>Manage staff, routing, printers, tables, and the menu.</p></div></div>
    ${adminPanel()}<section><h2>Station routing</h2><p class="muted">Each active menu item routes automatically to its station printer when an order is sent or voided.</p><div class="routing-grid">${data.stations.map(st=>{
      const printer = data.printers.find(p=>p.section===st.name)
      const count = data.menu.filter(m=>m.active && m.station===st.name).length
      return `<div class="settings-card"><h3>${esc(st.name)}</h3><p>${count} active menu item${count===1?'':'s'}</p><small>${printer ? esc(printer.name)+' · '+(printer.host ? esc(printer.host)+':'+printer.port : 'No IP configured') : 'No printer assigned'}</small></div>`
    }).join('')}</div></section>
    <section><h2>UAE VAT · 5% inclusive</h2><p class="muted">Enter the verified TRN and registered address to enable VAT invoices. Menu prices remain unchanged.</p><form id="tax-form" class="form-grid"><label>TRN<input name="trn" pattern="[0-9]{15}" value="${esc(data.tax.trn)}"></label><label>Registered address<input name="address" value="${esc(data.tax.address)}"></label><button class="primary" ${data.billingEnabled?'':'disabled'}>Save tax settings</button></form></section>
    <section><h2>Printer configuration · ${data.printers.length} device${data.printers.length===1?'':'s'}</h2><p class="muted">Leave IP blank until installation. First-floor routing is not assigned automatically.</p><form data-device="new" class="form-grid"><label>Printer name<input name="name" required maxlength="80" placeholder="Bar printer"></label><label>Section name<input name="section" required maxlength="80" placeholder="Bar"></label><label>Connection<select name="connection"><option value="wifi">Wi-Fi</option><option value="lan">Ethernet</option></select></label><label>IP address<input name="host" placeholder="192.168.1.100"></label><label>Port<input name="port" type="number" min="1" max="65535" value="9100"></label><button class="primary">Add printer</button></form><div class="ticket-grid settings-grid">${data.printers.map(p=>`<form class="settings-card" data-device="${p.id}"><h3>Printer ${p.id}</h3><label>Printer name<input name="name" required maxlength="80" value="${esc(p.name)}"></label><label>Section name<input name="section" required maxlength="80" value="${esc(p.section)}"></label><label>Connection<select name="connection"><option value="wifi" ${p.connection==='wifi'?'selected':''}>Wi-Fi</option><option value="lan" ${p.connection==='lan'?'selected':''}>Ethernet</option></select></label><label>IP address<input name="host" placeholder="192.168.1.100" value="${esc(p.host)}"></label><label>Port<input name="port" type="number" min="1" max="65535" value="${p.port}"></label><div class="actions"><button class="primary">Save settings</button>${(data.printingEnabled||data.demoMode)?button('Test print','testPrint',p.id):''}${button('Remove','printerRemove',p.id)}</div>${(data.printingEnabled||data.demoMode)?'':'<small>Physical printing on hold</small>'}</form>`).join('')||'<p class="muted">No printers configured yet.</p>'}</div></section>
    ${printQueueSection()}
    <section><h2>Tables and floors</h2><form data-table="new" class="form-grid"><label>Table name<input name="name" required placeholder="Table 21"></label><label>Floor<input name="floor" required placeholder="First floor"></label><button class="primary">Add table</button></form><div class="ticket-grid settings-grid">${data.tables.filter(t=>t.active).map(t=>`<form class="settings-card" data-table="${t.id}"><label>Table name<input name="name" required value="${esc(t.name)}"></label><label>Floor<input name="floor" required value="${esc(t.floor)}"></label><div class="actions"><button>Save</button>${button('Remove','tableRemove',t.id)}</div></form>`).join('')}</div></section>
    <section><h2>${item ? 'Edit menu item' : 'Add menu item'}</h2><form id="menu-form" class="form-grid">
    <label>Name<input name="name" required maxlength="100" value="${esc(item?.name)}"></label>
    <label>Category<input name="category" required maxlength="60" value="${esc(item?.category)}"></label>
    <label>Station<select name="station">${data.stations.map(st => `<option ${st.name === item?.station ? 'selected' : ''}>${esc(st.name)}</option>`).join('')}</select></label>
    <label>Price (AED)<input name="price" type="number" min="0" max="10000" step=".01" value="${item?.cents == null ? '' : item.cents/100}"></label>
    <label class="check"><input type="checkbox" name="active" ${item ? (item.active ? 'checked' : '') : 'checked'}> Available</label><button class="primary">${item ? 'Save changes' : 'Add item'}</button>
    </form>${item ? `<div class="edit-cancel">${button('Cancel editing','edit','')}</div>` : ''}</section>
    <section><h2>Menu <small>${data.menu.length} entries</small></h2><div class="menu-list">${data.menu.map(item => `<div class="bill-line"><span><b>${esc(item.name)}</b> <small>${stationTag(item.station)} · ${esc(item.category)} · ${item.cents === null ? 'Price pending' : money(item.cents)}${item.active ? '' : ' · Unavailable'}</small></span>${button('Edit','edit',item.id)}</div>`).join('')}</div></section>`
}
function render() {
  $('nav').innerHTML = views.map(name => button(name,'view',name,view === name ? 'selected' : '')).join('')+(data?button('Sign out','logout'):'')
  if (!data) return
  const scroll = document.querySelector('aside')?.scrollTop || 0
  needsRender = false
  $('screen').innerHTML = ({Orders:ordersView, Kitchen:kitchenView, Cashier:cashierView, Settings:settingsView, Reports:reportsView}[view])()
  const panel = document.querySelector('aside')
  if (panel) panel.scrollTop = scroll
}
function preview(heading, context, items, billing = false, meta = '', orderId = null) {
  const summary = billing ? billSummary(items, orderId) : null
  const tax = billing ? taxFor(summary.netTotal, orderId) : null
  $('paper').innerHTML = `${billing ? '<img width="54" height="54" alt="" src="' + document.querySelector('.mark').src + '">' : ''}<h2>KitchenFlow Restaurant</h2><h3>${esc(heading)}</h3>${billing && tax.trn ? '<p>'+esc(tax.address)+'<br>TRN: '+esc(tax.trn)+'</p>':''}<p>${esc(context)}</p>
    ${items.map(item => `<div class="bill-line"><span>${item.qty} × ${esc(item.name)}${item.note && !billing ? '<small>' + esc(item.note) + '</small>' : ''}</span>${billing ? '<b>' + money(item.qty * item.cents) + '</b>' : ''}</div>`).join('')}
    ${billing ? `${discountLines(summary)}${taxLines(summary.netTotal,orderId)}<div class="total"><span>Total</span><b>${money(summary.netTotal)}</b></div>` : ''}<p>${esc(meta)}</p>`
  $('preview').showModal()
}
$('print').onclick = () => data?.printingEnabled ? window.print() : notify('Physical printing is on hold')
$('dismiss').onclick = () => $('preview').close()
document.addEventListener('input', event => {
  const input = event.target
  if (input.id === 'category') {
    category = input.value
    $('menu-grid').innerHTML = menuGrid()
  }
  if (input.id === 'search') {
    search = input.value
    $('menu-grid').innerHTML = menuGrid()
  }
  if (input.dataset.note !== undefined && draft[input.dataset.note] && !pendingSend) draft[input.dataset.note].note = input.value
})
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]')
  if (!button || busy || !data) return
  const {action,value} = button.dataset
  const id = Number(value)
  const order = currentOrder()
  if (pendingSend && ['add','plus','minus','back','table','open','takeaway'].includes(action)) {
    return notify('Retry Send to confirm the pending order before changing it.')
  }
  switch (action) {
    case 'logout': if(draft.length||pendingSend){if(!confirm('Discard local draft and sign out?'))return} await fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});sessionStorage.removeItem('kotDraft');location.reload();return;
    case 'staffDisable': if(confirm('Disable this account?'))await submit('staffDisable',{id});break;
    case 'staffPassword': {const password=prompt('New password (12+ characters)');if(password)await submit('staffPassword',{id,password});break}
    case 'view': view = value; break
    case 'filter': floorFilter = value; break
    case 'table': selection = {table:id}; break
    case 'takeaway': selection = {}; break
    case 'open': selection = {id}; break
    case 'back':
      if (draft.length && !confirm('Discard unsent items?')) return
      selection = undefined; draft = []; search = ''; category = ''; break

    case 'station': station = value; break
    case 'jobFilter': jobFilter = value; break
    case 'add': {
      const item = data.menu.find(row => row.id === id)
      const existing = draft.find(row => row.id === id && !row.note && row.qty < 99)
      if (existing) existing.qty++
      else draft.push({...item,qty:1,note:''})
      break
    }
    case 'plus': draft[id].qty = Math.min(99,draft[id].qty + 1); break
    case 'minus':
      if (--draft[id].qty === 0) draft.splice(id,1)
      break
    case 'send': {
      pendingSend ||= {key:uuid(),fields:{order:selection.id ?? order?.id,table:selection.table,items:draft.map(({id,qty,note}) => ({id,qty,note}))}}
      sessionStorage.setItem('kotDraft',JSON.stringify({selection,draft,pendingSend}));const result = await submit('send',pendingSend.fields,pendingSend.key)
      if (result) {
        selection = {id:result.order}
        pendingSend = null
        draft = []
        notify('KOT saved and sent to the kitchen view.')
      }
      break
    }
    case 'void':
      if (order && confirm('Void one portion and notify the kitchen?')) await submit('void',{order:order.id,line:id})
      break
    case 'ready': await submit('ready',{ticket:id}); break
    case 'payCash':
    case 'payCard': {
      const method = action === 'payCash' ? 'Cash' : 'Card'
      const due = billSummary(itemsFor(id), id).netTotal
      const msg = method === 'Card'
        ? 'Record a manually confirmed CARD payment of ' + money(due) + '? (No live card charge is processed.)'
        : 'Record cash payment of ' + money(due) + '?'
      if (confirm(msg)) await submit('pay',{order:id,method,expectedTotal:due})
      break
    }
    case 'kot': {
      const ticket = data.tickets.find(item => item.id === id)
      preview('KOT #' + id + ' · ' + ticket.kind, title(data.orders.find(o => o.id === ticket.order_id)) + ' · ' + ticket.station + ' · ' + time(ticket.created), ticket.lines)
      return
    }
    case 'bill': {
      const billed = data.orders.find(o => o.id === id)
      const due = billSummary(itemsFor(id), id).netTotal
      preview(billed.paid ? (taxFor(due,id).trn?'Tax Invoice #':'Receipt #') + id : 'Bill preview #' + id, title(billed),itemsFor(id),true,billed.paid ? 'Recorded payment: ' + billed.paid + ' · ' + time(billed.paid_at) + ' (not gateway-charged)' : 'Payment pending',id)
      return
    }
    case 'testPrint': await submit('testPrint',{id}); break
    case 'printerRemove': if(confirm('Remove this printer?')) await submit('printerRemove',{id}); break
    case 'retryPrint': if(confirm('Check whether the original printed before retrying. Continue?')) await submit('retryPrint',{id}); break
    case 'tableRemove': if(confirm('Remove this table?')) await submit('tableRemove',{id}); break
    case 'edit': editing = id || null; break
  }
  render()
  if (action === 'add' && matchMedia('(max-width: 720px)').matches) notify('Added to order · ' + money(total(draft)))
  if (action === 'edit' && id) $('menu-form').scrollIntoView({block:'center'})
})
document.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  const form = event.target
  const values = new FormData(form)
  if(form.id==='login-form'){const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:values.get('username'),password:values.get('password')})});if(r.ok)await refresh();else notify((await r.json()).error);return}
  if(form.id==='staff-form'){if(await submit('staffSave',{username:values.get('username'),password:values.get('password'),role:values.get('role')}))notify('Staff account created');return}
  if(form.id==='tax-form'){if(await submit('taxSave',{trn:values.get('trn'),address:values.get('address')}))notify('Tax settings saved.')}
  else if(form.dataset.discount){const amount=values.get('amount');const cents=amount===''?0:Math.round(Number(amount)*100);if(await submit('discount',{order:Number(form.dataset.discount),cents,note:values.get('note')}))notify('Discount updated.')}
  else if(form.dataset.device){const id=Number(form.dataset.device)||null;if(await submit('printerSave',{id,name:values.get('name'),section:values.get('section'),connection:values.get('connection'),host:values.get('host'),port:Number(values.get('port'))}))notify(id?'Printer saved.':'Printer added.')}
  else if(form.dataset.table){if(await submit('tableSave',{id:Number(form.dataset.table)||null,name:values.get('name'),floor:values.get('floor')}))notify('Table saved.')}
  else if (form.dataset.printer) {
    if (await submit('printer',{station:form.dataset.printer,printer:values.get('printer')})) notify('Assignment saved.')
  } else if (form.id === 'menu-form') {
    const price = values.get('price')
    const result = await submit('menu',{id:editing,name:values.get('name'),category:values.get('category'),station:values.get('station'),cents:price === '' ? null : Math.round(Number(price)*100),active:values.has('active')})
    if (result) { editing = null; render(); notify('Menu saved.') }
  }
})
async function loginView(){const r=await fetch('/api/session');const info=await r.json();$('nav').innerHTML='';$('screen').innerHTML=`<section class="login"><h1>${info.setup?'Create first administrator':'Staff sign in'}</h1><p>${info.setup?'Set up on the server computer. Use a unique password.':'KitchenFlow staff workspace'}</p><form id="login-form"><label>Username<input name="username" required autocomplete="username"></label><label>Password<input name="password" type="password" required autocomplete="${info.setup?'new-password':'current-password'}"></label><button class="primary">${info.setup?'Create account':'Sign in'}</button></form></section>`}
function adminPanel(){return `<section><h2>Staff accounts</h2><form id="staff-form" class="form-grid"><label>Username<input name="username" required></label><label>Password<input name="password" type="password" minlength="12" required></label><label>Role<select name="role">${['waiter','kitchen','cashier','admin'].map(x=>`<option>${x}</option>`).join('')}</select></label><button class="primary">Create account</button></form>${data.staff.map(u=>`<div class="bill-line"><span>${esc(u.username)} · ${esc(u.role)} · ${u.active?'Active':'Disabled'}</span><div class="actions">${button('Reset password','staffPassword',u.id)}${u.active&&u.id!==data.user.id?button('Disable','staffDisable',u.id):''}</div></div>`).join('')}</section><section><h2>Database backups</h2><p>Automatic daily backup while server is running. Download a consistent snapshot now.</p><a class="button-link" href="/api/backup">Download database backup</a><p>${data.backups.length} local snapshots. See README for restore.</p></section><section><h2>Recent audit activity</h2>${data.audit.map(a=>`<div class="bill-line"><span>${esc(a.actor)} · ${esc(a.action)}</span><small>${time(a.created)}</small></div>`).join('')||'<p class="muted">No audit activity yet.</p>'}</section>`}
function reportsView(){const r=data.report;return `<div class="heading"><div><h1>Daily overview</h1><p>${esc(r.day)} · UAE time</p></div></div><div class="ticket-grid">${[['Open orders',r.orders],['Tickets today',r.tickets],['Void tickets today',r.voids],['Recorded paid sales',money(r.sales)]].map(([k,v])=>`<article><p>${k}</p><h2>${v}</h2></article>`).join('')}</div><section><h2>Popular items today (net ordered)</h2>${r.popular.map(x=>`<div class="bill-line"><span>${esc(x.name)}</span><b>${x.qty}</b></div>`).join('')||'<p class="muted">No orders today.</p>'}</section><p class="reports-note">Sales reflect recorded payments only. Final billing is on hold.</p>`}
document.addEventListener('change',e=>{if(e.target.id==='history-search'){historySearch=e.target.value;render()}});
try{const saved=JSON.parse(sessionStorage.getItem('kotDraft')||'null');if(saved){selection=saved.selection;draft=saved.draft;pendingSend=saved.pendingSend}}catch{}
setInterval(()=>{try{sessionStorage.setItem('kotDraft',JSON.stringify({selection,draft,pendingSend}))}catch{}},300);
await refresh();setInterval(()=>{if(data||!document.querySelector('#login-form'))refresh()},2500)
