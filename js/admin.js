// admin.js — Flawlex Technologies Admin Portal & mNotify Client SMS Center

(function () {
    'use strict';

    const CLIENTS_KEY = 'flawlex_admin_clients_v1';
    const HISTORY_KEY = 'flawlex_admin_sms_log_v1';
    const GSM7_REGEX =
        /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

    const TEMPLATES = {
        custom: '',
        project_update:
            'Hello {name}, quick update from Flawlex Technologies: your project is progressing smoothly. Reach us on +233 59 266 4865 if you have any questions.',
        payment_reminder:
            'Hello {name}, kindly be reminded of your pending invoice with Flawlex Technologies. Please reach out on +233 59 266 4865 to confirm payment or request details. Thank you.',
        meeting_reminder:
            'Hello {name}, reminder of our scheduled meeting with Flawlex Technologies on [Date] at [Time]. Looking forward to speaking with you.',
        support_notice:
            'Hello {name}, Flawlex Technologies will perform brief system maintenance on [Date] from [Start] to [End]. Contact +233 59 266 4865 for urgent support.',
    };

    const state = {
        authenticated: false,
        username: '',
        defaultSenderId: 'WebSBA',
        mode: 'single',
        clients: [],
        selectedClientIds: new Set(),
        history: [],
        searchQuery: '',
    };

    // ── Helpers ──────────────────────────────────────────────────────
    function $(id) {
        return document.getElementById(id);
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normalizeGhanaPhone(raw) {
        const digits = String(raw || '').replace(/\D/g, '');
        if (!digits) return '';
        if (digits.length === 10 && digits.startsWith('0')) {
            return '233' + digits.slice(1);
        }
        if (digits.length === 9 && /^[2-9]/.test(digits)) {
            return '233' + digits;
        }
        if (digits.length === 12 && digits.startsWith('233')) {
            return digits;
        }
        if (digits.length >= 10 && digits.length <= 15) {
            return digits;
        }
        return '';
    }

    function calculateSmsInfo(text) {
        const str = String(text ?? '');
        if (!str.trim()) {
            return { length: str.length, isGsm7: true, units: 0 };
        }
        const isGsm7 = GSM7_REGEX.test(str);
        const single = isGsm7 ? 160 : 70;
        const multi = isGsm7 ? 153 : 67;
        const units = str.length <= single ? 1 : Math.ceil(str.length / multi);
        return { length: str.length, isGsm7, units };
    }

    function interpolate(template, name) {
        const cleanName = String(name || '').trim() || 'Client';
        return String(template || '').replace(/\{name\}/gi, cleanName);
    }

    function loadJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return fallback;
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : fallback;
        } catch {
            return fallback;
        }
    }

    function saveJson(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            // Ignore storage quota errors
        }
    }

    function downloadFile(filename, content, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function csvCell(val) {
        const s = String(val ?? '').replace(/"/g, '""');
        return `"${s}"`;
    }

    function showAlert(el, msg, variant = 'error') {
        if (!el) return;
        if (!msg) {
            el.hidden = true;
            el.textContent = '';
            return;
        }
        el.className = `admin-alert admin-alert--${variant}`;
        el.textContent = msg;
        el.hidden = false;
    }

    function refreshIcons() {
        if (typeof lucide !== 'undefined' && typeof lucide.createIcons === 'function') {
            lucide.createIcons();
        }
    }

    function uid() {
        return 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function isLocalFileProtocol() {
        return window.location.protocol === 'file:';
    }

    async function apiFetch(path, options = {}) {
        if (isLocalFileProtocol()) {
            const err = new Error(
                'Admin API endpoints (/api/*) require running via Vercel deployment or "vercel dev" — they cannot run directly from file://.'
            );
            err.isLocalFile = true;
            throw err;
        }
        const res = await fetch(path, {
            credentials: 'same-origin',
            cache: 'no-store',
            headers: {
                'Content-Type': 'application/json',
                ...(options.headers || {}),
            },
            ...options,
        });
        let data = {};
        try {
            data = await res.json();
        } catch {
            data = {};
        }
        return { res, data };
    }

    // ── View Switching ───────────────────────────────────────────────
    function showLoginView(message = '', variant = 'error') {
        state.authenticated = false;
        $('adminLoginSection').hidden = false;
        $('adminDashboardSection').hidden = true;
        showAlert($('loginError'), message, variant);
    }

    function showDashboardView() {
        state.authenticated = true;
        $('adminLoginSection').hidden = true;
        $('adminDashboardSection').hidden = false;
        $('signedInUser').textContent = state.username || 'eli@flawlex.online';
        $('senderIdInput').value = state.defaultSenderId || 'WebSBA';
        $('statSenderId').textContent = state.defaultSenderId || 'WebSBA';
        updatePreview();
        renderClients();
        renderHistory();
        refreshIcons();
        window.scrollTo({ top: 0, behavior: 'instant' });
        loadGatewayStatus();
    }

    function switchTab(tabName) {
        document.querySelectorAll('.admin-tab').forEach((btn) => {
            const active = btn.dataset.tab === tabName;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        $('tabCompose').hidden = tabName !== 'compose';
        $('tabCompose').classList.toggle('is-active', tabName === 'compose');
        $('tabClients').hidden = tabName !== 'clients';
        $('tabClients').classList.toggle('is-active', tabName === 'clients');
        $('tabHistory').hidden = tabName !== 'history';
        $('tabHistory').classList.toggle('is-active', tabName === 'history');
    }

    function setComposeMode(mode) {
        state.mode = mode === 'bulk' ? 'bulk' : 'single';
        document.querySelectorAll('.admin-mode-btn').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.mode === state.mode);
        });
        $('singleRecipientFields').hidden = state.mode !== 'single';
        $('bulkRecipientFields').hidden = state.mode !== 'bulk';
        updatePreview();
    }

    // ── Auth & Gateway ───────────────────────────────────────────────
    async function checkSession() {
        if (isLocalFileProtocol()) {
            showLoginView(
                'Opened via file://. Deploy to Vercel or run "vercel dev" to enable secure Admin login and mNotify SMS.',
                'warning'
            );
            return;
        }
        try {
            const { res, data } = await apiFetch('/api/admin-auth', { method: 'GET' });
            if (data.defaultSenderId) {
                state.defaultSenderId = data.defaultSenderId;
            }
            if (res.ok && data.authenticated) {
                state.username = data.username || '';
                showDashboardView();
            } else if (data.envConfigured && !data.envConfigured.hasAdminPassword) {
                showLoginView(
                    'Admin login is not configured yet. Set ADMIN_PASSWORD (and MNOTIFY_API_KEY) in Vercel Environment Variables.',
                    'warning'
                );
            } else {
                showLoginView('');
            }
        } catch (err) {
            showLoginView(err.message || 'Unable to reach /api/admin-auth.');
        }
    }

    async function handleLogin(e) {
        e.preventDefault();
        const username = $('loginUsername').value.trim();
        const password = $('loginPassword').value;
        const btn = $('loginSubmitBtn');

        if (!username || !password) {
            showAlert($('loginError'), 'Please enter both username and password.');
            return;
        }

        btn.disabled = true;
        btn.textContent = 'Signing in...';
        showAlert($('loginError'), '');

        try {
            const { res, data } = await apiFetch('/api/admin-auth', {
                method: 'POST',
                body: JSON.stringify({ action: 'login', username, password }),
            });
            if (!res.ok || !data.ok) {
                showAlert($('loginError'), data.error || 'Sign in failed.');
                return;
            }
            $('loginPassword').value = '';
            state.username = data.username || username;
            showDashboardView();
        } catch (err) {
            showAlert($('loginError'), err.message || 'Network error while signing in.');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Sign In';
        }
    }

    async function handleLogout() {
        try {
            await apiFetch('/api/admin-auth', {
                method: 'POST',
                body: JSON.stringify({ action: 'logout' }),
            });
        } catch {
            // Clear UI state regardless
        }
        showLoginView('You have been signed out.', 'success');
    }

    async function loadGatewayStatus() {
        const badge = $('statSenderStatus');
        const bal = $('statBalance');
        badge.className = 'admin-badge admin-badge--neutral';
        badge.textContent = 'Checking';
        showAlert($('gatewayAlert'), '');

        try {
            const { res, data } = await apiFetch('/api/admin-sms', { method: 'GET' });
            if (res.status === 401) {
                showLoginView('Your session expired. Please sign in again.');
                return;
            }
            if (!data.configured) {
                bal.textContent = '—';
                badge.className = 'admin-badge admin-badge--warn';
                badge.textContent = 'Setup Needed';
                showAlert(
                    $('gatewayAlert'),
                    data.error || 'MNOTIFY_API_KEY is missing or invalid in Vercel Environment Variables.',
                    'warning'
                );
                return;
            }
            bal.textContent = Number(data.balance ?? 0).toLocaleString() + ' SMS';
            $('statSenderId').textContent = data.senderId || state.defaultSenderId;
            const status = String(data.senderStatus || 'unknown').toLowerCase();
            if (status === 'approved') {
                badge.className = 'admin-badge admin-badge--ok';
                badge.textContent = 'Approved';
            } else {
                badge.className = 'admin-badge admin-badge--warn';
                badge.textContent = status.replace(/_/g, ' ');
                showAlert(
                    $('gatewayAlert'),
                    `Sender ID "${data.senderId}" status on mNotify: ${status}. Messages may fail unless approved.`,
                    'warning'
                );
            }
        } catch (err) {
            bal.textContent = '—';
            badge.className = 'admin-badge admin-badge--error';
            badge.textContent = 'Offline';
            showAlert($('gatewayAlert'), err.message || 'Could not reach mNotify status endpoint.', 'error');
        }
    }

    // ── Recipients & Preview ─────────────────────────────────────────
    function parseExtraRecipients(rawText) {
        const lines = String(rawText || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);

        const out = [];
        for (const line of lines) {
            if (line.includes(',')) {
                const parts = line.split(',').map((p) => p.trim()).filter(Boolean);
                if (parts.length >= 2) {
                    const firstPhone = normalizeGhanaPhone(parts[0]);
                    const secondPhone = normalizeGhanaPhone(parts[1]);
                    if (secondPhone) {
                        out.push({ name: parts[0], phone: secondPhone });
                        continue;
                    }
                    if (firstPhone && parts.length === 2) {
                        out.push({ name: parts[1], phone: firstPhone });
                        continue;
                    }
                }
                for (const p of parts) {
                    const ph = normalizeGhanaPhone(p);
                    if (ph) out.push({ name: '', phone: ph });
                }
            } else {
                const ph = normalizeGhanaPhone(line);
                if (ph) out.push({ name: '', phone: ph });
            }
        }
        return out;
    }

    function getActiveRecipients() {
        if (state.mode === 'single') {
            const phone = normalizeGhanaPhone($('singlePhone').value);
            if (!phone) return [];
            return [{ name: $('singleName').value.trim(), phone }];
        }

        const list = [];
        const seen = new Set();
        for (const client of state.clients) {
            if (!state.selectedClientIds.has(client.id)) continue;
            const phone = normalizeGhanaPhone(client.phone);
            if (phone && !seen.has(phone)) {
                seen.add(phone);
                list.push({ name: client.name, phone });
            }
        }
        for (const extra of parseExtraRecipients($('bulkExtraInput').value)) {
            if (!seen.has(extra.phone)) {
                seen.add(extra.phone);
                list.push(extra);
            }
        }
        return list;
    }

    function updatePreview() {
        const sender = $('senderIdInput').value.trim() || state.defaultSenderId || 'WebSBA';
        const template = $('smsMessageInput').value;
        const recipients = getActiveRecipients();
        const firstName =
            recipients.length > 0
                ? recipients[0].name
                : state.mode === 'single'
                    ? $('singleName').value.trim()
                    : '';
        const previewMsg = interpolate(template, firstName || 'Client');
        const info = calculateSmsInfo(previewMsg);

        const totalCredits = recipients.reduce((sum, r) => {
            return sum + calculateSmsInfo(interpolate(template, r.name || 'Client')).units;
        }, 0);

        $('previewSender').textContent = sender;
        $('previewText').textContent = previewMsg.trim()
            ? previewMsg
            : 'Your message preview will appear here...';
        $('previewRecipientCount').textContent = String(recipients.length);
        $('previewCredits').textContent = String(totalCredits);

        $('meterChars').textContent = `${info.length} chars`;
        $('meterEncoding').textContent = info.isGsm7 ? 'GSM-7' : 'Unicode';
        $('meterUnits').textContent = `${info.units} SMS unit(s)`;
        $('meterTotal').innerHTML = `Total est.: <strong>${totalCredits} credit(s)</strong>`;

        const selCount = state.selectedClientIds.size;
        $('bulkSelectedSummary').textContent = `${selCount} client${selCount === 1 ? '' : 's'} selected from directory`;
        $('selectedClientsBadge').textContent = String(selCount);
    }

    // ── Send SMS ─────────────────────────────────────────────────────
    async function handleSendSms(e) {
        e.preventDefault();
        const resultEl = $('sendResultBanner');
        const btn = $('sendSmsBtn');
        showAlert(resultEl, '');

        const senderId = $('senderIdInput').value.trim().slice(0, 11) || state.defaultSenderId || 'WebSBA';
        const template = $('smsMessageInput').value.trim();
        const recipients = getActiveRecipients();

        if (!template) {
            showAlert(resultEl, 'Please enter a message to send.');
            return;
        }
        if (recipients.length === 0) {
            showAlert(
                resultEl,
                state.mode === 'single'
                    ? 'Please enter a valid Ghana or international phone number.'
                    : 'Select at least one client or paste valid phone numbers.'
            );
            return;
        }

        const messages = recipients.map((r) => ({
            to: r.phone,
            name: r.name,
            text: interpolate(template, r.name || 'Client'),
        }));

        btn.disabled = true;
        btn.querySelector('span').textContent = 'Sending...';

        try {
            const { res, data } = await apiFetch('/api/admin-sms', {
                method: 'POST',
                body: JSON.stringify({
                    action: 'send',
                    senderId,
                    messages,
                }),
            });

            if (res.status === 401) {
                showLoginView('Your session expired. Please sign in again.');
                return;
            }

            if (data.latestMnotifyCreditLeft !== null && data.latestMnotifyCreditLeft !== undefined) {
                $('statBalance').textContent = Number(data.latestMnotifyCreditLeft).toLocaleString() + ' SMS';
            }

            const entry = {
                id: uid(),
                timestamp: new Date().toISOString(),
                senderId: data.senderId || senderId,
                recipientSummary:
                    recipients.length === 1
                        ? `${recipients[0].name ? recipients[0].name + ' ' : ''}(${recipients[0].phone})`
                        : `${recipients.length} recipients`,
                message: template,
                sentCount: Number(data.sentCount) || 0,
                failedCount: Number(data.failedCount) || 0,
                creditsConsumed: Number(data.creditsConsumed) || 0,
            };
            state.history.unshift(entry);
            saveJson(HISTORY_KEY, state.history.slice(0, 500));
            renderHistory();

            if (!res.ok || !data.ok) {
                const detail =
                    Array.isArray(data.failures) && data.failures.length > 0
                        ? ` (${data.failures[0].reason})`
                        : '';
                showAlert(resultEl, (data.error || 'SMS dispatch failed.') + detail, 'error');
                return;
            }

            const summary =
                data.failedCount > 0
                    ? `Sent to ${data.sentCount} recipient(s); ${data.failedCount} failed. Credits used: ${data.creditsConsumed}.`
                    : `Successfully sent to ${data.sentCount} recipient(s) via ${data.senderId}. Credits used: ${data.creditsConsumed}.`;
            showAlert(resultEl, summary, data.failedCount > 0 ? 'warning' : 'success');
        } catch (err) {
            showAlert(resultEl, err.message || 'Network error while sending SMS.', 'error');
        } finally {
            btn.disabled = false;
            btn.querySelector('span').textContent = 'Send SMS';
        }
    }

    // ── Client Directory ─────────────────────────────────────────────
    function renderClients() {
        const tbody = $('clientsTableBody');
        const q = state.searchQuery.toLowerCase();
        const filtered = state.clients.filter((c) => {
            if (!q) return true;
            return (
                (c.name || '').toLowerCase().includes(q) ||
                (c.phone || '').toLowerCase().includes(q) ||
                (c.company || '').toLowerCase().includes(q) ||
                (c.notes || '').toLowerCase().includes(q)
            );
        });

        $('tabClientsCount').textContent = String(state.clients.length);
        $('selectedClientsBadge').textContent = String(state.selectedClientIds.size);

        if (filtered.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" class="admin-empty">${
                state.clients.length === 0
                    ? 'No clients saved yet. Add a client above or use Paste Import.'
                    : 'No clients match your search.'
            }</td></tr>`;
            $('clientsCheckAll').checked = false;
            return;
        }

        tbody.innerHTML = filtered
            .map((c) => {
                const checked = state.selectedClientIds.has(c.id) ? 'checked' : '';
                return `<tr data-id="${escapeHtml(c.id)}">
                    <td class="admin-col-check"><input type="checkbox" class="client-check" data-id="${escapeHtml(c.id)}" ${checked} aria-label="Select ${escapeHtml(c.name)}"></td>
                    <td><strong>${escapeHtml(c.name)}</strong></td>
                    <td><code>${escapeHtml(c.phone)}</code></td>
                    <td>${escapeHtml(c.company || '—')}</td>
                    <td>${escapeHtml(c.notes || '—')}</td>
                    <td class="admin-col-actions">
                        <button type="button" class="admin-link-btn" data-action="text" data-id="${escapeHtml(c.id)}">Text</button>
                        <button type="button" class="admin-link-btn" data-action="edit" data-id="${escapeHtml(c.id)}">Edit</button>
                        <button type="button" class="admin-link-btn admin-link-danger" data-action="delete" data-id="${escapeHtml(c.id)}">Delete</button>
                    </td>
                </tr>`;
            })
            .join('');

        $('clientsCheckAll').checked =
            filtered.length > 0 && filtered.every((c) => state.selectedClientIds.has(c.id));
    }

    function handleSaveClient(e) {
        e.preventDefault();
        const editId = $('clientEditId').value;
        const name = $('clientNameInput').value.trim();
        const rawPhone = $('clientPhoneInput').value.trim();
        const phone = normalizeGhanaPhone(rawPhone);
        const company = $('clientCompanyInput').value.trim();
        const notes = $('clientNotesInput').value.trim();

        if (!name || !phone) {
            alert('Please enter a client name and a valid phone number.');
            return;
        }

        if (editId) {
            const idx = state.clients.findIndex((c) => c.id === editId);
            if (idx >= 0) {
                state.clients[idx] = { ...state.clients[idx], name, phone, company, notes };
            }
        } else {
            state.clients.unshift({ id: uid(), name, phone, company, notes });
        }

        saveJson(CLIENTS_KEY, state.clients);
        resetClientForm();
        renderClients();
        updatePreview();
    }

    function resetClientForm() {
        $('clientEditId').value = '';
        $('clientNameInput').value = '';
        $('clientPhoneInput').value = '';
        $('clientCompanyInput').value = '';
        $('clientNotesInput').value = '';
        $('clientSaveBtn').textContent = 'Add Client';
        $('clientCancelEditBtn').hidden = true;
    }

    function handlePasteImport() {
        const lines = $('pasteImportInput').value
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);

        let added = 0;
        const existingPhones = new Set(state.clients.map((c) => normalizeGhanaPhone(c.phone)));

        for (const line of lines) {
            const parts = line.split(',').map((p) => p.trim());
            if (parts.length < 2) continue;
            const name = parts[0];
            const phone = normalizeGhanaPhone(parts[1]);
            const company = parts[2] || '';
            const notes = parts[3] || '';
            if (!name || !phone || existingPhones.has(phone)) continue;
            existingPhones.add(phone);
            state.clients.unshift({ id: uid(), name, phone, company, notes });
            added++;
        }

        saveJson(CLIENTS_KEY, state.clients);
        $('pasteImportInput').value = '';
        $('pasteImportPanel').hidden = true;
        renderClients();
        updatePreview();
        if (added === 0) {
            alert('No new valid clients found. Use format: Name, Phone, Company');
        }
    }

    // ── Sent History ─────────────────────────────────────────────────
    function renderHistory() {
        const tbody = $('historyTableBody');
        $('tabHistoryCount').textContent = String(state.history.length);

        if (state.history.length === 0) {
            tbody.innerHTML =
                '<tr><td colspan="6" class="admin-empty">No SMS messages sent from this browser yet.</td></tr>';
            return;
        }

        tbody.innerHTML = state.history
            .map((h) => {
                const when = new Date(h.timestamp).toLocaleString();
                const statusBadge =
                    h.failedCount > 0 && h.sentCount === 0
                        ? '<span class="admin-badge admin-badge--error">Failed</span>'
                        : h.failedCount > 0
                            ? `<span class="admin-badge admin-badge--warn">${h.sentCount} ok / ${h.failedCount} fail</span>`
                            : `<span class="admin-badge admin-badge--ok">${h.sentCount} sent</span>`;
                return `<tr>
                    <td>${escapeHtml(when)}</td>
                    <td><code>${escapeHtml(h.senderId)}</code></td>
                    <td>${escapeHtml(h.recipientSummary)}</td>
                    <td class="admin-col-msg">${escapeHtml(h.message)}</td>
                    <td>${statusBadge}</td>
                    <td>${escapeHtml(h.creditsConsumed)}</td>
                </tr>`;
            })
            .join('');
    }

    // ── Init & Events ────────────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', () => {
        state.clients = loadJson(CLIENTS_KEY, []);
        state.history = loadJson(HISTORY_KEY, []);

        $('loginForm').addEventListener('submit', handleLogin);
        $('togglePasswordBtn').addEventListener('click', () => {
            const inp = $('loginPassword');
            const isPass = inp.type === 'password';
            inp.type = isPass ? 'text' : 'password';
            $('togglePasswordBtn').setAttribute('aria-label', isPass ? 'Hide password' : 'Show password');
        });
        $('logoutBtn').addEventListener('click', handleLogout);
        $('refreshGatewayBtn').addEventListener('click', loadGatewayStatus);

        document.querySelectorAll('.admin-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchTab(btn.dataset.tab));
        });

        document.querySelectorAll('.admin-mode-btn').forEach((btn) => {
            btn.addEventListener('click', () => setComposeMode(btn.dataset.mode));
        });

        $('toggleSenderEditBtn').addEventListener('click', () => {
            const inp = $('senderIdInput');
            const locked = inp.readOnly;
            inp.readOnly = !locked;
            $('toggleSenderEditBtn').textContent = locked ? 'Lock' : 'Edit';
            if (locked) inp.focus();
        });

        $('templateSelect').addEventListener('change', (e) => {
            const val = e.target.value;
            if (val !== 'custom' && TEMPLATES[val]) {
                $('smsMessageInput').value = TEMPLATES[val];
                updatePreview();
            }
        });

        $('insertNameChipBtn').addEventListener('click', () => {
            const ta = $('smsMessageInput');
            const start = ta.selectionStart ?? ta.value.length;
            const end = ta.selectionEnd ?? ta.value.length;
            ta.value = ta.value.slice(0, start) + '{name}' + ta.value.slice(end);
            ta.focus();
            ta.setSelectionRange(start + 6, start + 6);
            updatePreview();
        });

        ['singleName', 'singlePhone', 'bulkExtraInput', 'senderIdInput', 'smsMessageInput'].forEach((id) => {
            $(id).addEventListener('input', updatePreview);
        });

        $('smsForm').addEventListener('submit', handleSendSms);
        $('clearComposeBtn').addEventListener('click', () => {
            $('singleName').value = '';
            $('singlePhone').value = '';
            $('bulkExtraInput').value = '';
            $('smsMessageInput').value = '';
            $('templateSelect').value = 'custom';
            showAlert($('sendResultBanner'), '');
            updatePreview();
        });

        $('bulkSelectAllBtn').addEventListener('click', () => {
            state.clients.forEach((c) => state.selectedClientIds.add(c.id));
            renderClients();
            updatePreview();
        });
        $('bulkClearSelBtn').addEventListener('click', () => {
            state.selectedClientIds.clear();
            renderClients();
            updatePreview();
        });
        $('bulkOpenClientsBtn').addEventListener('click', () => switchTab('clients'));

        $('clientForm').addEventListener('submit', handleSaveClient);
        $('clientCancelEditBtn').addEventListener('click', resetClientForm);
        $('clientSearchInput').addEventListener('input', (e) => {
            state.searchQuery = e.target.value;
            renderClients();
        });
        $('clientsCheckAll').addEventListener('change', (e) => {
            const checked = e.target.checked;
            document.querySelectorAll('.client-check').forEach((box) => {
                if (checked) state.selectedClientIds.add(box.dataset.id);
                else state.selectedClientIds.delete(box.dataset.id);
                box.checked = checked;
            });
            $('selectedClientsBadge').textContent = String(state.selectedClientIds.size);
            updatePreview();
        });
        $('clientsTableBody').addEventListener('change', (e) => {
            if (!e.target.classList.contains('client-check')) return;
            const id = e.target.dataset.id;
            if (e.target.checked) state.selectedClientIds.add(id);
            else state.selectedClientIds.delete(id);
            $('selectedClientsBadge').textContent = String(state.selectedClientIds.size);
            updatePreview();
        });
        $('clientsTableBody').addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-action]');
            if (!btn) return;
            const id = btn.dataset.id;
            const client = state.clients.find((c) => c.id === id);
            if (!client) return;

            if (btn.dataset.action === 'text') {
                setComposeMode('single');
                $('singleName').value = client.name;
                $('singlePhone').value = client.phone;
                switchTab('compose');
                updatePreview();
                $('smsMessageInput').focus();
            } else if (btn.dataset.action === 'edit') {
                $('clientEditId').value = client.id;
                $('clientNameInput').value = client.name;
                $('clientPhoneInput').value = client.phone;
                $('clientCompanyInput').value = client.company || '';
                $('clientNotesInput').value = client.notes || '';
                $('clientSaveBtn').textContent = 'Save Changes';
                $('clientCancelEditBtn').hidden = false;
                $('clientNameInput').focus();
            } else if (btn.dataset.action === 'delete') {
                if (!confirm(`Delete "${client.name}" from your client directory?`)) return;
                state.clients = state.clients.filter((c) => c.id !== id);
                state.selectedClientIds.delete(id);
                saveJson(CLIENTS_KEY, state.clients);
                renderClients();
                updatePreview();
            }
        });

        $('textSelectedClientsBtn').addEventListener('click', () => {
            if (state.selectedClientIds.size === 0) {
                alert('Select at least one client using the checkboxes first.');
                return;
            }
            setComposeMode('bulk');
            switchTab('compose');
            updatePreview();
        });

        $('togglePasteImportBtn').addEventListener('click', () => {
            $('pasteImportPanel').hidden = !$('pasteImportPanel').hidden;
        });
        $('cancelPasteImportBtn').addEventListener('click', () => {
            $('pasteImportPanel').hidden = true;
        });
        $('runPasteImportBtn').addEventListener('click', handlePasteImport);

        $('exportClientsCsvBtn').addEventListener('click', () => {
            const rows = [['Name', 'Phone', 'Company', 'Notes'].map(csvCell).join(',')];
            for (const c of state.clients) {
                rows.push([c.name, c.phone, c.company, c.notes].map(csvCell).join(','));
            }
            downloadFile('flawlex-clients.csv', rows.join('\n'), 'text/csv;charset=utf-8');
        });
        $('exportClientsJsonBtn').addEventListener('click', () => {
            downloadFile(
                'flawlex-clients.json',
                JSON.stringify(state.clients, null, 2),
                'application/json'
            );
        });

        $('exportHistoryCsvBtn').addEventListener('click', () => {
            const rows = [['Timestamp', 'Sender ID', 'Recipients', 'Message', 'Sent', 'Failed', 'Credits'].map(csvCell).join(',')];
            for (const h of state.history) {
                rows.push(
                    [h.timestamp, h.senderId, h.recipientSummary, h.message, h.sentCount, h.failedCount, h.creditsConsumed]
                        .map(csvCell)
                        .join(',')
                );
            }
            downloadFile('flawlex-sms-log.csv', rows.join('\n'), 'text/csv;charset=utf-8');
        });
        $('clearHistoryBtn').addEventListener('click', () => {
            if (state.history.length === 0) return;
            if (!confirm('Clear all locally saved SMS log entries?')) return;
            state.history = [];
            saveJson(HISTORY_KEY, state.history);
            renderHistory();
        });

        refreshIcons();
        checkSession();
    });
})();
