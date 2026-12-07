// KIT JSON Tester - Renderer Process
// Handles UI interaction and terminal communication

let connected = false;
let activated = false;
let terminalId = null;
let lastTrxSeqCnt = null;
let pendingTransaction = false;
let awaitingConfirmation = false;
let messageCount = 0;
let autoActivating = false;
let statusPollTimer = null;
let pendingTransaction_noAutoConfirm = false;
let lastTrmStatus = 0;
let lastReceiptRequest = null;
let pendingReceiptEntry = null;
let pendingApprovedTrxResponse = null;
let pendingConfirmationRequest = null;
let pendingTransactionRequest = null;
let pendingConfirmationContext = null;
let pendingProceedTransactionRequest = null;
let pendingOnlineAdvice = null;

const AUTHORIZATION_PURCHASE = 128;
// Pseudo transaction function: Online Advice is sent as a TransactionConfirmationRequest
const ONLINE_ADVICE = 'online-advice';
const AUTH_PURCHASES_KEY = 'kit-json-tester-auth-purchases';
const MAX_AUTH_PURCHASES = 10;
let authPurchases = [];
try {
  const stored = JSON.parse(localStorage.getItem(AUTH_PURCHASES_KEY) || '[]');
  if (Array.isArray(stored)) authPurchases = stored.filter(e => e && Number.isInteger(e.TrxSeqCnt));
} catch (e) { /* ignore corrupt storage */ }

// TrmStatus bit definitions
const TRM_STATUS_BITS = [
  { mask: 0x01,  label: 'Shift',   color: 'green' },
  { mask: 0x02,  label: 'Card',    color: 'blue' },
  { mask: 0x04,  label: 'Busy',    color: 'orange' },
  { mask: 0x08,  label: 'Reader',  color: 'blue' },
  { mask: 0x10,  label: 'Locked',  color: 'red' },
  { mask: 0x20,  label: 'AppSel',  color: 'blue' },
  { mask: 0x40,  label: 'WaitTrx', color: 'yellow' },
  { mask: 0x80,  label: 'WaitApp', color: 'yellow' },
  { mask: 0x100, label: 'Online',  color: 'orange' },
  { mask: 0x200, label: 'NoPrn',   color: 'red' },
  { mask: 0x400, label: 'NoPaper', color: 'red' },
];

// DOM elements
const statusDot = document.getElementById('statusDot');
const connectBtn = document.getElementById('connectBtn');
const hostInput = document.getElementById('hostInput');
const portInput = document.getElementById('portInput');
const protocolSelect = document.getElementById('protocolSelect');
const posidInput = document.getElementById('posidInput');
const printerWidthInput = document.getElementById('printerWidthInput');
const useExternalDisplayCheck = document.getElementById('useExternalDisplayCheck');
const messagesContent = document.getElementById('messagesContent');
const receiptContent = document.getElementById('receiptContent');

// Load saved settings
const savedHost = localStorage.getItem('kit-json-tester-host');
const savedPort = localStorage.getItem('kit-json-tester-port');
const savedPosid = localStorage.getItem('kit-json-tester-posid');
const savedPrinterWidth = localStorage.getItem('kit-json-tester-printerwidth');
const savedProtocol = localStorage.getItem('kit-json-tester-protocol');
const savedUseExternalDisplay = localStorage.getItem('kit-json-tester-useexternaldisplay');
const savedAwaitProceed = localStorage.getItem('kit-json-tester-await-proceed');
const PETROL_SETTINGS_KEY = 'kit-json-tester-petrol-settings';
if (savedHost) hostInput.value = savedHost;
if (savedPort) portInput.value = savedPort;
if (savedPosid) posidInput.value = savedPosid;
if (savedPrinterWidth) printerWidthInput.value = savedPrinterWidth;
if (savedProtocol) protocolSelect.value = savedProtocol;
if (savedUseExternalDisplay !== null) useExternalDisplayCheck.checked = savedUseExternalDisplay === '1';
if (savedAwaitProceed !== null) document.getElementById('awaitProceedCheck').checked = savedAwaitProceed === '1';

// Update default port when protocol changes
protocolSelect.addEventListener('change', () => {
  const proto = protocolSelect.value;
  const currentPort = portInput.value;
  if (proto === 'wss' && currentPort === '8307') {
    portInput.value = '18443';
  } else if (proto === 'tcp' && currentPort === '18443') {
    portInput.value = '8307';
  }
});

// Adjust receipt panel width based on printer width setting
function updateReceiptWidth() {
  const pw = parseInt(printerWidthInput.value, 10) || 40;
  const clamped = Math.max(20, Math.min(80, pw));
  // Set width on receipt-content (which uses Courier New monospace) so ch unit is accurate
  const content = document.getElementById('receiptContent');
  if (content) {
    content.style.width = `calc(${clamped}ch + 50px)`;  // 15px padding each side + scrollbar
  }
}
printerWidthInput.addEventListener('input', updateReceiptWidth);
updateReceiptWidth();

function formatAmountInput(input) {
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const number = Number(text);
  if (!Number.isFinite(number)) return;
  input.value = number.toFixed(2);
}

function bindAmountFormatter(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.addEventListener('change', () => formatAmountInput(input));
  input.addEventListener('blur', () => formatAmountInput(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      requestAnimationFrame(() => formatAmountInput(input));
    }
  });
  input.addEventListener('wheel', () => {
    requestAnimationFrame(() => formatAmountInput(input));
  });
}

bindAmountFormatter('amountInput');
bindAmountFormatter('cashbackInput');
bindAmountFormatter('confirmAmountInput');
bindAmountFormatter('adviceTrxAmtInput');

// Status display elements
const trmIdDisplay = document.getElementById('trmId');
const trmStatusDisplay = document.getElementById('trmStatus');
const trmStatusBitsContainer = document.getElementById('trmStatusBits');
const heartbeatIndicator = document.getElementById('heartbeat');

// Buttons
const allButtons = {
  activate: document.getElementById('activateBtn'),
  trx: document.getElementById('trxBtn'),
  status: document.getElementById('statusBtn'),
  balance: document.getElementById('balanceBtn'),
  report: document.getElementById('reportBtn'),
  receipt: document.getElementById('receiptBtn'),
  config: document.getElementById('configBtn'),
  init: document.getElementById('initBtn'),
  confirm: document.getElementById('confirmBtn'),
  rollback: document.getElementById('rollbackBtn')
};

// Transaction function metadata: which inputs each function needs
const TRX_INPUTS = {
  32768:    { amount: true },                                        // Purchase
  2048:     { amount: true },                                        // Credit
  32:       { },                                                     // Reversal
  16:       { amount: true },                                        // Reservation
  8:        { amount: true, ref: true },                              // Reservation Adjustment
  33554432: { ref: true },                                           // Cancel Reservation
  16384:    { amount: true, ref: true },                              // Purchase Reservation
  128:      { amount: true },                                        // Authorization Purchase (no confirmation, see Online Advice)
  1:        { amount: true, cashback: true },                        // Purchase with Cashback
  64:       { amount: true },                                        // Purchase Mail Ordered
  256:      { amount: true },                                        // Purchase Phone Ordered
  512:      { amount: true },                                        // Purchase Forced Acceptance
  1024:     { amount: true, authCode: true },                        // Purchase Phone Authorized
  4:        { amount: true, ref: true },                              // Confirm Phone Auth Reservation
  16777216: { amount: true },                                        // Load
  131072:   { },                                                     // Balance Inquiry
  8388608:  { },                                                     // Activate Card
  67108864: { }                                                      // Account Verification
};

const TRX_FUNCTIONS_WITHOUT_ORDER_ID = new Set([32, 33554432]);

function onTrxFunctionChange() {
  const value = document.getElementById('trxFunctionSelect').value;
  const isAdvice = value === ONLINE_ADVICE;
  const fn = parseInt(value);
  const meta = isAdvice ? {} : (TRX_INPUTS[fn] || {});
  document.getElementById('trxCurrGroup').style.display = (meta.amount || meta.cashback) ? '' : 'none';
  document.getElementById('trxAmountGroup').style.display = meta.amount ? '' : 'none';
  document.getElementById('trxCashbackGroup').style.display = meta.cashback ? '' : 'none';
  document.getElementById('trxAuthCodeGroup').style.display = meta.authCode ? '' : 'none';
  document.getElementById('trxOrderIdGroup').style.display = (isAdvice || TRX_FUNCTIONS_WITHOUT_ORDER_ID.has(fn)) ? 'none' : '';
  document.getElementById('trxRefGroup').style.display = meta.ref ? '' : 'none';
  document.getElementById('trxAcqGroup').style.display = meta.ref ? '' : 'none';
  document.getElementById('onlineAdviceGroup').style.display = isAdvice ? 'flex' : 'none';
  if (isAdvice) {
    updateAdviceRecentOptions();
    onAdviceRecentChange();
  }
}

function saveAuthPurchases() {
  localStorage.setItem(AUTH_PURCHASES_KEY, JSON.stringify(authPurchases));
}

function rememberAuthPurchase(resp) {
  if (!Number.isInteger(resp.TrxSeqCnt)) return;
  authPurchases = authPurchases.filter(e => e.TrxSeqCnt !== resp.TrxSeqCnt);
  authPurchases.unshift({
    TrxSeqCnt: resp.TrxSeqCnt,
    AmtAuth: resp.AmtAuth,
    TrxCurrC: resp.TrxCurrC,
    Brand: resp.Brand,
    Time: new Date().toLocaleTimeString()
  });
  authPurchases = authPurchases.slice(0, MAX_AUTH_PURCHASES);
  saveAuthPurchases();
  updateAdviceRecentOptions();
}

function forgetAuthPurchase(trxSeqCnt) {
  const before = authPurchases.length;
  authPurchases = authPurchases.filter(e => e.TrxSeqCnt !== trxSeqCnt);
  if (authPurchases.length !== before) {
    saveAuthPurchases();
    updateAdviceRecentOptions();
  }
}

function updateAdviceRecentOptions() {
  const select = document.getElementById('adviceRecentSelect');
  const previous = select.value;
  select.innerHTML = '';
  const manual = document.createElement('option');
  manual.value = '';
  manual.textContent = authPurchases.length
    ? 'Manual entry (override TrxSeqCnt)'
    : 'No recent Authorization Purchases - manual entry';
  select.appendChild(manual);
  for (const e of authPurchases) {
    const option = document.createElement('option');
    option.value = String(e.TrxSeqCnt);
    const amount = e.AmtAuth !== undefined ? formatAmount(e.AmtAuth, e.TrxCurrC) : '-';
    option.textContent = `#${e.TrxSeqCnt} | ${amount}${e.Brand ? ' | ' + e.Brand : ''} | ${e.Time || ''}`;
    select.appendChild(option);
  }
  const stillPresent = Array.from(select.options).some(o => o.value === previous);
  select.value = stillPresent ? previous : (authPurchases.length ? String(authPurchases[0].TrxSeqCnt) : '');
}

function onAdviceRecentChange() {
  const value = document.getElementById('adviceRecentSelect').value;
  if (!value) return;
  const entry = authPurchases.find(e => String(e.TrxSeqCnt) === value);
  if (!entry) return;
  document.getElementById('adviceTrxSeqCntInput').value = entry.TrxSeqCnt;
  // AmtAuth is only a default; the final TrxAmt is usually adjusted before sending.
  document.getElementById('adviceTrxAmtInput').value =
    entry.AmtAuth !== undefined ? (entry.AmtAuth / 100).toFixed(2) : '';
}

async function sendOnlineAdvice() {
  const amtText = document.getElementById('adviceTrxAmtInput').value.trim();
  const trxAmt = Math.round(parseFloat(amtText) * 100);
  if (!amtText || !Number.isFinite(trxAmt) || trxAmt < 0) {
    addMessage('error', 'error', { Error: 'Online Advice: invalid Transaction Amount (TrxAmt)' });
    return;
  }
  const seqText = document.getElementById('adviceTrxSeqCntInput').value.trim();
  const trxSeqCnt = Number(seqText);
  if (!seqText || !Number.isInteger(trxSeqCnt) || trxSeqCnt < 0) {
    addMessage('error', 'error', { Error: 'Online Advice: invalid Transaction Sequence Counter (TrxSeqCnt)' });
    return;
  }
  pendingOnlineAdvice = { TrxAmt: trxAmt, TrxSeqCnt: trxSeqCnt };
  pendingConfirmationRequest = { confirm: true, trxAmt };
  updateUI();
  await sendMessage({ TransactionConfirmationRequest: { Confirm: 1, TrxAmt: trxAmt, TrxSeqCnt: trxSeqCnt } });
}
// Initialize visibility
onTrxFunctionChange();

function updateUI() {
  statusDot.classList.toggle('connected', connected);
  connectBtn.textContent = connected ? 'Disconnect' : 'Connect';
  hostInput.disabled = connected;
  portInput.disabled = connected;
  protocolSelect.disabled = connected;
  posidInput.disabled = connected;
  printerWidthInput.disabled = connected;
  useExternalDisplayCheck.disabled = connected;
  
  // Activate/Deactivate toggle button
  allButtons.activate.disabled = !connected;
  if (activated) {
    allButtons.activate.innerHTML = '<span class="icon">\u23f9</span> Deactivate';
    allButtons.activate.className = '';
    allButtons.activate.onclick = sendDeactivation;
  } else {
    allButtons.activate.innerHTML = '<span class="icon">\u25b6</span> Activate';
    allButtons.activate.className = 'success';
    allButtons.activate.onclick = sendActivation;
  }
  
  // Transaction / Abort toggle button
  allButtons.trx.disabled = !connected || !activated || !!pendingOnlineAdvice;
  if (pendingTransaction) {
    allButtons.trx.innerHTML = '<span class="icon">\u2298</span> Abort';
    allButtons.trx.className = '';
    allButtons.trx.onclick = abortTransaction;
  } else {
    allButtons.trx.innerHTML = '<span class="icon">\ud83d\udcb3</span> Transaction';
    allButtons.trx.className = 'success';
    allButtons.trx.onclick = sendTransaction;
  }
  document.getElementById('trxFunctionSelect').disabled = !connected || !activated || pendingTransaction || !!pendingOnlineAdvice;

  allButtons.status.disabled = !connected;
  allButtons.balance.disabled = !connected;
  allButtons.report.disabled = !connected;
  allButtons.receipt.disabled = !connected;
  document.getElementById('reportTypeSelect').disabled = !connected;
  document.getElementById('receiptTypeSelect').disabled = !connected;
  onReceiptTypeChange();
  allButtons.config.disabled = !connected;
  allButtons.init.disabled = !connected;
  document.getElementById('batchCaptureBtn').disabled = !connected || !activated;
  document.getElementById('batchCaptureSelect').disabled = !connected || !activated;
  allButtons.confirm.disabled = !connected || !awaitingConfirmation;
  allButtons.rollback.disabled = !connected || !awaitingConfirmation;
  document.getElementById('sendJsonBtn').disabled = !connected;
  
  // Show/hide manual confirm buttons based on autoConfirm checkbox
  const autoConfirm = document.getElementById('autoConfirmCheck').checked;
  const manualAmountRow = document.getElementById('manualConfirmAmountRow');
  const manualRow = document.getElementById('manualConfirmRow');
  const confirmAmountInput = document.getElementById('confirmAmountInput');
  manualAmountRow.style.display = autoConfirm ? 'none' : 'block';
  manualRow.style.display = autoConfirm ? 'none' : 'flex';
  confirmAmountInput.disabled = !connected || !awaitingConfirmation || autoConfirm;
  
  trmIdDisplay.textContent = terminalId || '-';
  trmStatusDisplay.textContent = connected ? (activated ? 'Ready' : 'Connected') : 'Disconnected';
  updateTrmStatusBits(lastTrmStatus);
  
  document.getElementById('messageCount').textContent = `${messageCount} messages`;
}

function addMessage(type, direction, content, valid = true) {
  messageCount++;
  const div = document.createElement('div');
  div.className = `message ${direction}`;
  
  const msgType = Object.keys(content)[0] || 'Unknown';
  const time = new Date().toLocaleTimeString();
  
  const jsonText = JSON.stringify(content, null, 2).replace(/\\n/g, '\n');
  div.innerHTML = `
    <div class="message-header">
      <span>${direction.toUpperCase()} \u2022 ${time}</span>
      <span>${valid ? '\u2713' : '\u2717'}<button class="copy-btn" title="Copy to clipboard">\u29c9</button></span>
    </div>
    <div class="message-type">${msgType}</div>
    <pre>${jsonText}</pre>
  `;
  div.querySelector('.copy-btn').addEventListener('click', () => {
    navigator.clipboard.writeText(jsonText);
  });
  
  messagesContent.appendChild(div);
  messagesContent.scrollTop = messagesContent.scrollHeight;
  updateUI();
}

const TRX_RESULT_LABELS = { 0: 'Approved', 1: 'Declined', 2: 'Referred', 3: 'Aborted' };
const TRX_RESULT_CLASSES = { 0: 'approved', 1: 'declined', 2: 'referred', 3: 'aborted' };
const CURRENCY_SYMBOLS = { 756: 'CHF', 978: 'EUR', 840: 'USD' };

function formatAmount(cents, currC) {
  const sym = CURRENCY_SYMBOLS[currC] || currC || '';
  return `${sym} ${(cents / 100).toFixed(2)}`;
}

function showTransactionResult(resp) {
  const card = document.createElement('div');
  card.className = 'message trx-result-card';
  card.style.borderLeft = '3px solid #e94560';

  // Result badge
  const resultCode = resp.TrxResult;
  const badge = document.createElement('div');
  badge.className = `trx-result-badge ${TRX_RESULT_CLASSES[resultCode] || 'aborted'}`;
  badge.textContent = TRX_RESULT_LABELS[resultCode] || `Result ${resultCode}`;
  card.appendChild(badge);

  // Extended result
  if (resp.TrxResultExtended !== undefined) {
    const ext = document.createElement('span');
    ext.style.cssText = 'font-size:11px;color:#888;margin-left:8px';
    ext.textContent = `(${resp.TrxResultExtended})`;
    badge.appendChild(ext);
  }

  // Details grid
  const details = [];
  if (resp.Brand) details.push(['Brand', resp.Brand]);
  if (resp.AID) details.push(['AID', resp.AID]);
  if (resp.AmtAuth !== undefined) details.push(['Amount, authorized', formatAmount(resp.AmtAuth, resp.TrxCurrC)]);
  if (resp.AmtOther) details.push(['Cashback', formatAmount(resp.AmtOther, resp.TrxCurrC)]);
  if (resp.TrxAmt !== undefined) details.push(['Transaction Amount', formatAmount(resp.TrxAmt, resp.TrxCurrC)]);
  if (resp.TipAmt) details.push(['Tip', formatAmount(resp.TipAmt, resp.TrxCurrC)]);
  if (resp.AuthC) details.push(['Auth Code', resp.AuthC]);
  if (resp.ARC) details.push(['Authorization Response Code', resp.ARC]);
  if (resp.AppPANPrtAttendant) details.push(['PAN (attendant)', resp.AppPANPrtAttendant]);
  if (resp.AppPANPrtCardholder) details.push(['PAN (cardholder)', resp.AppPANPrtCardholder]);
  if (resp.TrxSeqCnt !== undefined) details.push(['Transaction Sequence Counter', resp.TrxSeqCnt]);
  if (resp.TrxRefNum) details.push(['Transaction Reference Number', resp.TrxRefNum]);
  // Pretty-print Transaction Date and Time
  if (resp.TrxDate) {
    const prettyDate = formatTrxDate(resp.TrxDate);
    details.push(['Transaction Date', prettyDate]);
  }
  if (resp.TrxTime) {
    const prettyTime = formatTrxTime(resp.TrxTime);
    details.push(['Transaction Time', prettyTime]);
  }
  // Helper to pretty-print transaction date (expects YYMMDD or YYYYMMDD)
  function formatTrxDate(dateStr) {
    if (!dateStr) return '';
    // Try YYYYMMDD first
    if (dateStr.length === 8) {
      const yyyy = dateStr.slice(0, 4);
      const mm = dateStr.slice(4, 6);
      const dd = dateStr.slice(6, 8);
      return `${yyyy}-${mm}-${dd}`;
    }
    // Fallback to YYMMDD
    if (dateStr.length === 6) {
      const yy = dateStr.slice(0, 2);
      const mm = dateStr.slice(2, 4);
      const dd = dateStr.slice(4, 6);
      return `20${yy}-${mm}-${dd}`;
    }
    return dateStr;
  }

  // Helper to pretty-print transaction time (expects HHMMSS)
  function formatTrxTime(timeStr) {
    if (!timeStr || timeStr.length !== 6) return timeStr || '';
    const hh = timeStr.slice(0, 2);
    const mm = timeStr.slice(2, 4);
    const ss = timeStr.slice(4, 6);
    return `${hh}:${mm}:${ss}`;
  }
  if (resp.AcqID !== undefined) details.push(['Acquirer ID', resp.AcqID]);
  if (resp.POSEntryMode !== undefined) details.push(['POS Entry Mode', resp.POSEntryMode]);

  if (details.length > 0) {
    const grid = document.createElement('div');
    grid.style.marginTop = '8px';
    for (const [label, value] of details) {
      const row = document.createElement('div');
      row.className = 'trx-detail-row';
      row.innerHTML = `<span class="trx-detail-label">${label}</span><span class="trx-detail-value">${value}</span>`;
      grid.appendChild(row);
    }
    card.appendChild(grid);
  }

  // Attendant text
  if (resp.AttendantText) {
    const block = document.createElement('div');
    block.className = 'trx-text-block attendant';
    block.innerHTML = `<div class="trx-text-label">Attendant</div>${escapeHtml(resp.AttendantText)}`;
    card.appendChild(block);
  }

  // Cardholder text
  if (resp.CardholderText) {
    const block = document.createElement('div');
    block.className = 'trx-text-block cardholder';
    block.innerHTML = `<div class="trx-text-label">Cardholder</div>${escapeHtml(resp.CardholderText)}`;
    card.appendChild(block);
  }

  // Timestamp
  const ts = document.createElement('div');
  ts.style.cssText = 'font-size:9px;color:#555;margin-top:8px;text-align:right';
  ts.textContent = new Date().toLocaleTimeString();
  card.appendChild(ts);

  messagesContent.appendChild(card);
  messagesContent.scrollTop = messagesContent.scrollHeight;
}

function updateNextTask(task) {
  const section = document.getElementById('nextTaskSection');
  const divider = document.getElementById('nextTaskDivider');
  const nameEl = document.getElementById('nextTaskName');
  const timeEl = document.getElementById('nextTaskTime');
  if (!task) {
    section.style.display = 'none';
    divider.style.display = 'none';
    return;
  }
  section.style.display = '';
  divider.style.display = '';
  let nameText = task.TaskName || '-';
  if (task.AcqID !== undefined) nameText += ` (AcqID ${task.AcqID})`;
  nameEl.textContent = nameText;
  // Format the NextRun datetime
  if (task.NextRun) {
    // NextRun is "yyyy-MM-dd HH:mm:ss"
    const parts = task.NextRun.split(' ');
    const datePart = parts[0] || '';
    const timePart = parts[1] || '';
    // Show relative time hint
    try {
      const runDate = new Date(datePart + 'T' + timePart);
      const now = new Date();
      const diffMs = runDate - now;
      let relative = '';
      if (diffMs > 0) {
        const diffMin = Math.floor(diffMs / 60000);
        if (diffMin < 60) relative = `in ${diffMin}m`;
        else if (diffMin < 1440) relative = `in ${Math.floor(diffMin / 60)}h ${diffMin % 60}m`;
        else relative = `in ${Math.floor(diffMin / 1440)}d`;
      } else {
        relative = 'overdue';
      }
      timeEl.textContent = `${task.NextRun} (${relative})`;
    } catch {
      timeEl.textContent = task.NextRun;
    }
  } else {
    timeEl.textContent = '-';
  }
}

function updateTrmStatusBits(status) {
  trmStatusBitsContainer.innerHTML = TRM_STATUS_BITS.map(bit => {
    const active = (status & bit.mask) !== 0;
    return `<span class="status-bit${active ? ' active ' + bit.color : ''}" title="0x${bit.mask.toString(16).toUpperCase()}">${bit.label}</span>`;
  }).join('');
}

function escapeHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function readOptionalText(id) {
  const el = document.getElementById(id);
  return el ? el.value.trim() : '';
}

function createProductRecord(values = {}) {
  const row = document.createElement('div');
  row.className = 'petrol-line-item product-record-item';
  row.innerHTML = `
    <div class="petrol-line-actions">
      <select data-product-record-field="RecordType" aria-label="Record Type" onchange="onProductRecordTypeChange(this)" style="flex:1">
        <option value="Fuel">Fuel</option>
        <option value="Shop">Shop</option>
        <option value="OrderRef">OrderRef</option>
      </select>
      <button type="button" onclick="removeProductRecord(this)" class="secondary" style="width:auto;padding:4px 8px;font-size:11px">Remove</button>
    </div>
    <div class="petrol-line-row" data-record-fields="product">
      <span class="floating-field control-field" data-label="Product Code">
        <input type="text" data-product-record-field="ProdCode" placeholder=" " aria-label="Product Code">
      </span>
      <span class="floating-field control-field" data-label="Description">
        <input type="text" data-product-record-field="ProdDescript" placeholder=" " aria-label="Product Description">
      </span>
      <span class="floating-field control-field" data-label="Quantity">
        <input type="text" data-product-record-field="ProdQuantity" placeholder=" " aria-label="Product Quantity">
      </span>
      <span class="floating-field control-field" data-label="Unit Price">
        <input type="text" data-product-record-field="UnitPrice" placeholder=" " aria-label="Unit Price">
      </span>
      <span class="floating-field control-field" data-label="Price">
        <input type="text" data-product-record-field="Price" placeholder=" " aria-label="Price">
      </span>
      <span class="floating-field control-field" data-record-fields="fuel" data-label="Pump No">
        <input type="number" data-product-record-field="ItemPumpNo" placeholder=" " aria-label="Pump Number" min="0">
      </span>
    </div>
    <span class="floating-field control-field" data-record-fields="product" data-label="AID Restrictions (hex)">
      <input type="text" data-product-record-field="AIDs" placeholder=" " aria-label="AID Restrictions" title="Enter hexadecimal AIDs separated by comma, space, semicolon, or newline">
    </span>
    <span class="floating-field control-field" data-record-fields="product" data-label="Item Loyalty ID">
      <input type="text" data-product-record-field="ItemLoyalID" placeholder=" " aria-label="Item Loyalty ID">
    </span>
    <span class="floating-field control-field" data-record-fields="order" data-label="Order ID" style="display:none">
      <input type="text" data-product-record-field="OrderID" placeholder=" " aria-label="Order ID" maxlength="48">
    </span>
  `;

  Object.keys(values).forEach(key => {
    const field = row.querySelector(`[data-product-record-field="${key}"]`);
    if (!field) return;
    if (field.type === 'checkbox') field.checked = !!values[key];
    else field.value = values[key];
  });
  updateProductRecordFields(row);
  updateProductRecordTypeOptions();
  return row;
}

function onProductRecordTypeChange(select) {
  updateProductRecordFields(select.closest('.product-record-item'));
  updateProductRecordTypeOptions();
  saveTransactionExtensionSettings();
  updateProductRecordsAmountInput();
}

function updateProductRecordTypeOptions() {
  const usedSingleRecordTypes = new Set();
  document.querySelectorAll('.product-record-item').forEach(row => {
    const type = readProductRecordField(row, 'RecordType');
    if (type && type !== 'Fuel') usedSingleRecordTypes.add(type);
  });

  document.querySelectorAll('.product-record-item').forEach(row => {
    const currentType = readProductRecordField(row, 'RecordType');
    row.querySelectorAll('[data-product-record-field="RecordType"] option').forEach(option => {
      option.disabled = option.value !== 'Fuel' && option.value !== currentType && usedSingleRecordTypes.has(option.value);
    });
  });
}

function updateProductRecordFields(row) {
  if (!row) return;
  const type = readProductRecordField(row, 'RecordType') || 'Fuel';
  row.querySelectorAll('[data-record-fields="product"]').forEach(el => {
    el.style.display = type === 'OrderRef' ? 'none' : '';
  });
  row.querySelectorAll('[data-record-fields="fuel"]').forEach(el => {
    el.style.display = type === 'Fuel' ? '' : 'none';
  });
  row.querySelectorAll('[data-record-fields="order"]').forEach(el => {
    el.style.display = type === 'OrderRef' ? '' : 'none';
  });
}

function addProductRecord(values) {
  document.getElementById('productRecords').appendChild(createProductRecord(values));
  updateProductRecordTypeOptions();
  saveTransactionExtensionSettings();
  updateProductRecordsAmountInput();
}

function removeProductRecord(button) {
  const rows = document.querySelectorAll('.product-record-item');
  if (rows.length <= 1) return;
  button.closest('.product-record-item').remove();
  updateProductRecordTypeOptions();
  saveTransactionExtensionSettings();
  updateProductRecordsAmountInput();
}

function readProductRecordField(row, fieldName) {
  const field = row.querySelector(`[data-product-record-field="${fieldName}"]`);
  if (!field) return '';
  return field.type === 'checkbox' ? field.checked : field.value.trim();
}

function splitProductRecordAids(value) {
  return value.split(/[\s,;]+/).map(aid => aid.trim()).filter(Boolean);
}

function aidHexToBase64(value) {
  const hex = value.trim().replace(/^0x/i, '');
  if (!hex) return '';
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new Error(`Invalid hexadecimal AID: ${value}`);
  }
  let binary = '';
  for (let i = 0; i < hex.length; i += 2) {
    binary += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  return btoa(binary);
}

function hasProductRecordData(record, aids) {
  if (record.RecordType === 'OrderRef') return !!record.OrderID;
  return !!(record.ProdCode || record.ProdDescript || record.ProdQuantity || record.UnitPrice || record.Price || record.ItemPumpNo || aids.length > 0);
}

function parseProductRecordPriceToCents(value, label) {
  if (!value) throw new Error(`${label} needs a price`);
  const amount = Number(value.replace(',', '.'));
  if (!Number.isFinite(amount)) throw new Error(`${label} has an invalid price`);
  return Math.round(amount * 100);
}

function buildRestrictionItem(record) {
  const item = {};
  if (record.ProdCode) item.ItemID = record.ProdCode;
  if (record.ItemLoyalID) item.ItemLoyalID = record.ItemLoyalID;
  if (record.ProdQuantity) item.ItemQuantity = record.ProdQuantity;
  if (record.UnitPrice) item.ItemUnitPrice = record.UnitPrice;
  if (record.Price) item.ItemAmt = record.Price;
  if (record.ItemPumpNo !== '') item.ItemPumpNo = parseInt(record.ItemPumpNo, 10);
  return item;
}

function readProductRecords() {
  const prRecords = [];
  const restrictionsByAid = new Map();
  const usedSingleRecordTypes = new Set();
  let amountCents = 0;
  let highestFuelAmountCents = 0;

  document.querySelectorAll('.product-record-item').forEach(row => {
    const record = {
      RecordType: readProductRecordField(row, 'RecordType') || 'Fuel',
      ProdCode: readProductRecordField(row, 'ProdCode'),
      ProdDescript: readProductRecordField(row, 'ProdDescript'),
      ProdQuantity: readProductRecordField(row, 'ProdQuantity'),
      UnitPrice: readProductRecordField(row, 'UnitPrice'),
      Price: readProductRecordField(row, 'Price'),
      ItemPumpNo: readProductRecordField(row, 'ItemPumpNo'),
      ItemLoyalID: readProductRecordField(row, 'ItemLoyalID'),
      OrderID: readProductRecordField(row, 'OrderID')
    };
    const aids = splitProductRecordAids(readProductRecordField(row, 'AIDs')).map(aidHexToBase64);
    if (!hasProductRecordData(record, aids)) return;
    if (record.RecordType !== 'Fuel') {
      if (usedSingleRecordTypes.has(record.RecordType)) throw new Error(`Only one ${record.RecordType} record is allowed`);
      usedSingleRecordTypes.add(record.RecordType);
    }

    if (record.RecordType === 'OrderRef') {
      if (!record.OrderID) throw new Error('Each OrderRef record needs an order ID');
      prRecords.push({ RecordType: 'OrderRef', OrderID: record.OrderID });
      return;
    }

    if (!record.ProdCode) throw new Error(`Each ${record.RecordType} record needs a product code`);
    const recordAmountCents = parseProductRecordPriceToCents(record.Price, record.ProdCode);
    if (record.RecordType === 'Fuel') {
      highestFuelAmountCents = Math.max(highestFuelAmountCents, recordAmountCents);
    } else {
      amountCents += recordAmountCents;
    }

    const prRecord = {
      RecordType: record.RecordType,
      ProdCode: record.ProdCode,
      ProdDescript: record.ProdDescript,
      ProdQuantity: record.ProdQuantity,
      UnitPrice: record.UnitPrice,
      Price: record.Price
    };
    Object.keys(prRecord).forEach(key => {
      if (prRecord[key] === '') delete prRecord[key];
    });
    prRecords.push(prRecord);

    if (aids.length > 0) {
      const restrictionItem = buildRestrictionItem(record);
      aids.forEach(aid => {
        if (!restrictionsByAid.has(aid)) restrictionsByAid.set(aid, []);
        restrictionsByAid.get(aid).push(restrictionItem);
      });
    }
  });

  return {
    prRecords,
    restrictions: Array.from(restrictionsByAid, ([AID, Items]) => ({ AID, Items })),
    amountCents: amountCents + highestFuelAmountCents
  };
}

function addTransactionExtensionData(req) {
  const errorEl = document.getElementById('productRecordsError');
  if (errorEl) errorEl.textContent = '';
  const includePetrolPOSData = document.getElementById('includePetrolPOSDataCheck').checked;
  const includePrRecords = document.getElementById('includePrRecordsCheck').checked;
  const includeRestrictions = document.getElementById('includeRestrictionsCheck').checked;
  if (!includePetrolPOSData && !includePrRecords && !includeRestrictions) return true;

  try {
    if (includePetrolPOSData) {
      const petrolPOSData = {
        ClerkID: readOptionalText('petrolClerkIdInput'),
        FuelDispNo: readOptionalText('petrolFuelDispNoInput'),
        POSDNo: readOptionalText('petrolPosdNoInput'),
        RctNo: readOptionalText('petrolRctNoInput'),
        ShiftNo: readOptionalText('petrolShiftNoInput')
      };
      Object.keys(petrolPOSData).forEach(key => {
        if (!petrolPOSData[key]) delete petrolPOSData[key];
      });
      if (Object.keys(petrolPOSData).length > 0) req.PetrolPOSData = petrolPOSData;
    }

    if (includePrRecords || includeRestrictions) {
      const { prRecords, restrictions, amountCents } = readProductRecords();
      if (includePrRecords && prRecords.length > 0) req.PrRecords = prRecords;
      if (includeRestrictions && restrictions.length > 0) req.SetOfRestrictionsPerAID = restrictions;
      if (prRecords.some(record => record.RecordType !== 'OrderRef')) {
        if (amountCents < 0) throw new Error('Authorization amount from product records must not be negative');
        req.AmtAuth = amountCents;
      }
    }
    return true;
  } catch (err) {
    if (errorEl) errorEl.textContent = err.message;
    addMessage('error', 'error', { Error: `Invalid transaction extension data: ${err.message}` });
    return false;
  }
}

function getProductRecordValues(row) {
  return {
    RecordType: readProductRecordField(row, 'RecordType'),
    ProdCode: readProductRecordField(row, 'ProdCode'),
    ProdDescript: readProductRecordField(row, 'ProdDescript'),
    ProdQuantity: readProductRecordField(row, 'ProdQuantity'),
    UnitPrice: readProductRecordField(row, 'UnitPrice'),
    Price: readProductRecordField(row, 'Price'),
    ItemPumpNo: readProductRecordField(row, 'ItemPumpNo'),
    ItemLoyalID: readProductRecordField(row, 'ItemLoyalID'),
    AIDs: readProductRecordField(row, 'AIDs'),
    OrderID: readProductRecordField(row, 'OrderID')
  };
}

function updateProductRecordsAmountInput() {
  const includePrRecords = document.getElementById('includePrRecordsCheck');
  const includeRestrictions = document.getElementById('includeRestrictionsCheck');
  if (!includePrRecords.checked && !includeRestrictions.checked) return;

  let amountCents = 0;
  let highestFuelAmountCents = 0;
  let hasProductRecords = false;
  try {
    document.querySelectorAll('.product-record-item').forEach(row => {
      const record = getProductRecordValues(row);
      if (record.RecordType === 'OrderRef') return;
      const aids = splitProductRecordAids(record.AIDs);
      if (!hasProductRecordData(record, aids)) return;
      if (!record.Price) throw new Error('Missing product record price');
      const recordAmountCents = parseProductRecordPriceToCents(record.Price, record.ProdCode || 'Product record');
      if (record.RecordType === 'Fuel') {
        highestFuelAmountCents = Math.max(highestFuelAmountCents, recordAmountCents);
      } else {
        amountCents += recordAmountCents;
      }
      hasProductRecords = true;
    });
  } catch {
    return;
  }

  amountCents += highestFuelAmountCents;
  if (hasProductRecords && amountCents >= 0) {
    document.getElementById('amountInput').value = (amountCents / 100).toFixed(2);
  }
}

function saveTransactionExtensionSettings() {
  const settings = {
    includePetrolPOSData: document.getElementById('includePetrolPOSDataCheck').checked,
    includePrRecords: document.getElementById('includePrRecordsCheck').checked,
    includeRestrictions: document.getElementById('includeRestrictionsCheck').checked,
    petrolPOSData: {
      ClerkID: readOptionalText('petrolClerkIdInput'),
      FuelDispNo: readOptionalText('petrolFuelDispNoInput'),
      POSDNo: readOptionalText('petrolPosdNoInput'),
      RctNo: readOptionalText('petrolRctNoInput'),
      ShiftNo: readOptionalText('petrolShiftNoInput')
    },
    productRecords: Array.from(document.querySelectorAll('.product-record-item'), getProductRecordValues)
  };
  localStorage.setItem(PETROL_SETTINGS_KEY, JSON.stringify(settings));
}

function restoreTransactionExtensionSettings() {
  let settings = null;
  try {
    const raw = localStorage.getItem(PETROL_SETTINGS_KEY);
    if (raw) settings = JSON.parse(raw);
  } catch {
    settings = null;
  }

  if (settings) {
    const includeLegacyPetrolData = !!settings.includePetrolData;
    const legacyIncludeProductRecords = settings.includeProductRecords !== undefined
      ? !!settings.includeProductRecords
      : includeLegacyPetrolData;
    document.getElementById('includePetrolPOSDataCheck').checked = settings.includePetrolPOSData !== undefined ? !!settings.includePetrolPOSData : includeLegacyPetrolData;
    document.getElementById('includePrRecordsCheck').checked = settings.includePrRecords !== undefined ? !!settings.includePrRecords : legacyIncludeProductRecords;
    document.getElementById('includeRestrictionsCheck').checked = settings.includeRestrictions !== undefined ? !!settings.includeRestrictions : legacyIncludeProductRecords;
    const petrolPOSData = settings.petrolPOSData || {};
    document.getElementById('petrolClerkIdInput').value = petrolPOSData.ClerkID || '';
    document.getElementById('petrolFuelDispNoInput').value = petrolPOSData.FuelDispNo || '';
    document.getElementById('petrolPosdNoInput').value = petrolPOSData.POSDNo || '';
    document.getElementById('petrolRctNoInput').value = petrolPOSData.RctNo || '';
    document.getElementById('petrolShiftNoInput').value = petrolPOSData.ShiftNo || '';
    const productRecords = Array.isArray(settings.productRecords) ? settings.productRecords : (Array.isArray(settings.lineItems) ? settings.lineItems : []);
    productRecords.forEach(record => addProductRecord(record));
  }

  if (document.querySelectorAll('.product-record-item').length === 0) {
    addProductRecord({
      RecordType: 'Fuel',
      ProdCode: 'PROD1234',
      ProdDescript: 'Diesel',
      ProdQuantity: '10.00',
      UnitPrice: '1.800',
      Price: '18.00',
      ItemPumpNo: '1',
      AIDs: 'A0000000041010'
    });
  }
}

function showReceipt(text) {
  const entry = document.createElement('div');
  entry.style.cssText = 'margin-bottom:10px;padding-bottom:10px;border-bottom:1px dashed #ccc';
  
  const header = document.createElement('div');
  header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px';
  const time = document.createElement('span');
  time.style.cssText = 'font-size:9px;color:#888';
  time.textContent = new Date().toLocaleTimeString();
  const copyBtn = document.createElement('button');
  copyBtn.className = 'copy-btn';
  copyBtn.title = 'Copy to clipboard';
  copyBtn.textContent = '\u29c9';
  copyBtn.addEventListener('click', () => navigator.clipboard.writeText(text));
  header.appendChild(time);
  header.appendChild(copyBtn);
  entry.appendChild(header);
  
  const pre = document.createElement('pre');
  pre.textContent = text;
  entry.appendChild(pre);
  
  receiptContent.insertBefore(entry, receiptContent.firstChild);
  
  // Keep only the last 5 receipts
  while (receiptContent.children.length > 5) {
    receiptContent.removeChild(receiptContent.lastChild);
  }
}

// Connection handling
async function toggleConnection() {
  if (connected) {
    await window.terminal.disconnect();
    connected = false;
    activated = false;
    terminalId = null;
    pendingTransaction = false;
    addMessage('info', 'info', { Info: 'Disconnected' });
  } else {
    try {
      const host = hostInput.value || '127.0.0.1';
      const port = portInput.value || '8307';
      const protocol = protocolSelect.value || 'tcp';
      await window.terminal.connect(host, port, protocol);
      connected = true;
      
      // Save settings for next time
      localStorage.setItem('kit-json-tester-host', host);
      localStorage.setItem('kit-json-tester-port', port);
      localStorage.setItem('kit-json-tester-protocol', protocol);
      localStorage.setItem('kit-json-tester-posid', posidInput.value.trim());
      localStorage.setItem('kit-json-tester-printerwidth', printerWidthInput.value);
      localStorage.setItem('kit-json-tester-useexternaldisplay', useExternalDisplayCheck.checked ? '1' : '0');
      localStorage.setItem('kit-json-tester-await-proceed', document.getElementById('awaitProceedCheck').checked ? '1' : '0');
      saveTransactionExtensionSettings();
      
      const protoLabel = protocol === 'wss' ? 'WSS' : 'TCP';
      addMessage('info', 'info', { Info: `Connected to ${host}:${port} (${protoLabel})` });
      
      // Auto-send connect request
      await sendConnect();
    } catch (err) {
      addMessage('error', 'error', { Error: err.message });
    }
  }
  updateUI();
}

// Message sending functions
async function sendMessage(msg) {
  try {
    await window.terminal.send(msg);
  } catch (err) {
    addMessage('error', 'error', { Error: err.message });
  }
}

async function sendConnect() {
  const pw = parseInt(printerWidthInput.value, 10);
  const req = {
    TrmLng: 'de',
    PrinterWidth: (pw >= 20 && pw <= 80) ? pw : 40,
    UnsolicitedReceipts: 1
  };
  if (useExternalDisplayCheck.checked) {
    req.UseExternalDisplay = 1;
  }
  const posid = posidInput.value.trim();
  if (posid) req.POSID = posid;
  await sendMessage({ ConnectRequest: req });
}

function toggleActivation() {
  if (activated) sendDeactivation();
  else sendActivation();
}

async function sendActivation() {
  await sendMessage({
    ActivationRequest: {}
  });
}

async function sendDeactivation() {
  await sendMessage({
    DeactivationRequest: {}
  });
}

function trxButtonClick() {
  if (pendingTransaction) abortTransaction();
  else sendTransaction();
}

function getMatchingRestriction(aid) {
  const restrictions = pendingTransactionRequest && pendingTransactionRequest.SetOfRestrictionsPerAID;
  if (!aid || !Array.isArray(restrictions)) return null;
  return restrictions.find(restriction => restriction.AID === aid) || null;
}

function getConfirmationRecords(response, restriction) {
  const records = response.PrRecords || (pendingTransactionRequest && pendingTransactionRequest.PrRecords) || [];
  return records;
}

function showProductConfirmationDialog(response, restriction) {
  const records = getConfirmationRecords(response, restriction);
  pendingConfirmationContext = { aid: response.AID, restriction, records };
  const recordsEl = document.getElementById('productConfirmationRecords');
  const errorEl = document.getElementById('productConfirmationError');
  recordsEl.innerHTML = '';
  errorEl.textContent = '';
  document.getElementById('productConfirmationAid').textContent = response.AID
    ? `Transaction AID: ${response.AID}`
    : 'Transaction AID: not returned';

  records.forEach((record, index) => {
    const restrictionItem = restriction && (restriction.Items || []).find(item => item.ItemID === record.ProdCode);
    const row = document.createElement('div');
    row.style.cssText = 'border:1px solid #0f3460;border-radius:4px;padding:8px;background:rgba(15,52,96,0.22)';
    row.dataset.recordIndex = index;
    row.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px">
        <input type="checkbox" data-confirm-record="include" ${record.Permitted === false ? '' : 'checked'}>
        <strong style="flex:1;color:#eee">${escapeHtml(record.ProdCode || record.OrderID || 'Product record')}</strong>
        <span style="font-size:11px;color:#a8b2c1">${escapeHtml(record.ProdDescript || record.RecordType || '')}</span>
      </div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <span style="font-size:11px;color:#a8b2c1;flex:1">${escapeHtml([record.ProdQuantity, record.UnitPrice, record.Price].filter(Boolean).join(' / '))}</span>
        ${restrictionItem ? `<span class="floating-field control-field" data-label="Discount" style="width:130px">
          <input type="text" data-confirm-record="discount" value="${escapeHtml(restrictionItem.ItemDisc || '')}" placeholder=" " aria-label="Discount">
        </span>` : '<span style="font-size:10px;color:#636e7e">No AID discount</span>'}
      </div>`;
    recordsEl.appendChild(row);
  });

  document.getElementById('productConfirmationOverlay').style.display = 'flex';
}

function closeProductConfirmationDialog() {
  document.getElementById('productConfirmationOverlay').style.display = 'none';
  pendingConfirmationContext = null;
}

function getConfirmationDetails() {
  const context = pendingConfirmationContext;
  if (!context) return {};
  const rows = Array.from(document.querySelectorAll('#productConfirmationRecords > div'));
  const selected = [];
  const selectedIds = new Set();

  rows.forEach(row => {
    const index = parseInt(row.dataset.recordIndex, 10);
    const include = row.querySelector('[data-confirm-record="include"]').checked;
    if (!include) return;
    const record = JSON.parse(JSON.stringify(context.records[index]));
    selected.push(record);
    if (record.ProdCode) selectedIds.add(record.ProdCode);
  });

  const details = {};
  if (context.records.length > 0) details.PrRecords = selected;
  let finalAmountCents = 0;
  selected.forEach(record => {
    if (record.Price) {
      finalAmountCents += parseProductRecordPriceToCents(record.Price, record.ProdCode || 'Product record');
    }
  });
  if (context.restriction) {
    const items = (context.restriction.Items || []).filter(item => !item.ItemID || selectedIds.has(item.ItemID))
      .map(item => ({ ...item }));
    rows.forEach(row => {
      const index = parseInt(row.dataset.recordIndex, 10);
      const record = context.records[index];
      const item = items.find(candidate => candidate.ItemID === record.ProdCode);
      if (!item) return;
      const discount = row.querySelector('[data-confirm-record="discount"]').value.trim();
      if (!discount) {
        delete item.ItemDisc;
        return;
      }
      const amount = Number(discount.replace(',', '.'));
      if (!Number.isFinite(amount)) throw new Error(`Invalid discount for ${record.ProdCode || 'product record'}`);
      item.ItemDisc = amount.toFixed(2);
      finalAmountCents -= Math.round(amount * 100);
    });
    if (items.length > 0) details.RestrictionsPerAID = { AID: context.aid, Items: items };
  }
  if (context.records.some(record => record.Price)) {
    if (finalAmountCents < 0) throw new Error('Discounted final amount must not be negative');
    details.TrxAmt = finalAmountCents;
    document.getElementById('confirmAmountInput').value = (finalAmountCents / 100).toFixed(2);
  }
  return details;
}

function submitProductConfirmation(confirm) {
  try {
    const details = confirm ? getConfirmationDetails() : {};
    closeProductConfirmationDialog();
    confirmTransaction(confirm, true, details);
  } catch (err) {
    document.getElementById('productConfirmationError').textContent = err.message;
  }
}

async function sendTransaction() {
  if (document.getElementById('trxFunctionSelect').value === ONLINE_ADVICE) {
    await sendOnlineAdvice();
    return;
  }
  const fn = parseInt(document.getElementById('trxFunctionSelect').value);
  const meta = TRX_INPUTS[fn] || {};
  const req = { TrxFunction: fn };

  if (document.getElementById('awaitProceedCheck').checked) {
    req.TrxReqFlags = 0x20;
  }

  if (meta.amount || meta.cashback) {
    req.TrxCurrC = parseInt(document.getElementById('currencySelect').value);
  }
  if (meta.amount) {
    let amt = Math.round(parseFloat(document.getElementById('amountInput').value) * 100);
    if (meta.cashback) {
      const cb = Math.round(parseFloat(document.getElementById('cashbackInput').value) * 100);
      req.AmtOther = cb;
      amt += cb;  // AmtAuth = purchase amount + cashback
    }
    req.AmtAuth = amt;
  }
  if (meta.authCode) {
    const ac = document.getElementById('authCodeInput').value.trim();
    if (ac) req.AuthC = ac;
  }
  const orderId = document.getElementById('orderIdInput').value.trim();
  if (orderId && !TRX_FUNCTIONS_WITHOUT_ORDER_ID.has(fn)) {
    req.RecOrderRef = { OrderID: orderId };
  }
  if (meta.ref) {
    const r = document.getElementById('trxRefInput').value.trim();
    if (r) req.TrxRefNum = r;
    const a = document.getElementById('acqIdInput').value.trim();
    if (a) req.AcqID = parseInt(a);
  }
  // For Reversal, attach last TrxSeqCnt if available
  if (fn === 32 && lastTrxSeqCnt) {
    req.TrxSeqCntOri = lastTrxSeqCnt;
  }
  saveTransactionExtensionSettings();
  if (!addTransactionExtensionData(req)) return;

  pendingTransaction = true;
  // Store noAutoConfirm flag for this transaction
  pendingTransaction_noAutoConfirm = !!meta.noAutoConfirm;
  pendingTransactionRequest = JSON.parse(JSON.stringify(req));
  updateUI();
  await sendMessage({ TransactionRequest: req });
}

async function confirmTransaction(confirm, manual = false, details = {}) {
  const req = {
    Confirm: confirm ? 1 : 0
  };

  if (confirm && manual) {
    const trxAmtText = document.getElementById('confirmAmountInput').value.trim();
    if (trxAmtText) {
      const trxAmt = Math.round(parseFloat(trxAmtText) * 100);
      if (!Number.isFinite(trxAmt) || trxAmt < 0) {
        addMessage('error', 'error', { Error: 'Invalid final amount (TrxAmt)' });
        return;
      }
      req.TrxAmt = trxAmt;
    }
  }
  if (confirm) Object.assign(req, details);

  pendingConfirmationRequest = {
    confirm: !!confirm,
    trxAmt: req.TrxAmt
  };

  await sendMessage({
    TransactionConfirmationRequest: req
  });
  pendingTransaction = false;
  updateUI();
}

function showProceedTransactionDialog(request) {
  pendingProceedTransactionRequest = request;
  const original = pendingTransactionRequest || {};
  const aid = request.AID || '';
  const brand = request.Brand || 'Unknown';
  const appPan = request.AppPANPrtCardholder || request.AppPANPrtAttendant || request.SurrogatePAN || '';
  document.getElementById('proceedTransactionCardData').textContent =
    `Brand: ${brand} | AID: ${aid || '-'} | PAN: ${appPan || '-'} | Result: ${request.TrxResult}`;

  document.getElementById('proceedCurrencyInput').value =
    request.TrxCurrC !== undefined ? request.TrxCurrC : (original.TrxCurrC !== undefined ? original.TrxCurrC : '');
  document.getElementById('proceedAmountInput').value =
    request.AmtAuth !== undefined ? request.AmtAuth : (original.AmtAuth !== undefined ? original.AmtAuth : '');

  let restrictions = request.RestrictionsPerAID;
  if (!restrictions && Array.isArray(original.SetOfRestrictionsPerAID)) {
    restrictions = original.SetOfRestrictionsPerAID.find(item => item.AID === aid) || null;
  }

  const availableRecords = request.PrRecords || original.PrRecords || [];
  let matchingRecords = availableRecords;
  if (aid && restrictions) {
    const restrictedIds = new Set((restrictions.Items || []).map(item => item.ItemID).filter(Boolean));
    if (restrictedIds.size > 0) {
      matchingRecords = availableRecords.filter(record =>
        record.OrderID || !record.ProdCode || restrictedIds.has(record.ProdCode));
    } else {
      matchingRecords = [];
    }
  } else if (aid && Array.isArray(original.SetOfRestrictionsPerAID)) {
    matchingRecords = [];
  }

  document.getElementById('proceedPrRecordsInput').value =
    JSON.stringify(matchingRecords, null, 2);
  document.getElementById('proceedRestrictionsInput').value =
    JSON.stringify(restrictions || {}, null, 2);
  document.getElementById('sendProceedPrRecordsCheck').checked =
    document.getElementById('includePrRecordsCheck').checked;
  document.getElementById('sendProceedRestrictionsCheck').checked =
    document.getElementById('includeRestrictionsCheck').checked;
  const savedExtensionSeconds = localStorage.getItem('kit-json-tester-proceed-extension-seconds');
  const savedExtensionText = localStorage.getItem('kit-json-tester-proceed-extension-text');
  if (savedExtensionSeconds) document.getElementById('proceedExtensionSecondsInput').value = savedExtensionSeconds;
  if (savedExtensionText !== null) document.getElementById('proceedExtensionCardholderTextInput').value = savedExtensionText;
  document.getElementById('proceedTransactionError').textContent = '';
  document.getElementById('proceedTransactionOverlay').style.display = 'flex';
}

function closeProceedTransactionDialog() {
  document.getElementById('proceedTransactionOverlay').style.display = 'none';
  pendingProceedTransactionRequest = null;
}

async function submitProceedTransaction() {
  const errorEl = document.getElementById('proceedTransactionError');
  errorEl.textContent = '';
  try {
    const req = {};
    const currency = document.getElementById('proceedCurrencyInput').value.trim();
    const amount = document.getElementById('proceedAmountInput').value.trim();

    if (currency) req.TrxCurrC = parseInt(currency, 10);
    if (amount) {
      const amountValue = parseInt(amount, 10);
      if (!Number.isInteger(amountValue) || amountValue < 0) throw new Error('Authorized amount must be a non-negative integer');
      req.AmtAuth = amountValue;
    }

    const prRecordsText = document.getElementById('proceedPrRecordsInput').value.trim();
    if (document.getElementById('sendProceedPrRecordsCheck').checked && prRecordsText) {
      const prRecords = JSON.parse(prRecordsText);
      if (!Array.isArray(prRecords)) throw new Error('PrRecords must be a JSON array');
      if (prRecords.length > 0) req.PrRecords = prRecords;
    }

    const restrictionsText = document.getElementById('proceedRestrictionsInput').value.trim();
    if (document.getElementById('sendProceedRestrictionsCheck').checked && restrictionsText) {
      const restrictions = JSON.parse(restrictionsText);
      if (restrictions && typeof restrictions === 'object' && !Array.isArray(restrictions) &&
          Object.keys(restrictions).length > 0) {
        req.RestrictionsPerAID = restrictions;
      }
    }

    await sendMessage({ ProceedTransactionResponse: req });
    closeProceedTransactionDialog();
  } catch (err) {
    errorEl.textContent = err instanceof SyntaxError ? `Invalid JSON: ${err.message}` : err.message;
  }
}

async function sendProceedTransactionTimeExtension() {
  const errorEl = document.getElementById('proceedTransactionError');
  errorEl.textContent = '';
  const secondsText = document.getElementById('proceedExtensionSecondsInput').value.trim();
  const seconds = parseInt(secondsText, 10);
  if (!Number.isInteger(seconds) || seconds <= 0) {
    errorEl.textContent = 'Additional seconds must be a positive integer';
    return;
  }

  const req = { Seconds: seconds };
  const cardholderText = document.getElementById('proceedExtensionCardholderTextInput').value.trim();
  if (cardholderText) req.CardholderText = cardholderText;

  localStorage.setItem('kit-json-tester-proceed-extension-seconds', String(seconds));
  localStorage.setItem('kit-json-tester-proceed-extension-text', cardholderText);
  await sendMessage({ ProceedTransactionTimeExtensionRequest: req });
}

async function abortProceedTransaction() {
  await sendMessage({ AbortTransactionRequest: {} });
  closeProceedTransactionDialog();
  pendingTransaction = false;
  awaitingConfirmation = false;
  pendingTransactionRequest = null;
  updateUI();
}

async function abortTransaction() {
  await sendMessage({
    AbortTransactionRequest: {}
  });
  pendingTransaction = false;
  pendingTransactionRequest = null;
  pendingConfirmationContext = null;
  closeProceedTransactionDialog();
  closeProductConfirmationDialog();
  updateUI();
}

async function sendStatus() {
  await sendMessage({
    StatusRequest: {}
  });
}

async function sendBalanceRequest() {
  await sendMessage({
    BalanceRequest: {}
  });
}

async function sendReport() {
  const reportType = parseInt(document.getElementById('reportTypeSelect').value);
  await sendMessage({
    ReportRequest: {
      ReportType: reportType
    }
  });
}

function onReceiptTypeChange() {
  const rt = parseInt(document.getElementById('receiptTypeSelect').value);
  const idInput = document.getElementById('receiptIdInput');
  const isTrx = (rt === 1 || rt === 2);
  idInput.disabled = !connected || !isTrx;
  idInput.placeholder = ' ';
  if (!isTrx) idInput.value = '';
}

async function sendReceiptRequest() {
  const receiptType = parseInt(document.getElementById('receiptTypeSelect').value);
  const req = { ReceiptType: receiptType };
  const idVal = document.getElementById('receiptIdInput').value.trim();
  if (idVal && (receiptType === 1 || receiptType === 2)) {
    req.ReceiptIDNumeric = parseInt(idVal);
  }
  lastReceiptRequest = req;
  await sendMessage({ ReceiptRequest: req });
}

async function sendConfiguration() {
  await sendMessage({
    ConfigurationRequest: {}
  });
}

async function sendBatchCapture() {
  const flags = parseInt(document.getElementById('batchCaptureSelect').value);
  const req = {};
  req.BatchCaptureFlags = flags | 0x01;
  await sendMessage({ BatchCaptureRequest: req });
}

async function sendInitialization() {
  const req = {};
  const acqId = document.getElementById('initAcqIdInput').value.trim();
  if (acqId) req.AcqID = parseInt(acqId);
  await sendMessage({
    InitializationRequest: req
  });
}

// Response handling
async function handleResponse(data) {
  const { message, valid, errors } = data;

  if (message.ProceedTransactionRequest) {
    showProceedTransactionDialog(message.ProceedTransactionRequest);
  }

  if (message.ProceedTransactionTimeExtensionRequest) {
    await sendMessage({ ProceedTransactionTimeExtensionResponse: {} });
  }

  if (message.TransactionConfirmationResponse && pendingApprovedTrxResponse) {
    const confirmationResp = message.TransactionConfirmationResponse;
    const deferredMessage = JSON.parse(JSON.stringify(pendingApprovedTrxResponse.message));
    const wasConfirmed = !pendingConfirmationRequest || pendingConfirmationRequest.confirm;
    if (wasConfirmed) {
      if (pendingConfirmationRequest.trxAmt !== undefined) {
        deferredMessage.TransactionResponse.TrxAmt = pendingConfirmationRequest.trxAmt;
      }
    } else {
      deferredMessage.TransactionResponse.TrxResult = 3;
      delete deferredMessage.TransactionResponse.TrxResultExtended;
      if (Object.prototype.hasOwnProperty.call(confirmationResp, 'CardholderText')) {
        deferredMessage.TransactionResponse.CardholderText = confirmationResp.CardholderText;
      } else {
        delete deferredMessage.TransactionResponse.CardholderText;
      }
      if (Object.prototype.hasOwnProperty.call(confirmationResp, 'AttendantText')) {
        deferredMessage.TransactionResponse.AttendantText = confirmationResp.AttendantText;
      } else {
        delete deferredMessage.TransactionResponse.AttendantText;
      }
    }
    showTransactionResult(deferredMessage.TransactionResponse);
    pendingApprovedTrxResponse = null;
  }

  const trxResp = message.TransactionResponse;
  const isAuthPurchaseResp = !!(trxResp && (
    (pendingTransactionRequest && pendingTransactionRequest.TrxFunction === AUTHORIZATION_PURCHASE) ||
    trxResp.TrxFunction === AUTHORIZATION_PURCHASE));
  const deferApprovedTrxResponse = !!(trxResp && trxResp.TrxResult === 0 && !isAuthPurchaseResp);
  if (deferApprovedTrxResponse) {
    pendingApprovedTrxResponse = {
      message: JSON.parse(JSON.stringify(message)),
      valid
    };
  }
  addMessage('response', 'rx', message, valid);
  
  // Process specific responses
  if (message.ConnectResponse) {
    terminalId = message.ConnectResponse.TrmID;
    // After connect, request status to check if shift is open
    sendStatus();
  }
  
  if (message.StatusResponse) {
    const status = message.StatusResponse.TrmStatus;
    lastTrmStatus = status;
    const shiftOpen = (status & 0x01) !== 0;
    const busy = (status & 0x04) !== 0;
    updateNextTask(message.StatusResponse.NextScheduledTask);
    
    // Decide on the shift open flag whether the device is activated or not
    if (activated && !shiftOpen) {
      activated = false;
    }
    
    if (autoActivating) {
      if (busy) {
        // Terminal is busy, retry after a short delay
        addMessage('info', 'info', { Info: 'Terminal busy, waiting...' });
        statusPollTimer = setTimeout(() => sendStatus(), 2000);
      } else {
        // Not busy, proceed with activation
        autoActivating = false;
        sendActivation();
      }
    } else if (!activated && shiftOpen) {
      // Shift is already open, auto-activate
      autoActivating = true;
      if (busy) {
        addMessage('info', 'info', { Info: 'Shift open, waiting for terminal to be ready...' });
        statusPollTimer = setTimeout(() => sendStatus(), 2000);
      } else {
        autoActivating = false;
        sendActivation();
      }
    }
  }
  
  if (message.ActivationResponse) {
    activated = true;
    autoActivating = false;
    terminalId = message.ActivationResponse.TrmID;
  }
  
  if (message.DeactivationResponse) {
    activated = false;
  }
  
  if (message.TransactionResponse) {
    const resp = message.TransactionResponse;
    if (isAuthPurchaseResp) {
      // Authorization Purchase is not confirmed here; it is completed later via Online Advice.
      showTransactionResult(resp);
      if (resp.TrxResult === 0) {
        lastTrxSeqCnt = resp.TrxSeqCnt;
        rememberAuthPurchase(resp);
      }
      pendingTransaction = false;
      awaitingConfirmation = false;
      pendingTransactionRequest = null;
      pendingConfirmationContext = null;
      closeProceedTransactionDialog();
      closeProductConfirmationDialog();
      document.getElementById('confirmAmountInput').value = '';
      pendingApprovedTrxResponse = null;
    } else if (resp.TrxResult === 0) {
      // Approved - needs confirmation
      lastTrxSeqCnt = resp.TrxSeqCnt;
      pendingTransaction = true;
      awaitingConfirmation = true;
      const matchingRestriction = getMatchingRestriction(resp.AID);
      const confirmationRecords = getConfirmationRecords(resp, matchingRestriction);
      pendingConfirmationContext = {
        aid: resp.AID,
        restriction: matchingRestriction,
        records: confirmationRecords
      };
      pendingTransaction_noAutoConfirm = pendingTransaction_noAutoConfirm || !!matchingRestriction;
      
      // Pre-fill reference fields from response for follow-up transactions
      if (resp.TrxRefNum) document.getElementById('trxRefInput').value = resp.TrxRefNum;
      if (resp.AcqID) document.getElementById('acqIdInput').value = resp.AcqID;
      const approvedAmount = (resp.TrxAmt !== undefined) ? resp.TrxAmt : resp.AmtAuth;
      document.getElementById('confirmAmountInput').value = (approvedAmount !== undefined)
        ? (approvedAmount / 100).toFixed(2)
        : '';
      
      const needsProductConfirmation = !!matchingRestriction || confirmationRecords.length > 0;
      // Auto-confirm only when no product decision is required for this transaction.
      if (document.getElementById('autoConfirmCheck').checked && !pendingTransaction_noAutoConfirm && !needsProductConfirmation) {
        confirmTransaction(true);
      } else if (needsProductConfirmation) {
        showProductConfirmationDialog(resp, matchingRestriction);
      }
    } else {
      showTransactionResult(resp);
      // Declined/Aborted
      pendingTransaction = false;
      awaitingConfirmation = false;
      pendingTransactionRequest = null;
      pendingConfirmationContext = null;
      closeProceedTransactionDialog();
      closeProductConfirmationDialog();
      document.getElementById('confirmAmountInput').value = '';
      pendingApprovedTrxResponse = null;
    }
  }
  
  if (message.TransactionConfirmationResponse) {
    if (pendingOnlineAdvice) {
      const advice = pendingOnlineAdvice;
      const entry = authPurchases.find(e => e.TrxSeqCnt === advice.TrxSeqCnt);
      showTransactionResult({
        TrxResult: 0,
        TrxAmt: advice.TrxAmt,
        TrxCurrC: entry ? entry.TrxCurrC : undefined,
        TrxSeqCnt: advice.TrxSeqCnt
      });
      forgetAuthPurchase(advice.TrxSeqCnt);
      pendingOnlineAdvice = null;
    }
    pendingTransaction = false;
    awaitingConfirmation = false;
    document.getElementById('confirmAmountInput').value = '';
    pendingConfirmationRequest = null;
    pendingConfirmationContext = null;
    pendingTransactionRequest = null;
  }
  
  if (message.AbortTransactionResponse) {
    pendingTransaction = false;
    awaitingConfirmation = false;
    document.getElementById('confirmAmountInput').value = '';
    pendingApprovedTrxResponse = null;
    pendingConfirmationRequest = null;
    closeProceedTransactionDialog();
  }
  
  if (message.ReceiptResponse) {
    const receipt = message.ReceiptResponse.ReceiptText || '';
    const moreData = (message.ReceiptResponse.ReceiptFlags & 0x01) !== 0;
    if (pendingReceiptEntry) {
      // Append to existing receipt entry
      const pre = pendingReceiptEntry.querySelector('pre');
      pre.textContent += receipt;
    } else {
      showReceipt(receipt);
      // Keep reference to the just-created entry (first child) for appending
      if (moreData) {
        pendingReceiptEntry = receiptContent.firstChild;
      }
    }
    // If more data available, repeat the request; otherwise clear continuation
    if (moreData && lastReceiptRequest) {
      await sendMessage({ ReceiptRequest: lastReceiptRequest });
    } else if (!moreData) {
      pendingReceiptEntry = null;
    }
  }
  
  if (message.BatchCaptureResponse) {
    // After batch capture (e.g. Final balance), the shift may have closed.
    // Request status to re-check the shift open flag.
    sendStatus();
  }
  
  if (message.ErrorNotification) {
    const err = message.ErrorNotification;
    addMessage('error', 'error', { Error: `${err.ErrorSource}: ${err.ErrorDescription}` });
    if (pendingOnlineAdvice) {
      pendingOnlineAdvice = null;
      pendingConfirmationRequest = null;
    }
  }
  
  updateUI();
}

function handleSent(data) {
  const { message, valid } = data;
  addMessage('request', 'tx', message, valid);
}

function handleHeartbeat() {
  heartbeatIndicator.classList.add('pulse');
  setTimeout(() => heartbeatIndicator.classList.remove('pulse'), 500);
}

function handleDisconnected() {
  connected = false;
  activated = false;
  autoActivating = false;
  awaitingConfirmation = false;
  lastTrmStatus = 0;
  updateNextTask(null);
  if (statusPollTimer) {
    clearTimeout(statusPollTimer);
    statusPollTimer = null;
  }
  terminalId = null;
  pendingTransaction = false;
  pendingOnlineAdvice = null;
  pendingApprovedTrxResponse = null;
  pendingConfirmationRequest = null;
  pendingTransactionRequest = null;
  pendingConfirmationContext = null;
  closeProceedTransactionDialog();
  closeProductConfirmationDialog();
  document.getElementById('confirmAmountInput').value = '';
  addMessage('info', 'info', { Info: 'Connection closed by terminal' });
  updateUI();
}

function handleError(msg) {
  addMessage('error', 'error', { Error: msg });
}

// Set up event listeners
window.terminal.onReceived(handleResponse);
window.terminal.onSent(handleSent);
window.terminal.onDisconnected(handleDisconnected);
window.terminal.onError(handleError);
window.terminal.onHeartbeat(handleHeartbeat);

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  // Enter on host/port input connects
  if (e.key === 'Enter' && (e.target === hostInput || e.target === portInput || e.target === posidInput || e.target === printerWidthInput)) {
    if (!connected) {
      toggleConnection();
    }
    return;
  }
  
  if (e.ctrlKey || e.metaKey) {
    switch (e.key) {
      case 'Enter':
        if (connected && activated && !pendingTransaction) {
          sendTransaction();
        }
        break;
      case 'Backspace':
        if (pendingTransaction) {
          abortTransaction();
        }
        break;
    }
  }
});

// Send JSON dialog
function openSendJsonDialog() {
  const overlay = document.getElementById('sendJsonOverlay');
  overlay.style.display = 'flex';
  document.getElementById('sendJsonError').textContent = '';
  const textarea = document.getElementById('sendJsonTextarea');
  textarea.focus();
}

function closeSendJsonDialog() {
  document.getElementById('sendJsonOverlay').style.display = 'none';
}

async function submitSendJsonDialog() {
  const textarea = document.getElementById('sendJsonTextarea');
  const errorEl = document.getElementById('sendJsonError');
  const raw = textarea.value.trim();
  if (!raw) {
    errorEl.textContent = 'Please enter JSON';
    return;
  }
  try {
    const json = JSON.parse(raw);
    await sendMessage(json);
    closeSendJsonDialog();
  } catch (err) {
    errorEl.textContent = `Invalid JSON: ${err.message}`;
  }
}

// Close dialog on Escape, send on Ctrl+Enter
document.getElementById('sendJsonOverlay').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSendJsonDialog();
  if (e.key === 'Enter' && e.ctrlKey) submitSendJsonDialog();
});

function clearMessages() {
  messagesContent.innerHTML = '';
  messageCount = 0;
  updateUI();
}

// Initial UI state
restoreTransactionExtensionSettings();
const transactionExtensionSections = [
  document.getElementById('petrolPOSDataSection'),
  document.getElementById('productRecordsSection')
];
transactionExtensionSections.forEach(section => {
  section.addEventListener('input', () => {
    saveTransactionExtensionSettings();
    updateProductRecordsAmountInput();
  });
  section.addEventListener('change', () => {
    saveTransactionExtensionSettings();
    updateProductRecordsAmountInput();
  });
});
updateProductRecordsAmountInput();
updateUI();
